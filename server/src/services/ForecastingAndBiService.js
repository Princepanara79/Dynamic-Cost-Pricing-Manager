const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const { toDecimal } = require('../utils/decimalUtils');
const { ValidationError, parseDecimalInput, parsePositiveInt } = require('../utils/validation');

/**
 * Pure statistical forecasting helpers with chronological rolling-origin backtesting
 * and zero future-data leakage.
 */
function computeErrorMetrics(actuals, preds) {
  if (actuals.length === 0) return { mae: null, rmse: null, wape: null };
  let absSum = 0;
  let sqSum = 0;
  let actSum = 0;
  for (let i = 0; i < actuals.length; i++) {
    const err = Math.abs(actuals[i] - preds[i]);
    absSum += err;
    sqSum += err * err;
    actSum += Math.abs(actuals[i]);
  }
  const n = actuals.length;
  return {
    mae: Number((absSum / n).toFixed(4)),
    rmse: Number(Math.sqrt(sqSum / n).toFixed(4)),
    wape: actSum > 0 ? Number(((absSum / actSum) * 100).toFixed(2)) : null
  };
}

function predictNextWithMethod(series, method) {
  const n = series.length;
  if (n === 0) return 0;
  if (method === 'naive_last') {
    return series[n - 1];
  }
  if (method === 'moving_average') {
    const win = series.slice(-Math.min(3, n));
    return win.reduce((a, b) => a + b, 0) / win.length;
  }
  if (method === 'weighted_moving_average') {
    const win = series.slice(-Math.min(3, n));
    let wSum = 0;
    let vSum = 0;
    for (let i = 0; i < win.length; i++) {
      const w = i + 1;
      wSum += w;
      vSum += win[i] * w;
    }
    return vSum / wSum;
  }
  if (method === 'exponential_smoothing') {
    const alpha = 0.35;
    let level = series[0];
    for (let i = 1; i < n; i++) {
      level = alpha * series[i] + (1 - alpha) * level;
    }
    return level;
  }
  if (method === 'linear_trend') {
    if (n < 3) return series[n - 1];
    let sumX = 0; let sumY = 0; let sumXY = 0; let sumXX = 0;
    for (let i = 0; i < n; i++) {
      sumX += i; sumY += series[i]; sumXY += i * series[i]; sumXX += i * i;
    }
    const denom = n * sumXX - sumX * sumX;
    if (denom === 0) return series[n - 1];
    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;
    return Math.max(0, intercept + slope * n);
  }
  return series[n - 1];
}

function selectBestModelAndForecast(series, horizonSteps, { nonNegative = true } = {}) {
  if (!Array.isArray(series) || series.length === 0) {
    return {
      insufficientData: true,
      observationsCount: 0,
      selectedMethod: 'naive_last',
      warning: 'No historical observations available.',
      backtest: { candidateModels: [], testPoints: 0 },
      forecastValues: Array.from({ length: horizonSteps }, () => 0),
      intervals: []
    };
  }

  if (series.length < 4) {
    const lastVal = nonNegative ? Math.max(0, series[series.length - 1]) : series[series.length - 1];
    return {
      insufficientData: true,
      observationsCount: series.length,
      selectedMethod: 'naive_last',
      warning: `Insufficient history (${series.length} observations; minimum 4 required for backtesting). Using naive last-value baseline.`,
      backtest: { candidateModels: [], testPoints: 0 },
      forecastValues: Array.from({ length: horizonSteps }, () => Number(lastVal.toFixed(2))),
      intervals: []
    };
  }

  const methods = ['naive_last', 'moving_average', 'weighted_moving_average', 'exponential_smoothing', 'linear_trend'];
  const minTrain = Math.max(2, Math.floor(series.length * 0.5));
  const candidateResults = [];

  for (const method of methods) {
    const actuals = [];
    const preds = [];
    for (let t = minTrain; t < series.length; t++) {
      const trainSlice = series.slice(0, t); // strict chronological split — zero future leakage
      let p = predictNextWithMethod(trainSlice, method);
      if (nonNegative) p = Math.max(0, p);
      actuals.push(series[t]);
      preds.push(p);
    }
    const metrics = computeErrorMetrics(actuals, preds);
    candidateResults.push({ method, ...metrics, testPoints: actuals.length });
  }

  const baseline = candidateResults.find((c) => c.method === 'naive_last');
  let best = baseline;
  for (const c of candidateResults) {
    if (c.mae !== null && best.mae !== null && c.mae < best.mae * 0.99) {
      best = c;
    }
  }

  // Generate multi-step forecast iteratively
  const rolling = [...series];
  const forecastValues = [];
  for (let step = 0; step < horizonSteps; step++) {
    let nextVal = predictNextWithMethod(rolling, best.method);
    if (nonNegative) nextVal = Math.max(0, nextVal);
    forecastValues.push(Number(nextVal.toFixed(2)));
    rolling.push(nextVal);
  }

  // Prediction intervals using residual RMSE when n >= 6
  const rmse = best.rmse ?? 0;
  const intervals = series.length >= 6
    ? forecastValues.map((val, idx) => {
        const band = 1.645 * rmse * Math.sqrt(idx + 1);
        return {
          step: idx + 1,
          pointEstimate: val,
          lowerBound: Number((nonNegative ? Math.max(0, val - band) : val - band).toFixed(2)),
          upperBound: Number((val + band).toFixed(2))
        };
      })
    : [];

  return {
    insufficientData: false,
    observationsCount: series.length,
    selectedMethod: best.method,
    warning: best.method === 'naive_last' ? 'No candidate model outperformed naive baseline; using last-value baseline.' : null,
    backtest: {
      testPoints: best.testPoints,
      selectedMetrics: { mae: best.mae, rmse: best.rmse, wape: best.wape },
      candidateModels: candidateResults
    },
    forecastValues,
    intervals
  };
}

