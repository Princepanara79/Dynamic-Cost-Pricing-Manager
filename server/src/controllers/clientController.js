const prisma = require('../lib/prisma');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, sanitizeSortBy } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

const ALLOWED_CLIENT_SORT_FIELDS = ['name', 'code', 'createdAt', 'updatedAt'];

// GET /api/clients
const getClients = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { search, status = 'active', sortBy = 'name', sortOrder = 'asc' } = req.query;

    const where = { manufacturerId };
    if (status === 'active') {
      where.isArchived = false;
    } else if (status === 'archived') {
      where.isArchived = true;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
        { contact: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_CLIENT_SORT_FIELDS, 'name');
    const dir = sortOrder.toLowerCase() === 'desc' ? 'desc' : 'asc';
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const [clients, totalRecords] = await Promise.all([
      prisma.client.findMany({
        where,
        orderBy: [{ [safeSortBy]: dir }, { id: 'asc' }],
        ...(isPaginated ? { skip, take } : {}),
        include: {
          _count: {
            select: { productPrices: true, sales: true }
          }
        }
      }),
      isPaginated ? prisma.client.count({ where }) : Promise.resolve(0)
    ]);

    const clientIds = clients.map(c => c.id);
    const salesSums = clientIds.length > 0
      ? await prisma.sale.groupBy({
          by: ['clientId'],
          where: { manufacturerId, clientId: { in: clientIds } },
          _sum: { revenue: true, profit: true }
        })
      : [];
    const salesMap = new Map(salesSums.map(s => [s.clientId, s._sum]));

    const formatted = clients.map(c => {
      const sums = salesMap.get(c.id);
      const totalRevenue = toDecimal(sums?.revenue || 0).toNumber();
      const totalProfit = toDecimal(sums?.profit || 0).toNumber();
      const avgMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;

      return {
        id: c.id,
        name: c.name,
        code: c.code,
        contact: c.contact,
        email: c.email,
        phone: c.phone,
        address: c.address,
        notes: c.notes,
        status: c.status,
        isArchived: c.isArchived,
        customPricesCount: c._count.productPrices,
        salesCount: c._count.sales,
        totalRevenue: Number(totalRevenue.toFixed(2)),
        totalProfit: Number(totalProfit.toFixed(2)),
        averageMargin: Number(avgMargin.toFixed(2)),
        updatedAt: c.updatedAt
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

// GET /api/clients/:id
const getClientById = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'clientId');
    const client = await prisma.client.findFirst({
      where: { id, manufacturerId },
      include: {
        productPrices: {
          include: { product: true }
        },
        sales: {
          include: { product: true },
          orderBy: { date: 'desc' },
          take: 30
        }
      }
    });

    if (!client) {
      return res.status(404).json({ error: 'Client not found or access denied' });
    }

    const customPrices = client.productPrices.map(cp => {
      const currentMfgCost = toDecimal(cp.product.manufacturingCost).toNumber();
      const sellingPrice = toDecimal(cp.sellingPrice).toNumber();
      const profit = sellingPrice - currentMfgCost;
      const margin = sellingPrice > 0 ? (profit / sellingPrice) * 100 : 0;
      const markup = currentMfgCost > 0 ? (profit / currentMfgCost) * 100 : 0;

      return {
        id: cp.id,
        productId: cp.productId,
        productName: cp.product.name,
        sku: cp.product.sku,
        category: cp.product.category,
        manufacturingCost: currentMfgCost,
        recommendedPrice: toDecimal(cp.product.recommendedSellingPrice).toNumber(),
        sellingPrice,
        profit: Number(profit.toFixed(2)),
        profitMargin: Number(margin.toFixed(2)),
        markup: Number(markup.toFixed(2)),
        isActive: cp.isActive,
        updatedAt: cp.updatedAt
      };
    });

    const salesHistory = client.sales.map(s => ({
      id: s.id,
      date: s.date,
      productId: s.productId,
      productName: s.product.name,
      sku: s.product.sku,
      quantity: toDecimal(s.quantity).toNumber(),
      sellingPrice: toDecimal(s.sellingPrice).toNumber(),
      costAtSale: toDecimal(s.costAtSale).toNumber(),
      revenue: toDecimal(s.revenue).toNumber(),
      totalCost: toDecimal(s.totalCost).toNumber(),
      profit: toDecimal(s.profit).toNumber(),
      profitMargin: toDecimal(s.profitMargin).toNumber(),
      notes: s.notes
    }));

    res.json({
      id: client.id,
      name: client.name,
      code: client.code,
      contact: client.contact,
      email: client.email,
      phone: client.phone,
      address: client.address,
      notes: client.notes,
      status: client.status,
      isArchived: client.isArchived,
      customPrices,
      salesHistory
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/clients
const createClient = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { name, code, contact, email, phone, address, notes } = req.body;

    if (!name || !code) {
      return res.status(400).json({ error: 'Client name and unique client code are required' });
    }

    const existing = await prisma.client.findUnique({ 
      where: { manufacturerId_code: { manufacturerId, code } } 
    });
    if (existing) {
      return res.status(400).json({ error: `Client code '${code}' is already registered in your account` });
    }

    const client = await prisma.client.create({
      data: {
        manufacturerId,
        name,
        code,
        contact,
        email,
        phone,
        address,
        notes
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'CREATE',
        entity: 'Client',
        entityId: client.id,
        details: `Created client '${name}' (${code})`
      }
    });

    res.status(201).json(client);
  } catch (error) {
    next(error);
  }
};

// PUT /api/clients/:id
const updateClient = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'clientId');
    const { name, code, contact, email, phone, address, notes, status } = req.body;

    const existing = await prisma.client.findFirst({ 
      where: { id, manufacturerId } 
    });
    
    if (!existing) {
      return res.status(404).json({ error: 'Client not found or access denied' });
    }

    if (code && code !== existing.code) {
      const codeCheck = await prisma.client.findUnique({ 
        where: { manufacturerId_code: { manufacturerId, code } } 
      });
      if (codeCheck) {
        return res.status(400).json({ error: `Client code '${code}' is already registered` });
      }
    }

    const updated = await prisma.client.update({
      where: { id },
      data: {
        name: name || existing.name,
        code: code || existing.code,
        contact: contact !== undefined ? contact : existing.contact,
        email: email !== undefined ? email : existing.email,
        phone: phone !== undefined ? phone : existing.phone,
        address: address !== undefined ? address : existing.address,
        notes: notes !== undefined ? notes : existing.notes,
        status: status || existing.status,
        updatedAt: new Date()
      }
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/clients/:id
const deleteClient = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const clientId = parsePositiveInt(req.params.id, 'clientId');

    const existing = await prisma.client.findFirst({
      where: { id: clientId, manufacturerId },
      include: {
        _count: { select: { sales: true } }
      }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Client not found or access denied' });
    }

    if (existing._count.sales > 0) {
      const archived = await prisma.client.update({
        where: { id: clientId },
        data: { isArchived: true, status: 'archived', archivedAt: new Date() }
      });
      return res.json({
        message: `Client has ${existing._count.sales} historical sales and has been archived.`,
        archived: true,
        client: archived
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.clientProductPrice.deleteMany({ where: { clientId, manufacturerId } });
      await tx.clientPriceHistory.deleteMany({ where: { clientId, manufacturerId } });
      await tx.client.delete({ where: { id: clientId } });
    });

    res.json({ message: 'Client deleted successfully', deleted: true });
  } catch (error) {
    next(error);
  }
};

// GET /api/clients/profit-analysis (Matrix across all clients & products)
const getAllClientsProfitAnalysis = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    
    const clients = await prisma.client.findMany({
      where: { isArchived: false, manufacturerId },
      include: {
        productPrices: {
          include: { product: true }
        },
        sales: {
          include: { product: true }
        }
      }
    });

    const analysis = [];
    const clientSummaries = [];

    for (const client of clients) {
      let totalClientRevenue = 0;
      let totalClientCost = 0;
      let totalClientProfit = 0;
      let totalQuantitySold = 0;

      for (const cp of client.productPrices) {
        if (cp.product.isArchived) continue;
        const currentCost = toDecimal(cp.product.manufacturingCost).toNumber();
        const sellingPrice = toDecimal(cp.sellingPrice).toNumber();
        const profit = sellingPrice - currentCost;
        const margin = sellingPrice > 0 ? (profit / sellingPrice) * 100 : 0;
        const markup = currentCost > 0 ? (profit / currentCost) * 100 : 0;

        // Sales totals for this client & product
        const matchedSales = client.sales.filter(s => s.productId === cp.productId);
        const qtySold = matchedSales.reduce((acc, s) => acc + toDecimal(s.quantity).toNumber(), 0);
        const revenue = matchedSales.reduce((acc, s) => acc + toDecimal(s.revenue).toNumber(), 0);
        const cost = matchedSales.reduce((acc, s) => acc + toDecimal(s.totalCost).toNumber(), 0);
        const salesProfit = revenue - cost;

        totalClientRevenue += revenue;
        totalClientCost += cost;
        totalClientProfit += salesProfit;
        totalQuantitySold += qtySold;

        analysis.push({
          clientId: client.id,
          clientName: client.name,
          clientCode: client.code,
          productId: cp.productId,
          productName: cp.product.name,
          sku: cp.product.sku,
          category: cp.product.category,
          currentManufacturingCost: currentCost,
          sellingPrice,
          unitProfit: Number(profit.toFixed(2)),
          markupPercentage: Number(markup.toFixed(2)),
          profitMarginPercentage: Number(margin.toFixed(2)),
          totalQuantitySold: qtySold,
          totalRevenue: Number(revenue.toFixed(2)),
          totalHistoricalProfit: Number(salesProfit.toFixed(2))
        });
      }

      clientSummaries.push({
        clientId: client.id,
        clientName: client.name,
        clientCode: client.code,
        totalRevenue: Number(totalClientRevenue.toFixed(2)),
        totalCost: Number(totalClientCost.toFixed(2)),
        totalProfit: Number(totalClientProfit.toFixed(2)),
        averageMargin: totalClientRevenue > 0 ? Number(((totalClientProfit / totalClientRevenue) * 100).toFixed(2)) : 0,
        totalUnitsSold: totalQuantitySold
      });
    }

    res.json({
      details: analysis,
      clientSummaries
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getClients,
  getClientById,
  createClient,
  updateClient,
  deleteClient,
  getAllClientsProfitAnalysis
};
