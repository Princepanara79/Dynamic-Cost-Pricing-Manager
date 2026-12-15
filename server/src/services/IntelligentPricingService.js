const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const AlertService = require('./AlertService');
const { toDecimal } = require('../utils/decimalUtils');
const { ValidationError, parseDecimalInput, parsePositiveInt } = require('../utils/validation');

function ceilTwoDecimals(dec) {
  return dec.times(100).ceil().dividedBy(100);
}

class IntelligentPricingService {
  /**
   * Pure explainable pricing recommendation engine for a single product/cost/margin set.
   * Never mutates contractual prices.
   */
  static computeRecommendation({
    manufacturingCost,
    currentSellingPrice,
    minMarginPct,
    targetMarginPct,
    costIncreaseDelta = 0
  }) {
    const cost = toDecimal(manufacturingCost);
    const selling = toDecimal(currentSellingPrice);
    const minMargin = toDecimal(minMarginPct);
    const targetMargin = toDecimal(targetMarginPct);
    const delta = toDecimal(costIncreaseDelta);

    if (minMargin.gte(100) || minMargin.lt(0)) {
      throw new ValidationError('minMarginPct must be between 0 and < 100');
    }
    if (targetMargin.gte(100) || targetMargin.lt(0)) {
      throw new ValidationError('targetMarginPct must be between 0 and < 100');
    }

    const breakEvenPrice = cost;
    const rawMinPrice = cost.dividedBy(new Decimal(1).minus(minMargin.dividedBy(100)));
    // Round UP to 2 decimals so rounded price never falls below minimum margin threshold
    const minimumAcceptablePrice = ceilTwoDecimals(rawMinPrice);

    const rawTargetPrice = cost.dividedBy(new Decimal(1).minus(targetMargin.dividedBy(100)));
    // Round UP to 2 decimals so guaranteed target-margin price never falls below threshold
    const recommendedSellingPrice = ceilTwoDecimals(rawTargetPrice);
    const recommendedSellingPriceRoundedEstimate = rawTargetPrice.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    const currentProfit = selling.minus(cost);
    const currentMarginPct = selling.gt(0)
      ? currentProfit.dividedBy(selling).times(100)
      : new Decimal(0);

    const maxDiscountPct = selling.gt(minimumAcceptablePrice) && selling.gt(0)
      ? selling.minus(minimumAcceptablePrice).dividedBy(selling).times(100)
      : new Decimal(0);

    const isBelowMinimumMargin = selling.gt(0) && currentMarginPct.lt(minMargin);
    const isBelowTargetMargin = selling.gt(0) && currentMarginPct.lt(targetMargin);

    const newCostAfterDelta = cost.plus(delta);
    const passThroughScenarios = [
      {
        strategy: 'absorb_all',
        label: 'Absorb Full Cost Increase',
        assumedCost: Number(newCostAfterDelta.toFixed(2)),
        proposedSellingPrice: Number(selling.toFixed(2)),
        resultingProfit: Number(selling.minus(newCostAfterDelta).toFixed(2)),
        resultingMarginPct: selling.gt(0) ? Number(selling.minus(newCostAfterDelta).dividedBy(selling).times(100).toFixed(2)) : 0
      },
      {
        strategy: 'pass_through_50',
        label: 'Pass Through 50% of Cost Increase',
        assumedCost: Number(newCostAfterDelta.toFixed(2)),
        proposedSellingPrice: Number(selling.plus(delta.times('0.5')).toFixed(2)),
        resultingProfit: Number(selling.plus(delta.times('0.5')).minus(newCostAfterDelta).toFixed(2)),
        resultingMarginPct: selling.plus(delta.times('0.5')).gt(0)
          ? Number(selling.plus(delta.times('0.5')).minus(newCostAfterDelta).dividedBy(selling.plus(delta.times('0.5'))).times(100).toFixed(2))
          : 0
      },
      {
        strategy: 'pass_through_100',
        label: 'Pass Through 100% (Preserve Absolute Profit)',
        assumedCost: Number(newCostAfterDelta.toFixed(2)),
        proposedSellingPrice: Number(selling.plus(delta).toFixed(2)),
        resultingProfit: Number(selling.plus(delta).minus(newCostAfterDelta).toFixed(2)),
        resultingMarginPct: selling.plus(delta).gt(0)
          ? Number(selling.plus(delta).minus(newCostAfterDelta).dividedBy(selling.plus(delta)).times(100).toFixed(2))
          : 0
      },
      {
        strategy: 'preserve_percentage_margin',
        label: 'Preserve Current % Margin',
        assumedCost: Number(newCostAfterDelta.toFixed(2)),
        proposedSellingPrice: currentMarginPct.lt(100) && currentMarginPct.gte(0)
          ? Number(ceilTwoDecimals(newCostAfterDelta.dividedBy(new Decimal(1).minus(currentMarginPct.dividedBy(100)))).toFixed(2))
          : Number(selling.plus(delta).toFixed(2)),
        resultingProfit: 0,
        resultingMarginPct: Number(currentMarginPct.toFixed(2))
      }
    ];
    passThroughScenarios[3].resultingProfit = Number((passThroughScenarios[3].proposedSellingPrice - Number(newCostAfterDelta.toFixed(2))).toFixed(2));

    let reason = `Current price ₹${selling.toFixed(2)} yields ${currentMarginPct.toFixed(2)}% margin.`;
    if (currentProfit.lt(0)) {
      reason = `Loss-making: current price ₹${selling.toFixed(2)} is below cost ₹${cost.toFixed(2)}. Minimum price for ${minMargin.toFixed(1)}% margin is ₹${minimumAcceptablePrice.toFixed(2)}.`;
    } else if (isBelowMinimumMargin) {
      reason = `Below minimum margin (${currentMarginPct.toFixed(2)}% < ${minMargin.toFixed(2)}%). Raise to at least ₹${minimumAcceptablePrice.toFixed(2)}, or ₹${recommendedSellingPrice.toFixed(2)} for ${targetMargin.toFixed(1)}% target.`;
    } else if (isBelowTargetMargin) {
      reason = `Above minimum (${minMargin.toFixed(1)}%) but below target (${targetMargin.toFixed(1)}%). Target price: ₹${recommendedSellingPrice.toFixed(2)}.`;
    }

    return {
      manufacturingCost: Number(cost.toFixed(2)),
      currentSellingPrice: Number(selling.toFixed(2)),
      breakEvenPrice: Number(breakEvenPrice.toFixed(2)),
      minimumAcceptablePrice: Number(minimumAcceptablePrice.toFixed(2)),
      minimumAcceptablePriceRaw: Number(rawMinPrice.toFixed(4)),
      recommendedSellingPrice: Number(recommendedSellingPrice.toFixed(2)),
      recommendedSellingPriceRoundedEstimate: Number(recommendedSellingPriceRoundedEstimate.toFixed(2)),
      recommendedSellingPriceRaw: Number(rawTargetPrice.toFixed(4)),
      currentProfit: Number(currentProfit.toFixed(2)),
      currentMarginPct: Number(currentMarginPct.toFixed(2)),
      minMarginPct: Number(minMargin.toFixed(2)),
      targetMarginPct: Number(targetMargin.toFixed(2)),
      maxPermissibleDiscountPct: Number(maxDiscountPct.toFixed(2)),
      isBelowMinimumMargin,
      isBelowTargetMargin,
      requiresPriceReview: isBelowMinimumMargin || currentProfit.lt(0),
      reason,
      passThroughScenarios,
      methodology: 'Deterministic Margin & Cost-Plus Formula (non-ML; excludes collected GST)',
      dataLimitations: 'Based on current authoritative manufacturing cost and configured margin rules; does not model external competitor prices or market elasticity.'
    };
  }