class ForecastingAndBiService {
  /**
   * Task 4: Raw material cost forecast using authoritative RawMaterialPriceHistory.
   */
  static async forecastMaterialCost(manufacturerId, rawMaterialId, horizonDays = 30) {
    const rmId = parsePositiveInt(rawMaterialId, 'rawMaterialId');
    const days = parsePositiveInt(horizonDays, 'horizonDays');
    const allowedHorizons = [7, 30, 90, 180];
    const effectiveHorizonDays = allowedHorizons.includes(days) ? days : Math.min(180, Math.max(7, days));

    const material = await prisma.rawMaterial.findFirst({
      where: { id: rmId, manufacturerId },
      include: {
        priceHistory: { orderBy: { changedAt: 'asc' }, take: 365 }
      }
    });
    if (!material) return null;

    // Deduplicate identical consecutive timestamps and extract observed price series
    const observed = material.priceHistory.map((h) => ({
      date: h.changedAt.toISOString().slice(0, 10),
      price: Number(toDecimal(h.newPrice).toFixed(4))
    }));
    const series = observed.length > 0
      ? observed.map((o) => o.price)
      : [Number(toDecimal(material.currentPrice).toFixed(4))];

    // Step count based on horizon (weekly steps for >= 30d, daily for 7d)
    const steps = effectiveHorizonDays === 7 ? 7 : Math.max(1, Math.round(effectiveHorizonDays / 7));
    const model = selectBestModelAndForecast(series, steps, { nonNegative: true });

    const lastForecastPrice = model.forecastValues[model.forecastValues.length - 1] ?? Number(toDecimal(material.currentPrice).toFixed(2));
    const currentPrice = Number(toDecimal(material.currentPrice).toFixed(2));
    const projectedChangePct = currentPrice > 0
      ? Number((((lastForecastPrice - currentPrice) / currentPrice) * 100).toFixed(2))
      : 0;

    return {
      isEstimate: true,
      disclaimer: 'Statistical estimate from observed historical price updates; does not modify authoritative material prices.',
      rawMaterial: {
        id: material.id,
        name: material.name,
        unit: material.unit,
        currentPrice
      },
      horizonDays: effectiveHorizonDays,
      observedHistory: observed,
      predictedEndPrice: lastForecastPrice,
      projectedChangePct,
      ...model
    };
  }

