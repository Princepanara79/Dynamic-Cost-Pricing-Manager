const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const AlertService = require('./AlertService');
const { toDecimal } = require('../utils/decimalUtils');
const { convertQuantity } = require('../utils/unitConversion');
const { ValidationError } = require('../utils/validation');

class InventoryAndProductionService {
  /**
   * Record an atomic inventory movement with moving weighted average valuation,
   * negative-stock protection, chronological guard, and low-stock alert sync.
   */
  static async recordMovementInTx(tx, {
    manufacturerId,
    rawMaterialId,
    movementType,
    direction,
    quantity,
    unit,
    unitCost = null,
    totalIncomingValue = null,
    supplierId = null,
    batchId = null,
    referenceNumber = null,
    idempotencyKey = null,
    notes = null,
    effectiveDate = new Date(),
    recordedByUserId = null
  }) {
    if (idempotencyKey) {
      const existingDup = await tx.inventoryTransaction.findUnique({
        where: { manufacturerId_idempotencyKey: { manufacturerId, idempotencyKey } }
      });
      if (existingDup) {
        return existingDup;
      }
    }

    const material = await tx.rawMaterial.findFirst({
      where: { id: rawMaterialId, manufacturerId, isArchived: false }
    });
    if (!material) throw new ValidationError('Active raw material not found');

    // Chronological integrity guard: reject backdated movements before latest recorded movement
    const latestTx = await tx.inventoryTransaction.findFirst({
      where: { manufacturerId, rawMaterialId },
      orderBy: { effectiveDate: 'desc' },
      select: { effectiveDate: true }
    });
    if (latestTx && effectiveDate < new Date(latestTx.effectiveDate)) {
      throw new ValidationError('Backdated stock movement before the latest recorded movement is not permitted');
    }

    const rawQty = toDecimal(quantity);
    if (rawQty.lte(0)) throw new ValidationError('Quantity must be positive');

    const baseQty = convertQuantity(rawQty, unit || material.unit, material.unit);
    const curOnHand = toDecimal(material.onHandQty);
    const curReserved = toDecimal(material.reservedQty);
    const curAvg = toDecimal(material.weightedAvgCost);
    const curValue = curOnHand.times(curAvg);

    let newOnHand;
    let newAvg;
    let newValue;
    let txUnitCost;
    let txTotalValue;

    if (direction === 'IN') {
      if (totalIncomingValue !== null && totalIncomingValue !== undefined) {
        txTotalValue = toDecimal(totalIncomingValue);
        txUnitCost = txTotalValue.dividedBy(baseQty);
      } else {
        txUnitCost = unitCost !== null && unitCost !== undefined ? toDecimal(unitCost) : curAvg;
        txTotalValue = baseQty.times(txUnitCost);
      }
      if (txUnitCost.lt(0)) throw new ValidationError('Unit cost cannot be negative');

      newOnHand = curOnHand.plus(baseQty);
      newValue = curValue.plus(txTotalValue);
      newAvg = newOnHand.gt(0) ? newValue.dividedBy(newOnHand) : new Decimal(0);
    } else if (direction === 'OUT') {
      const available = curOnHand.minus(curReserved);
      if (baseQty.gt(available)) {
        const err = new Error(`Insufficient available stock for ${material.name}: available ${available.toFixed(4)} ${material.unit}, requested ${baseQty.toFixed(4)} ${material.unit}`);
        err.statusCode = 409;
        throw err;
      }
      txUnitCost = unitCost !== null && unitCost !== undefined ? toDecimal(unitCost) : curAvg;
      txTotalValue = baseQty.times(txUnitCost);
      newOnHand = curOnHand.minus(baseQty);
      newValue = Decimal.max(new Decimal(0), curValue.minus(txTotalValue));
      newAvg = newOnHand.gt(0) ? curAvg : new Decimal(0);
    } else {
      throw new ValidationError('Invalid movement direction (must be IN or OUT)');
    }

    await tx.rawMaterial.update({
      where: { id: material.id },
      data: {
        onHandQty: newOnHand,
        weightedAvgCost: newAvg
      }
    });

    const txRow = await tx.inventoryTransaction.create({
      data: {
        manufacturerId,
        rawMaterialId: material.id,
        movementType,
        direction,
        quantity: baseQty,
        unit: material.unit,
        unitCost: txUnitCost,
        totalValue: txTotalValue,
        balanceAfterQty: newOnHand,
        balanceAfterValue: newValue,
        avgCostAfter: newAvg,
        supplierId,
        batchId,
        referenceNumber,
        idempotencyKey,
        notes,
        effectiveDate,
        recordedByUserId
      }
    });

    await AlertService.evaluateLowStockAlertsInTx(tx, manufacturerId, [material.id]);

    return txRow;
  }

  /**
   * Calculate production batch completion financials (pure + Decimal).
   */
  static calculateBatchCompletion({
    expectedUnitCost,
    actualGoodQty,
    rejectedQty,
    actualMaterialCost,
    actualLabourCost,
    actualMachineryCost,
    actualElectricityCost,
    actualPackagingCost,
    actualOverheadCost
  }) {
    const good = toDecimal(actualGoodQty);
    const rejected = toDecimal(rejectedQty || 0);
    if (good.lt(0) || rejected.lt(0)) {
      throw new ValidationError('Good and rejected quantities cannot be negative');
    }

    const mat = toDecimal(actualMaterialCost || 0);
    const lab = toDecimal(actualLabourCost || 0);
    const mach = toDecimal(actualMachineryCost || 0);
    const elec = toDecimal(actualElectricityCost || 0);
    const pkg = toDecimal(actualPackagingCost || 0);
    const ovh = toDecimal(actualOverheadCost || 0);

    const actualTotalCost = mat.plus(lab).plus(mach).plus(elec).plus(pkg).plus(ovh);
    const actualUnitCost = good.gt(0) ? actualTotalCost.dividedBy(good) : new Decimal(0);
    const totalProduced = good.plus(rejected);
    const yieldPct = totalProduced.gt(0) ? good.dividedBy(totalProduced).times(100) : new Decimal(0);

    const standardForGood = good.times(toDecimal(expectedUnitCost || 0));
    const costVariance = actualTotalCost.minus(standardForGood);

    return {
      actualTotalCost,
      actualUnitCost,
      yieldPct,
      costVariance
    };
  }
}

module.exports = InventoryAndProductionService;