  /**
   * Generate tenant-scoped intelligent pricing recommendations for a product (and optional client).
   */
  static async getProductRecommendations(manufacturerId, productId, options = {}) {
    const pid = parsePositiveInt(productId, 'productId');
    const clientId = options.clientId ? parsePositiveInt(options.clientId, 'clientId') : null;
    const costIncreaseDelta = parseDecimalInput(options.costIncreaseDelta ?? 0, 'costIncreaseDelta', { defaultValue: 0, min: 0 });

    const [mfg, product, rules, approvalPolicy, pricingTiers] = await Promise.all([
      prisma.manufacturer.findUnique({ where: { id: manufacturerId }, select: { defaultMinMarginPct: true } }),
      prisma.product.findFirst({
        where: { id: pid, manufacturerId },
        include: {
          clientPrices: {
            where: { isActive: true, ...(clientId ? { clientId } : {}) },
            include: { client: { select: { id: true, name: true, code: true } } }
          }
        }
      }),
      prisma.profitMarginRule.findMany({ where: { manufacturerId, isActive: true } }),
      prisma.approvalPolicy.findUnique({
        where: { manufacturerId_operationType: { manufacturerId, operationType: 'client_price' } }
      }),
      prisma.pricingTier.findMany({
        where: { manufacturerId, productId: pid, isActive: true },
        orderBy: { minQuantity: 'asc' }
      })
    ]);

    if (!product) return null;

    const minMarginPct = options.minMarginPct !== undefined
      ? parseDecimalInput(options.minMarginPct, 'minMarginPct', { min: 0 })
      : (product.minMarginPct !== null
        ? toDecimal(product.minMarginPct)
        : AlertService.resolveMinMarginPct({
            rules,
            defaultMinMarginPct: mfg?.defaultMinMarginPct,
            productId: pid,
            category: product.category,
            clientId
          }));

    const targetMarginPct = options.targetMarginPct !== undefined
      ? parseDecimalInput(options.targetMarginPct, 'targetMarginPct', { min: 0 })
      : (product.profitType === 'margin' && toDecimal(product.profitPercentage).gt(0)
        ? toDecimal(product.profitPercentage)
        : minMarginPct.plus(10).lte(95) ? minMarginPct.plus(10) : minMarginPct);

    const basePrice = product.givenSellingPrice && toDecimal(product.givenSellingPrice).gt(0)
      ? product.givenSellingPrice
      : product.recommendedSellingPrice;

    const productRec = this.computeRecommendation({
      manufacturingCost: product.manufacturingCost,
      currentSellingPrice: basePrice,
      minMarginPct,
      targetMarginPct,
      costIncreaseDelta
    });

    const clientRecommendations = product.clientPrices.map((cp) => {
      const cMin = AlertService.resolveMinMarginPct({
        rules,
        defaultMinMarginPct: mfg?.defaultMinMarginPct,
        productId: pid,
        category: product.category,
        clientId: cp.clientId
      });
      const rec = this.computeRecommendation({
        manufacturingCost: product.manufacturingCost,
        currentSellingPrice: cp.sellingPrice,
        minMarginPct: options.minMarginPct !== undefined ? minMarginPct : cMin,
        targetMarginPct,
        costIncreaseDelta
      });
      return {
        clientProductPriceId: cp.id,
        clientId: cp.clientId,
        clientName: cp.client.name,
        clientCode: cp.client.code,
        contractualPricePreserved: true,
        ...rec
      };
    });

    const tierProfitability = pricingTiers.map((t) => {
      const unitP = toDecimal(t.unitPrice);
      const cost = toDecimal(product.manufacturingCost);
      const profit = unitP.minus(cost);
      const margin = unitP.gt(0) ? profit.dividedBy(unitP).times(100) : new Decimal(0);
      return {
        tierId: t.id,
        minQuantity: toDecimal(t.minQuantity).toNumber(),
        maxQuantity: t.maxQuantity ? toDecimal(t.maxQuantity).toNumber() : null,
        unitPrice: Number(unitP.toFixed(2)),
        profitPerUnit: Number(profit.toFixed(2)),
        marginPct: Number(margin.toFixed(2)),
        belowMinMargin: margin.lt(minMarginPct)
      };
    });

    return {
      product: {
        id: product.id,
        name: product.name,
        sku: product.sku,
        manufacturingCost: Number(toDecimal(product.manufacturingCost).toFixed(2))
      },
      requiresApproval: Boolean(approvalPolicy?.requiresApproval),
      productRecommendation: productRec,
      clientRecommendations,
      tierProfitability
    };
  }
}

module.exports = IntelligentPricingService;