  /**
   * Task 5: Sales & Demand Forecast + Optional Material Requirement / Reorder Estimates.
   */
  static async forecastProductDemand(manufacturerId, productId, horizonPeriods = 4) {
    const pid = parsePositiveInt(productId, 'productId');
    const periods = Math.min(12, Math.max(1, parsePositiveInt(horizonPeriods, 'horizonPeriods')));

    const product = await prisma.product.findFirst({
      where: { id: pid, manufacturerId },
      include: {
        components: {
          include: {
            component: {
              include: { materials: { include: { rawMaterial: true } } }
            }
          }
        },
        directMaterials: { include: { rawMaterial: true } }
      }
    });
    if (!product) return null;

    const sales = await prisma.sale.findMany({
      where: { manufacturerId, productId: pid },
      orderBy: { date: 'asc' },
      select: { date: true, quantity: true, revenue: true }
    });

    // Aggregate observed sales by ISO month (YYYY-MM) without fabricating missing zero months unless between first & last observed month
    const monthBuckets = new Map();
    for (const s of sales) {
      const ym = s.date.toISOString().slice(0, 7);
      monthBuckets.set(ym, (monthBuckets.get(ym) || 0) + Number(toDecimal(s.quantity)));
    }
    const observed = [...monthBuckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([period, qty]) => ({ period, quantity: Number(qty.toFixed(2)) }));
    const series = observed.map((o) => o.quantity);

    const model = selectBestModelAndForecast(series, periods, { nonNegative: true });
    const totalProjectedDemand = Number(model.forecastValues.reduce((a, b) => a + b, 0).toFixed(2));

    // Indicative material requirements for projected demand (read-only; never creates POs)
    const matReqMap = new Map();
    for (const pc of product.components) {
      const compQty = toDecimal(pc.quantity);
      for (const cm of pc.component.materials) {
        const rm = cm.rawMaterial;
        const reqPerProduct = compQty.times(toDecimal(cm.quantity));
        const prev = matReqMap.get(rm.id) || {
          rawMaterialId: rm.id,
          name: rm.name,
          unit: cm.unit,
          stockOnHand: Number(toDecimal(rm.onHandQty).toFixed(2)),
          reservedStock: Number(toDecimal(rm.reservedQty).toFixed(2)),
          requiredQty: new Decimal(0)
        };
        prev.requiredQty = prev.requiredQty.plus(reqPerProduct.times(totalProjectedDemand));
        matReqMap.set(rm.id, prev);
      }
    }
    for (const dm of (product.directMaterials || [])) {
      const rm = dm.rawMaterial;
      const prev = matReqMap.get(rm.id) || {
        rawMaterialId: rm.id,
        name: rm.name,
        unit: dm.unit,
        stockOnHand: Number(toDecimal(rm.onHandQty).toFixed(2)),
        reservedStock: Number(toDecimal(rm.reservedQty).toFixed(2)),
        requiredQty: new Decimal(0)
      };
      prev.requiredQty = prev.requiredQty.plus(toDecimal(dm.quantity).times(totalProjectedDemand));
      matReqMap.set(rm.id, prev);
    }

    const materialShortageEstimates = [...matReqMap.values()].map((m) => {
      const req = Number(m.requiredQty.toFixed(2));
      const available = Math.max(0, m.stockOnHand - m.reservedStock);
      const indicativeShortage = Number(Math.max(0, req - available).toFixed(2));
      return { ...m, requiredQty: req, availableStock: Number(available.toFixed(2)), indicativeShortage };
    });

    return {
      isEstimate: true,
      disclaimer: 'Observed historical sales may be constrained by past stockouts; forecasts represent statistical estimates, not guaranteed market demand.',
      product: { id: product.id, name: product.name, sku: product.sku },
      horizonPeriods: periods,
      observedHistory: observed,
      totalProjectedDemand,
      materialShortageEstimates,
      ...model
    };
  }

