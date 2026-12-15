const { Decimal } = require('decimal.js');
const { toDecimal } = require('../utils/decimalUtils');
const { convertQuantity } = require('../utils/unitConversion');
const { ValidationError } = require('../utils/validation');

class SupplierService {
  /**
   * Compute effective procurement cost for a requested quantity (expressed in materialUnit)
   * given a supplier quotation (expressed in supplierUnit).
   * Handles unit conversion, MOQ, order increments, discounts, transport, non-recoverable tax, and additional charges.
   */
  static calculateEffectiveProcurementCost({
    requestedQty,
    materialUnit,
    supplierUnit,
    quotedPrice,
    moq = 1,
    orderIncrement = 1,
    transportCost = 0,
    discountPct = 0,
    nonRecoverableTaxPct = 0,
    additionalCharges = 0,
    expiryDate = null,
    isAvailable = true
  }) {
    const reqQty = toDecimal(requestedQty);
    if (reqQty.lte(0)) {
      throw new ValidationError('Requested quantity must be positive');
    }

    const price = toDecimal(quotedPrice);
    if (price.lt(0)) {
      throw new ValidationError('Quoted price cannot be negative');
    }

    const supUnit = supplierUnit || materialUnit;
    // Convert requested quantity from materialUnit into supplierUnit
    const reqInSupplierUnit = convertQuantity(reqQty, materialUnit, supUnit);

    const minOrder = toDecimal(moq || 1);
    const increment = toDecimal(orderIncrement || 1);
    if (minOrder.lte(0) || increment.lte(0)) {
      throw new ValidationError('MOQ and order increment must be positive');
    }

    let actualSupplierQty;
    if (reqInSupplierUnit.lte(minOrder)) {
      actualSupplierQty = minOrder;
    } else {
      const aboveMoq = reqInSupplierUnit.minus(minOrder);
      const steps = aboveMoq.dividedBy(increment).ceil();
      actualSupplierQty = minOrder.plus(steps.times(increment));
    }

    // Convert actual purchased quantity back to materialUnit for normalized comparison
    const actualMaterialQty = convertQuantity(actualSupplierQty, supUnit, materialUnit);
    const excessQty = Decimal.max(new Decimal(0), actualMaterialQty.minus(reqQty));

    const grossMaterialCost = actualSupplierQty.times(price);
    const discountAmt = grossMaterialCost.times(toDecimal(discountPct || 0)).dividedBy(100);
    const netMaterialCost = grossMaterialCost.minus(discountAmt);
    const nonRecoverableTax = netMaterialCost.times(toDecimal(nonRecoverableTaxPct || 0)).dividedBy(100);
    const transport = toDecimal(transportCost || 0);
    const extra = toDecimal(additionalCharges || 0);

    const totalProcurementCost = netMaterialCost.plus(transport).plus(extra).plus(nonRecoverableTax);
    const effectiveUnitCost = totalProcurementCost.dividedBy(actualMaterialQty);

    const isExpired = expiryDate ? new Date(expiryDate) < new Date() : false;

    return {
      requestedQty: Number(reqQty.toFixed(4)),
      materialUnit,
      supplierUnit: supUnit,
      actualPurchaseQtyInSupplierUnit: Number(actualSupplierQty.toFixed(4)),
      actualPurchaseQtyInMaterialUnit: Number(actualMaterialQty.toFixed(4)),
      excessQty: Number(excessQty.toFixed(4)),
      quotedPrice: Number(price.toFixed(4)),
      grossMaterialCost: Number(grossMaterialCost.toFixed(2)),
      discountAmount: Number(discountAmt.toFixed(2)),
      nonRecoverableTax: Number(nonRecoverableTax.toFixed(2)),
      transportCost: Number(transport.toFixed(2)),
      additionalCharges: Number(extra.toFixed(2)),
      totalProcurementCost: Number(totalProcurementCost.toFixed(2)),
      effectiveUnitCost: Number(effectiveUnitCost.toFixed(4)),
      isExpired,
      isAvailable: Boolean(isAvailable)
    };
  }

  /**
   * Compare multiple supplierMaterial rows for a rawMaterial + requestedQty
   * and attach transparent recommendation tags.
   */
  static compareSuppliers(rawMaterial, supplierMaterials, requestedQty) {
    const evaluated = supplierMaterials
      .filter((sm) => !sm.supplier?.isArchived)
      .map((sm) => {
        const calc = this.calculateEffectiveProcurementCost({
          requestedQty,
          materialUnit: rawMaterial.unit,
          supplierUnit: sm.unit,
          quotedPrice: sm.quotedPrice,
          moq: sm.moq,
          orderIncrement: sm.orderIncrement,
          transportCost: sm.transportCost,
          discountPct: sm.discountPct,
          nonRecoverableTaxPct: sm.nonRecoverableTaxPct,
          additionalCharges: sm.additionalCharges,
          expiryDate: sm.expiryDate,
          isAvailable: sm.isAvailable
        });

        return {
          supplierMaterialId: sm.id,
          supplierId: sm.supplierId,
          supplierName: sm.supplier.name,
          supplierCode: sm.supplier.code,
          leadTimeDays: sm.leadTimeDays ?? sm.supplier.leadTimeDays ?? 0,
          paymentTerms: sm.paymentTerms || sm.supplier.paymentTerms || '',
          isPreferred: sm.isPreferred,
          currency: sm.currency,
          moq: Number(toDecimal(sm.moq).toFixed(4)),
          orderIncrement: Number(toDecimal(sm.orderIncrement).toFixed(4)),
          effectiveDate: sm.effectiveDate,
          expiryDate: sm.expiryDate,
          ...calc,
          recommendations: []
        };
      });

    const eligible = evaluated.filter((e) => e.isAvailable && !e.isExpired);
    if (eligible.length > 0) {
      const minUnitCost = Math.min(...eligible.map((e) => e.effectiveUnitCost));
      const minSpend = Math.min(...eligible.map((e) => e.totalProcurementCost));
      const minLead = Math.min(...eligible.map((e) => e.leadTimeDays));
      const minMoq = Math.min(...eligible.map((e) => e.moq));

      for (const item of eligible) {
        if (item.effectiveUnitCost === minUnitCost) item.recommendations.push('lowest_effective_unit_cost');
        if (item.totalProcurementCost === minSpend) item.recommendations.push('lowest_immediate_expenditure');
        if (item.leadTimeDays === minLead) item.recommendations.push('fastest_delivery');
        if (item.moq === minMoq) item.recommendations.push('lowest_moq');
        if (item.isPreferred) item.recommendations.push('preferred_supplier');
        if (item.totalProcurementCost === minSpend && item.excessQty === 0) {
          item.recommendations.push('best_fit_for_quantity');
        }
      }
    }

    evaluated.sort((a, b) => a.effectiveUnitCost - b.effectiveUnitCost);
    return evaluated;
  }
}

module.exports = SupplierService;
