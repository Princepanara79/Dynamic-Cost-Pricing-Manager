const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const IntelligentPricingService = require('../services/IntelligentPricingService');
const ForecastingAndBiService = require('../services/ForecastingAndBiService');
const { getTenantContext } = require('../middleware/auth');
const { parseDecimalInput } = require('../utils/validation');
const { toDecimal } = require('../utils/decimalUtils');

// POST /api/break-even/analyze
const analyzeBreakEven = async (req, res, next) => {
  try {
    const sellingPrice = parseDecimalInput(req.body.sellingPrice, 'sellingPrice', { required: true, min: 0 });
    const variableCost = parseDecimalInput(req.body.variableCostPerUnit, 'variableCostPerUnit', { required: true, min: 0 });
    const fixedCosts = parseDecimalInput(req.body.fixedCosts, 'fixedCosts', { required: true, min: 0 });
    const targetProfit = req.body.targetProfit !== undefined && req.body.targetProfit !== null && req.body.targetProfit !== ''
      ? parseDecimalInput(req.body.targetProfit, 'targetProfit', { min: 0 })
      : new Decimal(0);
    const expectedQty = req.body.expectedQuantity !== undefined && req.body.expectedQuantity !== null && req.body.expectedQuantity !== ''
      ? parseDecimalInput(req.body.expectedQuantity, 'expectedQuantity', { min: 0 })
      : null;
    const isDiscrete = req.body.isDiscreteUnit !== false;

    const contributionPerUnit = sellingPrice.minus(variableCost);
    const contributionMarginRatio = sellingPrice.gt(0)
      ? contributionPerUnit.dividedBy(sellingPrice)
      : new Decimal(0);

    const hasFiniteBreakEven = contributionPerUnit.gt(0);

    let breakEvenQuantity = null;
    let breakEvenRevenue = null;
    let targetProfitQuantity = null;

    if (hasFiniteBreakEven) {
      const rawBeQty = fixedCosts.dividedBy(contributionPerUnit);
      breakEvenQuantity = isDiscrete ? rawBeQty.ceil() : rawBeQty;
      breakEvenRevenue = fixedCosts.dividedBy(contributionMarginRatio);

      const rawTargetQty = fixedCosts.plus(targetProfit).dividedBy(contributionPerUnit);
      targetProfitQuantity = isDiscrete ? rawTargetQty.ceil() : rawTargetQty;
    }

    const expectedProfitOrLoss = expectedQty !== null
      ? expectedQty.times(contributionPerUnit).minus(fixedCosts)
      : null;

    // Generate chart series points up to max(2 * BEQ, expectedQty, 100)
    const maxChartQty = hasFiniteBreakEven
      ? Math.max(Number(breakEvenQuantity.times(2).toFixed(0)), expectedQty ? Number(expectedQty.toFixed(0)) : 0, 10)
      : Math.max(expectedQty ? Number(expectedQty.toFixed(0)) : 100, 100);

    const steps = 10;
    const chartData = [];
    for (let i = 0; i <= steps; i++) {
      const q = new Decimal(maxChartQty).times(i).dividedBy(steps);
      const rev = q.times(sellingPrice);
      const totalCost = fixedCosts.plus(q.times(variableCost));
      chartData.push({
        quantity: Number(q.toFixed(isDiscrete ? 0 : 2)),
        revenue: Number(rev.toFixed(2)),
        fixedCost: Number(fixedCosts.toFixed(2)),
        totalCost: Number(totalCost.toFixed(2)),
        profit: Number(rev.minus(totalCost).toFixed(2))
      });
    }

    res.json({
      sellingPrice: Number(sellingPrice.toFixed(2)),
      variableCostPerUnit: Number(variableCost.toFixed(2)),
      fixedCosts: Number(fixedCosts.toFixed(2)),
      targetProfit: Number(targetProfit.toFixed(2)),
      contributionPerUnit: Number(contributionPerUnit.toFixed(4)),
      contributionMarginRatioPct: Number(contributionMarginRatio.times(100).toFixed(2)),
      hasFiniteBreakEven,
      explanation: hasFiniteBreakEven
        ? 'Contribution per unit is positive; break-even is achievable.'
        : 'Contribution per unit is zero or negative. No finite positive break-even quantity exists under these inputs.',
      breakEvenQuantity: breakEvenQuantity !== null ? Number(breakEvenQuantity.toFixed(isDiscrete ? 0 : 4)) : null,
      breakEvenRevenue: breakEvenRevenue !== null ? Number(breakEvenRevenue.toFixed(2)) : null,
      targetProfitQuantity: targetProfitQuantity !== null ? Number(targetProfitQuantity.toFixed(isDiscrete ? 0 : 4)) : null,
      expectedProfitOrLoss: expectedProfitOrLoss !== null ? Number(expectedProfitOrLoss.toFixed(2)) : null,
      chartData
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/dashboard/commercial
const getCommercialDashboard = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const in30Days = new Date(Date.now() + 30 * 86400000);

    const [
      activeSuppliers,
      expiringQuotes,
      activeAlerts,
      criticalAlerts,
      pendingApprovals,
      quotationsByStatus,
      quotationValueAgg,
      batchesByStatus,
      batchVarianceAgg,
      rawMaterialsInv
    ] = await Promise.all([
      prisma.supplier.count({ where: { manufacturerId, isArchived: false } }),
      prisma.supplierMaterial.count({
        where: { manufacturerId, expiryDate: { gte: new Date(), lte: in30Days } }
      }),
      prisma.businessAlert.count({ where: { manufacturerId, status: { in: ['new', 'acknowledged'] } } }),
      prisma.businessAlert.count({ where: { manufacturerId, status: { in: ['new', 'acknowledged'] }, severity: 'critical' } }),
      prisma.priceChangeRequest.count({ where: { manufacturerId, status: 'pending' } }),
      prisma.quotation.groupBy({
        by: ['status'],
        where: { manufacturerId },
        _count: { _all: true }
      }),
      prisma.quotation.aggregate({
        where: { manufacturerId, status: { in: ['issued', 'accepted'] } },
        _sum: { grandTotal: true }
      }),
      prisma.productionBatch.groupBy({
        by: ['status'],
        where: { manufacturerId },
        _count: { _all: true }
      }),
      prisma.productionBatch.aggregate({
        where: { manufacturerId, status: 'completed' },
        _sum: { costVariance: true }
      }),
      prisma.rawMaterial.findMany({
        where: { manufacturerId, isArchived: false },
        select: { onHandQty: true, reservedQty: true, weightedAvgCost: true, minStockLevel: true, reorderLevel: true }
      })
    ]);

    let totalInventoryValuation = new Decimal(0);
    let lowStockItems = 0;
    for (const m of rawMaterialsInv) {
      const onHand = toDecimal(m.onHandQty);
      const avail = onHand.minus(toDecimal(m.reservedQty));
      totalInventoryValuation = totalInventoryValuation.plus(onHand.times(toDecimal(m.weightedAvgCost)));
      const threshold = Decimal.max(toDecimal(m.minStockLevel), toDecimal(m.reorderLevel));
      if (threshold.gt(0) && avail.lte(threshold)) lowStockItems++;
    }

    const qtMap = Object.fromEntries(quotationsByStatus.map((q) => [q.status, q._count._all]));
    const totalIssuedOrAccepted = (qtMap.issued || 0) + (qtMap.accepted || 0);
    const conversionRate = totalIssuedOrAccepted > 0
      ? Number((((qtMap.accepted || 0) / totalIssuedOrAccepted) * 100).toFixed(1))
      : 0;

    const batchMap = Object.fromEntries(batchesByStatus.map((b) => [b.status, b._count._all]));

    res.json({
      procurement: {
        activeSuppliers,
        expiringQuotes
      },
      pricingAndRisk: {
        activeAlerts,
        criticalAlerts,
        pendingApprovals
      },
      quotations: {
        draft: qtMap.draft || 0,
        issued: qtMap.issued || 0,
        accepted: qtMap.accepted || 0,
        expired: qtMap.expired || 0,
        pipelineValue: Number(toDecimal(quotationValueAgg._sum.grandTotal || 0).toFixed(2)),
        conversionRatePct: conversionRate
      },
      production: {
        planned: batchMap.planned || 0,
        inProgress: batchMap.in_progress || 0,
        completed: batchMap.completed || 0,
        totalCostVariance: Number(toDecimal(batchVarianceAgg._sum.costVariance || 0).toFixed(2))
      },
      inventory: {
        totalValuation: Number(totalInventoryValuation.toFixed(2)),
        lowStockItems
      }
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/intelligence/pricing-recommendations/:productId
const getPricingRecommendations = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const result = await IntelligentPricingService.getProductRecommendations(manufacturerId, req.params.productId, req.query);
    if (!result) return res.status(404).json({ error: 'Product not found' });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// GET /api/intelligence/forecast/material/:rawMaterialId
const forecastMaterialCost = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const horizonDays = req.query.horizonDays || 30;
    const result = await ForecastingAndBiService.forecastMaterialCost(manufacturerId, req.params.rawMaterialId, horizonDays);
    if (!result) return res.status(404).json({ error: 'Raw material not found' });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// GET /api/intelligence/forecast/demand/:productId
const forecastProductDemand = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const horizonPeriods = req.query.horizonPeriods || 4;
    const result = await ForecastingAndBiService.forecastProductDemand(manufacturerId, req.params.productId, horizonPeriods);
    if (!result) return res.status(404).json({ error: 'Product not found' });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// POST /api/intelligence/forecast/profitability
const forecastProfitability = async (req, res, next) => {
  try {
    const result = ForecastingAndBiService.computeProfitabilityForecast(req.body || {});
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// POST /api/intelligence/sensitivity
const computeSensitivity = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { productId, salesQty = 100, discountPct = 0 } = req.body || {};
    const product = await prisma.product.findFirst({
      where: { id: Number(productId), manufacturerId }
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    const matrix = ForecastingAndBiService.computeSensitivityMatrix({ product, salesQty, discountPct });
    res.json({ productId: product.id, name: product.name, matrix });
  } catch (error) {
    next(error);
  }
};

// GET /api/intelligence/bi-insights
const getBusinessIntelligenceInsights = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const result = await ForecastingAndBiService.getBusinessIntelligenceInsights(manufacturerId);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  analyzeBreakEven,
  getCommercialDashboard,
  getPricingRecommendations,
  forecastMaterialCost,
  forecastProductDemand,
  forecastProfitability,
  computeSensitivity,
  getBusinessIntelligenceInsights
};