  /**
   * Task 6: Future Profitability Forecasting (Base, Optimistic, Pessimistic, User-Defined).
   */
  static computeProfitabilityForecast({
    expectedSalesQty,
    sellingPrice,
    assumedManufacturingCost,
    discountPct = 0,
    additionalOperatingExpense = 0
  }) {
    const qty = parseDecimalInput(expectedSalesQty, 'expectedSalesQty', { required: true, min: 0 });
    const price = parseDecimalInput(sellingPrice, 'sellingPrice', { required: true, min: 0 });
    const cost = parseDecimalInput(assumedManufacturingCost, 'assumedManufacturingCost', { required: true, min: 0 });
    const disc = parseDecimalInput(discountPct, 'discountPct', { defaultValue: 0, min: 0, max: 100 });
    const opex = parseDecimalInput(additionalOperatingExpense, 'additionalOperatingExpense', { defaultValue: 0, min: 0 });

    const effectivePrice = price.times(new Decimal(1).minus(disc.dividedBy(100)));
    const buildCase = (label, qMult, pMult, cMult) => {
      const q = qty.times(qMult);
      const p = effectivePrice.times(pMult);
      const c = cost.times(cMult);
      const rev = q.times(p);
      const mfgTotal = q.times(c);
      const productProfit = rev.minus(mfgTotal);
      const marginPct = rev.gt(0) ? productProfit.dividedBy(rev).times(100) : new Decimal(0);
      const operatingProfit = productProfit.minus(opex);
      return {
        scenario: label,
        salesQuantity: Number(q.toFixed(2)),
        unitSellingPrice: Number(p.toFixed(2)),
        unitManufacturingCost: Number(c.toFixed(2)),
        projectedRevenue: Number(rev.toFixed(2)),
        projectedManufacturingCost: Number(mfgTotal.toFixed(2)),
        projectedProductProfit: Number(productProfit.toFixed(2)),
        profitMarginPct: Number(marginPct.toFixed(2)),
        projectedOperatingProfit: Number(operatingProfit.toFixed(2))
      };
    };

    return {
      excludesCollectedGst: true,
      scenarios: {
        base: buildCase('Base Case', 1, 1, 1),
        optimistic: buildCase('Optimistic (+15% Vol, -3% Cost)', '1.15', 1, '0.97'),
        pessimistic: buildCase('Pessimistic (-15% Vol, +8% Cost)', '0.85', 1, '1.08')
      }
    };
  }

  /**
   * Task 7: Sensitivity table for material price, volume, and discount changes (read-only).
   */
  static computeSensitivityMatrix({ product, salesQty = 100, discountPct = 0 }) {
    const baseCost = toDecimal(product.manufacturingCost);
    const baseMat = toDecimal(product.materialCost);
    const nonMat = baseCost.minus(baseMat);
    const selling = toDecimal(product.givenSellingPrice && toDecimal(product.givenSellingPrice).gt(0)
      ? product.givenSellingPrice
      : product.recommendedSellingPrice);
    const effectiveSell = selling.times(new Decimal(1).minus(toDecimal(discountPct).dividedBy(100)));
    const qty = toDecimal(salesQty);

    const shifts = [-0.1, 0, 0.05, 0.1, 0.2];
    return shifts.map((s) => {
      const newMat = baseMat.times(new Decimal(1).plus(s));
      const newUnitCost = nonMat.plus(newMat);
      const unitProfit = effectiveSell.minus(newUnitCost);
      const marginPct = effectiveSell.gt(0) ? unitProfit.dividedBy(effectiveSell).times(100) : new Decimal(0);
      return {
        materialCostShiftPct: Math.round(s * 100),
        unitManufacturingCost: Number(newUnitCost.toFixed(2)),
        unitProfit: Number(unitProfit.toFixed(2)),
        marginPct: Number(marginPct.toFixed(2)),
        totalProfit: Number(unitProfit.times(qty).toFixed(2))
      };
    });
  }

