const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, sanitizeSortBy, parseDecimalInput, parseValidDate } = require('../utils/validation');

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
        { client: { name: { contains: search } } },
        { product: { name: { contains: search } } },
        { product: { sku: { contains: search } } },
        { notes: { contains: search } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_SALE_SORT_FIELDS, 'date');

    const sales = await prisma.sale.findMany({
      where,
      orderBy: { [safeSortBy]: sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc' },
      include: {
        client: true,
        product: true,
        user: { select: { id: true, name: true, email: true } }
      }
    });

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
      let lockedCostAtSale = toDecimal(product.manufacturingCost);
      if (date) {
        const productCreatedDay = new Date(product.createdAt.toISOString().slice(0, 10));
        const saleDay = new Date(saleDate.toISOString().slice(0, 10));
        if (saleDay < productCreatedDay) {
          const err = new Error('Sale date cannot precede product creation date');
          err.statusCode = 400;
          throw err;
        }

        const firstChangeAfterSale = await tx.costChangeHistory.findFirst({
          where: {
            productId: parsedProductId,
            manufacturerId,
            changedAt: { gt: saleDate }
          },
          orderBy: { changedAt: 'asc' }
        });

        if (firstChangeAfterSale) {
          lockedCostAtSale = toDecimal(firstChangeAfterSale.previousCost);
        } else if (
          product.lastRecalculatedAt &&
          new Date(product.lastRecalculatedAt.toISOString().slice(0, 10)) > saleDay
        ) {
          // Product cost was recalculated on a later calendar day without a cost history record
          const err = new Error('Historical manufacturing cost is unavailable for the requested backdated sale date');
          err.statusCode = 400;
          throw err;
        }
      }
      const saleRevenue = saleQty.times(resolvedSellingPrice);
      const saleTotalCost = saleQty.times(lockedCostAtSale);
      const saleProfit = saleRevenue.minus(saleTotalCost);
      const saleProfitMargin = saleRevenue.greaterThan(0)
        ? saleProfit.dividedBy(saleRevenue).times(100)
        : toDecimal(0);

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
    
    const sales = await prisma.sale.findMany({
      where: { manufacturerId },
      include: { client: true, product: true },
      orderBy: { date: 'asc' }
    });

    let totalRevenue = 0;
    let totalCost = 0;
    let totalProfit = 0;

    const monthlyMap = new Map();
    const productMap = new Map();
    const clientMap = new Map();

    for (const s of sales) {
      const rev = toDecimal(s.revenue).toNumber();
      const cost = toDecimal(s.totalCost).toNumber();
      const profit = toDecimal(s.profit).toNumber();
      const qty = toDecimal(s.quantity).toNumber();

      totalRevenue += rev;
      totalCost += cost;
      totalProfit += profit;

      // Group by Month (YYYY-MM)
      const monthKey = new Date(s.date).toISOString().slice(0, 7);
      if (!monthlyMap.has(monthKey)) {
        monthlyMap.set(monthKey, { month: monthKey, revenue: 0, cost: 0, profit: 0, units: 0 });
      }
      const m = monthlyMap.get(monthKey);
      m.revenue += rev;
      m.cost += cost;
      m.profit += profit;
      m.units += qty;

      // Group by Product
      if (!productMap.has(s.productId)) {
        productMap.set(s.productId, { name: s.product.name, sku: s.product.sku, revenue: 0, profit: 0, units: 0 });
      }
      const p = productMap.get(s.productId);
      p.revenue += rev;
      p.profit += profit;
      p.units += qty;

      // Group by Client
      if (!clientMap.has(s.clientId)) {
        clientMap.set(s.clientId, { name: s.client.name, code: s.client.code, revenue: 0, profit: 0, units: 0 });
      }
      const c = clientMap.get(s.clientId);
      c.revenue += rev;
      c.profit += profit;
      c.units += qty;
    }

    const overallMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;

    res.json({
      summary: {
        totalRevenue: Number(totalRevenue.toFixed(2)),
        totalCost: Number(totalCost.toFixed(2)),
        totalProfit: Number(totalProfit.toFixed(2)),
        averageProfitMargin: Number(overallMargin.toFixed(2)),
        totalSalesCount: sales.length
      },
      monthlyTrends: Array.from(monthlyMap.values()).map(m => ({
        ...m,
        revenue: Number(m.revenue.toFixed(2)),
        cost: Number(m.cost.toFixed(2)),
        profit: Number(m.profit.toFixed(2))
      })),
      productBreakdown: Array.from(productMap.values()).map(p => ({
        ...p,
        revenue: Number(p.revenue.toFixed(2)),
        profit: Number(p.profit.toFixed(2))
      })),
      clientBreakdown: Array.from(clientMap.values()).map(c => ({
        ...c,
        revenue: Number(c.revenue.toFixed(2)),
        profit: Number(c.profit.toFixed(2))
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
