const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, sanitizeSortBy, parseDecimalInput, parseValidDate } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

const ALLOWED_SALE_SORT_FIELDS = ['date', 'quantity', 'sellingPrice', 'revenue', 'profit', 'createdAt'];

// GET /api/sales
const getSales = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { clientId, productId, startDate, endDate, search, sortBy = 'date', sortOrder = 'desc' } = req.query;

    const where = { manufacturerId };
    if (clientId) where.clientId = parsePositiveInt(clientId, 'clientId');
    if (productId) where.productId = parsePositiveInt(productId, 'productId');

    if (startDate || endDate) {
      where.date = {};
      if (startDate) where.date.gte = new Date(startDate);
      if (endDate) where.date.lte = new Date(endDate);
    }

    if (search) {
      where.OR = [
        { client: { name: { contains: search, mode: 'insensitive' } } },
        { product: { name: { contains: search, mode: 'insensitive' } } },
        { product: { sku: { contains: search, mode: 'insensitive' } } },
        { notes: { contains: search, mode: 'insensitive' } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_SALE_SORT_FIELDS, 'date');
    const dir = sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc';
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const [sales, totalRecords] = await Promise.all([
      prisma.sale.findMany({
        where,
        orderBy: [{ [safeSortBy]: dir }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {}),
        include: {
          client: { select: { id: true, name: true, code: true } },
          product: { select: { id: true, name: true, sku: true, category: true } },
          user: { select: { id: true, name: true, email: true } }
        }
      }),
      isPaginated ? prisma.sale.count({ where }) : Promise.resolve(0)
    ]);

    const formatted = sales.map(s => ({
      id: s.id,
      date: s.date,
      clientId: s.clientId,
      clientName: s.client.name,
      clientCode: s.client.code,
      productId: s.productId,
      productName: s.product.name,
      sku: s.product.sku,
      category: s.product.category,
      quantity: toDecimal(s.quantity).toNumber(),
      sellingPrice: toDecimal(s.sellingPrice).toNumber(),
      costAtSale: toDecimal(s.costAtSale).toNumber(),
      revenue: toDecimal(s.revenue).toNumber(),
      totalCost: toDecimal(s.totalCost).toNumber(),
      profit: toDecimal(s.profit).toNumber(),
      profitMargin: toDecimal(s.profitMargin).toNumber(),
      notes: s.notes,
      recordedBy: s.user?.name || 'System'
    }));

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }

    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

// POST /api/sales
const createSale = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { clientId, productId, quantity, sellingPrice, date, notes } = req.body;

    const parsedClientId = parsePositiveInt(clientId, 'clientId');
    const parsedProductId = parsePositiveInt(productId, 'productId');
    const saleQtyInput = parseDecimalInput(quantity, 'quantity', { required: true, min: 0, allowZero: false });
    const parsedSellingPriceInput = parseDecimalInput(sellingPrice, 'sellingPrice', { required: false, min: 0 });
    const saleDate = parseValidDate(date, 'date') || new Date();

    const { sale, qty, unitSellingPrice, unitCostAtSale, revenue, totalCost, profit, profitMargin } = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);
      const product = await tx.product.findFirst({
        where: { id: parsedProductId, manufacturerId }
      });
      if (!product) {
        const err = new Error('Product not found or access denied');
        err.statusCode = 404;
        throw err;
      }

      const client = await tx.client.findFirst({
        where: { id: parsedClientId, manufacturerId }
      });
      if (!client) {
        const err = new Error('Client not found or access denied');
        err.statusCode = 404;
        throw err;
      }

      // Determine selling price: user specified > client price override > recommended price
      let resolvedSellingPrice = parsedSellingPriceInput;

      if (!resolvedSellingPrice) {
        const clientPrice = await tx.clientProductPrice.findFirst({
          where: {
            clientId: parsedClientId,
            productId: parsedProductId,
            manufacturerId,
            isActive: true
          }
        });

        if (clientPrice) {
          resolvedSellingPrice = toDecimal(clientPrice.sellingPrice);
        } else {
          resolvedSellingPrice =
            product.givenSellingPrice !== null && product.givenSellingPrice !== undefined
              ? toDecimal(product.givenSellingPrice)
              : toDecimal(product.recommendedSellingPrice);
        }
      }

      const saleQty = saleQtyInput;

      // Resolve historical manufacturing cost effective at saleDate
      const lockedCostAtSale = await CostCalculationService.resolveHistoricalCostAtSale(
        tx,
        product,
        manufacturerId,
        saleDate,
        Boolean(date)
      );

      const {
        revenue: saleRevenue,
        totalCost: saleTotalCost,
        profit: saleProfit,
        profitMargin: saleProfitMargin
      } = CostCalculationService.calculateSaleFinancials(saleQty, resolvedSellingPrice, lockedCostAtSale);

      const createdSale = await tx.sale.create({
        data: {
          manufacturerId,
          date: saleDate,
          clientId: parsedClientId,
          productId: parsedProductId,
          quantity: saleQty,
          sellingPrice: resolvedSellingPrice,
          costAtSale: lockedCostAtSale,
          revenue: saleRevenue,
          totalCost: saleTotalCost,
          profit: saleProfit,
          profitMargin: saleProfitMargin,
          notes,
          userId
        },
        include: {
          client: true,
          product: true
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'RECORD_SALE',
          entity: 'Sale',
          entityId: createdSale.id,
          details: `Sold ${saleQty.toNumber()} units of ${product.name} to ${client.name} at ₹${resolvedSellingPrice.toFixed(2)}/unit (Cost locked: ₹${lockedCostAtSale.toFixed(2)}/unit)`
        }
      });

      return {
        sale: createdSale,
        qty: saleQty,
        unitSellingPrice: resolvedSellingPrice,
        unitCostAtSale: lockedCostAtSale,
        revenue: saleRevenue,
        totalCost: saleTotalCost,
        profit: saleProfit,
        profitMargin: saleProfitMargin
      };
    });

    res.status(201).json({
      id: sale.id,
      date: sale.date,
      clientName: sale.client.name,
      productName: sale.product.name,
      quantity: qty.toNumber(),
      sellingPrice: unitSellingPrice.toNumber(),
      costAtSale: unitCostAtSale.toNumber(),
      revenue: revenue.toNumber(),
      totalCost: totalCost.toNumber(),
      profit: profit.toNumber(),
      profitMargin: Number(profitMargin.toFixed(2)),
      notes: sale.notes
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/sales/analytics
const getSalesAnalytics = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);

    const [summaryAgg, monthlyRows, productRows, clientRows] = await Promise.all([
      prisma.sale.aggregate({
        where: { manufacturerId },
        _sum: { revenue: true, totalCost: true, profit: true, quantity: true },
        _count: { _all: true }
      }),
      prisma.$queryRaw`
        SELECT
          TO_CHAR(date_trunc('month', "date"), 'YYYY-MM') AS month,
          COALESCE(SUM(revenue), 0)::float8 AS revenue,
          COALESCE(SUM("totalCost"), 0)::float8 AS cost,
          COALESCE(SUM(profit), 0)::float8 AS profit,
          COALESCE(SUM(quantity), 0)::float8 AS units
        FROM sales
        WHERE "manufacturerId" = ${Number(manufacturerId)}::int
        GROUP BY date_trunc('month', "date")
        ORDER BY date_trunc('month', "date") ASC
      `,
      prisma.$queryRaw`
        SELECT
          p.name, p.sku,
          COALESCE(SUM(s.revenue), 0)::float8 AS revenue,
          COALESCE(SUM(s.profit), 0)::float8 AS profit,
          COALESCE(SUM(s.quantity), 0)::float8 AS units
        FROM sales s
        JOIN products p ON p.id = s."productId"
        WHERE s."manufacturerId" = ${Number(manufacturerId)}::int
        GROUP BY p.id, p.name, p.sku
      `,
      prisma.$queryRaw`
        SELECT
          c.name, c.code,
          COALESCE(SUM(s.revenue), 0)::float8 AS revenue,
          COALESCE(SUM(s.profit), 0)::float8 AS profit,
          COALESCE(SUM(s.quantity), 0)::float8 AS units
        FROM sales s
        JOIN clients c ON c.id = s."clientId"
        WHERE s."manufacturerId" = ${Number(manufacturerId)}::int
        GROUP BY c.id, c.name, c.code
      `
    ]);

    const totalRevenue = toDecimal(summaryAgg._sum.revenue || 0).toNumber();
    const totalCost = toDecimal(summaryAgg._sum.totalCost || 0).toNumber();
    const totalProfit = toDecimal(summaryAgg._sum.profit || 0).toNumber();
    const overallMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;

    res.json({
      summary: {
        totalRevenue: Number(totalRevenue.toFixed(2)),
        totalCost: Number(totalCost.toFixed(2)),
        totalProfit: Number(totalProfit.toFixed(2)),
        averageProfitMargin: Number(overallMargin.toFixed(2)),
        totalSalesCount: summaryAgg._count._all,
        totalUnits: Number(summaryAgg._sum.quantity || 0)
      },
      monthlyTrends: monthlyRows.map(m => ({
        month: m.month,
        revenue: Number(Number(m.revenue).toFixed(2)),
        cost: Number(Number(m.cost).toFixed(2)),
        profit: Number(Number(m.profit).toFixed(2)),
        units: Number(m.units)
      })),
      productBreakdown: productRows.map(p => ({
        name: p.name,
        sku: p.sku,
        revenue: Number(Number(p.revenue).toFixed(2)),
        profit: Number(Number(p.profit).toFixed(2)),
        units: Number(p.units)
      })),
      clientBreakdown: clientRows.map(c => ({
        name: c.name,
        code: c.code,
        revenue: Number(Number(c.revenue).toFixed(2)),
        profit: Number(Number(c.profit).toFixed(2)),
        units: Number(c.units)
      }))
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSales,
  createSale,
  getSalesAnalytics
};