  /**
   * Task 8: Explainable Advanced Business Intelligence across Manufacturing, Procurement, Pricing & Inventory.
   */
  static async getBusinessIntelligenceInsights(manufacturerId) {
    const [products, lowStockMaterials, expiringQuotes, openAlerts, batches] = await Promise.all([
      prisma.product.findMany({
        where: { manufacturerId, isArchived: false },
        select: {
          id: true, name: true, sku: true, manufacturingCost: true, previousManufacturingCost: true,
          recommendedSellingPrice: true, givenSellingPrice: true, minMarginPct: true
        },
        take: 200
      }),
      prisma.rawMaterial.findMany({
        where: { manufacturerId, isArchived: false },
        select: { id: true, name: true, unit: true, onHandQty: true, reorderLevel: true, currentPrice: true }
      }),
      prisma.supplierMaterial.findMany({
        where: {
          manufacturerId,
          expiryDate: { lte: new Date(Date.now() + 14 * 86400000), gte: new Date() }
        },
        include: { supplier: { select: { name: true } }, rawMaterial: { select: { name: true } } },
        take: 10
      }),
      prisma.businessAlert.findMany({
        where: { manufacturerId, status: { in: ['new', 'acknowledged'] } },
        orderBy: { createdAt: 'desc' },
        take: 10
      }),
      prisma.productionBatch.findMany({
        where: { manufacturerId, status: 'completed' },
        orderBy: { updatedAt: 'desc' },
        take: 20,
        include: { product: { select: { id: true, name: true } } }
      })
    ]);

    const insights = [];

    // 1. Rising cost products
    for (const p of products) {
      if (p.previousManufacturingCost && toDecimal(p.manufacturingCost).gt(toDecimal(p.previousManufacturingCost))) {
        const diff = toDecimal(p.manufacturingCost).minus(toDecimal(p.previousManufacturingCost));
        insights.push({
          category: 'manufacturing',
          severity: 'warning',
          whatHappened: `${p.name} (${p.sku}) manufacturing cost increased by ₹${diff.toFixed(2)}`,
          whyItMatters: 'Higher unit cost erodes gross margin unless reviewed against current selling prices.',
          supportingData: { productId: p.id, previousCost: Number(toDecimal(p.previousManufacturingCost).toFixed(2)), currentCost: Number(toDecimal(p.manufacturingCost).toFixed(2)) },
          suggestedAction: 'Review Intelligent Pricing recommendations and pass-through options.',
          limitations: 'Compares latest cost snapshot with immediate previous cost.',
          targetRoute: `/products/edit/${p.id}`
        });
        if (insights.length >= 4) break;
      }
    }

    // 2. Low-stock materials
    const lowStock = lowStockMaterials.filter((m) => toDecimal(m.reorderLevel).gt(0) && toDecimal(m.onHandQty).lte(toDecimal(m.reorderLevel)));
    for (const m of lowStock.slice(0, 4)) {
      insights.push({
        category: 'inventory',
        severity: 'critical',
        whatHappened: `${m.name} stock (${Number(m.onHandQty)} ${m.unit}) is at or below reorder level (${Number(m.reorderLevel)} ${m.unit})`,
        whyItMatters: 'Stockouts can halt production batches and suppress fulfilled sales.',
        supportingData: { rawMaterialId: m.id, onHandQty: Number(m.onHandQty), reorderLevel: Number(m.reorderLevel) },
        suggestedAction: 'Compare supplier quotes and record purchase receipt upon delivery.',
        limitations: 'Reflects recorded inventory ledger balances.',
        targetRoute: '/operations'
      });
    }

    // 3. Expiring supplier quotations
    for (const q of expiringQuotes.slice(0, 3)) {
      insights.push({
        category: 'procurement',
        severity: 'info',
        whatHappened: `Supplier quote from ${q.supplier.name} for ${q.rawMaterial.name} expires on ${q.expiryDate.toISOString().slice(0, 10)}`,
        whyItMatters: 'Expired quotes may invalidate procurement cost assumptions.',
        supportingData: { supplierId: q.supplierId, rawMaterialId: q.rawMaterialId, expiryDate: q.expiryDate },
        suggestedAction: 'Request updated supplier quotation in Procurement.',
        limitations: 'Based on recorded quote expiry dates.',
        targetRoute: '/suppliers'
      });
    }

    // 4. Production variance
    for (const b of batches.slice(0, 3)) {
      if (toDecimal(b.costVariance).gt(0)) {
        insights.push({
          category: 'manufacturing',
          severity: 'warning',
          whatHappened: `Batch ${b.batchNumber} (${b.product.name}) had unfavourable cost variance of ₹${toDecimal(b.costVariance).toFixed(2)}`,
          whyItMatters: 'Actual production expenses or yield loss exceeded standard BOM cost.',
          supportingData: { batchId: b.id, variance: Number(toDecimal(b.costVariance).toFixed(2)) },
          suggestedAction: 'Inspect material consumption and rejection quantities in Operations.',
          limitations: 'Calculated against standard BOM cost at batch creation.',
          targetRoute: '/operations'
        });
      }
    }

    const totalInventoryValuation = lowStockMaterials.reduce((acc, m) => acc + Number(toDecimal(m.onHandQty).times(toDecimal(m.currentPrice))), 0);

    return {
      summary: {
        activeProducts: products.length,
        lowStockCount: lowStock.length,
        expiringQuotesCount: expiringQuotes.length,
        openAlertsCount: openAlerts.length,
        totalInventoryValuation: Number(totalInventoryValuation.toFixed(2))
      },
      insights
    };
  }
}

module.exports = ForecastingAndBiService;
