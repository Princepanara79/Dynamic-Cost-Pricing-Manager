const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

// GET /api/client-prices
const getClientPrices = async (req, res, next) => {
  try {
    const { clientId, productId, search, isActive, sortBy, sortOrder } = req.query;
    const { manufacturerId } = getTenantContext(req);
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (clientId) where.clientId = parsePositiveInt(clientId, 'clientId');
    if (productId) where.productId = parsePositiveInt(productId, 'productId');
    if (isActive === 'true' || isActive === 'false') {
      where.isActive = isActive === 'true';
    }
    if (search && String(search).trim()) {
      const term = String(search).trim();
      where.OR = [
        { client: { name: { contains: term, mode: 'insensitive' } } },
        { client: { code: { contains: term, mode: 'insensitive' } } },
        { product: { name: { contains: term, mode: 'insensitive' } } },
        { product: { sku: { contains: term, mode: 'insensitive' } } }
      ];
    }

    const dir = String(sortOrder).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const orderByMap = {
      clientName: [{ client: { name: dir } }, { product: { name: 'asc' } }, { id: 'asc' }],
      productName: [{ product: { name: dir } }, { client: { name: 'asc' } }, { id: 'asc' }],
      sellingPrice: [{ sellingPrice: dir }, { id: 'asc' }],
      updatedAt: [{ updatedAt: dir }, { id: 'asc' }]
    };
    const orderBy = orderByMap[sortBy] || [{ client: { name: 'asc' } }, { product: { name: 'asc' } }, { id: 'asc' }];

    const queryOptions = {
      where,
      select: {
        id: true,
        clientId: true,
        productId: true,
        sellingPrice: true,
        isActive: true,
        updatedAt: true,
        client: { select: { name: true, code: true } },
        product: { select: { name: true, sku: true, category: true, manufacturingCost: true, recommendedSellingPrice: true } }
      },
      orderBy,
      ...(isPaginated ? { skip, take } : {})
    };

    const [prices, totalRecords] = await Promise.all([
      prisma.clientProductPrice.findMany(queryOptions),
      isPaginated ? prisma.clientProductPrice.count({ where }) : Promise.resolve(0)
    ]);

    const formatted = prices.map(cp => {
      const metrics = CostCalculationService.calculateClientPriceMetrics(
        cp.sellingPrice,
        cp.product.manufacturingCost
      );

      return {
        id: cp.id,
        clientId: cp.clientId,
        clientName: cp.client.name,
        clientCode: cp.client.code,
        productId: cp.productId,
        productName: cp.product.name,
        sku: cp.product.sku,
        category: cp.product.category,
        manufacturingCost: toDecimal(cp.product.manufacturingCost).toNumber(),
        recommendedSellingPrice: toDecimal(cp.product.recommendedSellingPrice).toNumber(),
        sellingPrice: toDecimal(cp.sellingPrice).toNumber(),
        profit: Number(metrics.profit.toFixed(2)),
        markup: Number(metrics.markup.toFixed(2)),
        profitMargin: Number(metrics.profitMargin.toFixed(2)),
        isActive: cp.isActive,
        updatedAt: cp.updatedAt
      };
    });

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }

    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

// POST /api/client-prices (Upsert client pricing)
const upsertClientPrice = async (req, res, next) => {
  try {
    const { clientId, productId, sellingPrice } = req.body;
    const { manufacturerId, userId } = getTenantContext(req);

    const parsedClientId = parsePositiveInt(clientId, 'clientId');
    const parsedProductId = parsePositiveInt(productId, 'productId');
    const price = parseDecimalInput(sellingPrice, 'sellingPrice', { required: true, min: 0 });

    const { result, wasExisting } = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const product = await tx.product.findFirst({ where: { id: parsedProductId, manufacturerId } });
      if (!product) {
        const err = new Error('Product not found');
        err.statusCode = 404;
        throw err;
      }

      const client = await tx.client.findFirst({ where: { id: parsedClientId, manufacturerId } });
      if (!client) {
        const err = new Error('Client not found');
        err.statusCode = 404;
        throw err;
      }

      const { profit, markup, profitMargin: margin } = CostCalculationService.calculateClientPriceMetrics(
        price,
        product.manufacturingCost
      );

      const existing = await tx.clientProductPrice.findFirst({
        where: {
          clientId: parsedClientId,
          productId: parsedProductId,
          manufacturerId
        }
      });

      let saved;
      if (existing) {
        const oldPrice = toDecimal(existing.sellingPrice);
        const diff = price.minus(oldPrice);
        const changePct = oldPrice.greaterThan(0) ? diff.dividedBy(oldPrice).times(100) : toDecimal(0);

        await tx.clientPriceHistory.create({
          data: {
            manufacturerId,
            clientId: parsedClientId,
            productId: parsedProductId,
            previousPrice: oldPrice,
            newPrice: price,
            difference: diff,
            changePct
          }
        });

        saved = await tx.clientProductPrice.update({
          where: { id: existing.id },
          data: {
            sellingPrice: price,
            profit,
            markup,
            profitMargin: margin,
            updatedAt: new Date()
          },
          include: { client: true, product: true }
        });
      } else {
        saved = await tx.clientProductPrice.create({
          data: {
            manufacturerId,
            clientId: parsedClientId,
            productId: parsedProductId,
            sellingPrice: price,
            profit,
            markup,
            profitMargin: margin
          },
          include: { client: true, product: true }
        });
      }

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: existing ? 'UPDATE_CLIENT_PRICE' : 'CREATE_CLIENT_PRICE',
          entity: 'ClientProductPrice',
          entityId: saved.id,
          details: `Set selling price for ${saved.product.name} to client ${saved.client.name} as ₹${price.toFixed(2)}`
        }
      });

      return { result: saved, wasExisting: Boolean(existing) };
    });

    res.status(wasExisting ? 200 : 201).json({
      id: result.id,
      clientId: result.clientId,
      clientName: result.client.name,
      productId: result.productId,
      productName: result.product.name,
      sellingPrice: price.toNumber(),
      profit: toDecimal(result.profit).toNumber(),
      markup: toDecimal(result.markup).toNumber(),
      profitMargin: toDecimal(result.profitMargin).toNumber()
    });
  } catch (error) {
    next(error);
  }
};

// DELETE /api/client-prices/:id
const deleteClientPrice = async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id, 'clientPriceId');
    const { manufacturerId } = getTenantContext(req);

    const existing = await prisma.clientProductPrice.findFirst({
      where: { id, manufacturerId }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Client price not found' });
    }

    await prisma.clientProductPrice.delete({ where: { id } });
    res.json({ message: 'Client price custom override removed' });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getClientPrices,
  upsertClientPrice,
  deleteClientPrice
};
