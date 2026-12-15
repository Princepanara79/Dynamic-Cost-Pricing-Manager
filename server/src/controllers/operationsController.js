const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const InventoryAndProductionService = require('../services/InventoryAndProductionService');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput, ValidationError } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');
const { convertQuantity } = require('../utils/unitConversion');
const { toDecimal } = require('../utils/decimalUtils');

// ==================== INVENTORY ====================

const getInventoryStock = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { search, lowStockOnly } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId, isArchived: false };
    if (search && String(search).trim()) {
      where.OR = [
        { name: { contains: String(search).trim(), mode: 'insensitive' } },
        { category: { contains: String(search).trim(), mode: 'insensitive' } }
      ];
    }

    const [rows, totalRecords] = await Promise.all([
      prisma.rawMaterial.findMany({
        where,
        select: {
          id: true, name: true, code: true, category: true, unit: true,
          currentPrice: true, onHandQty: true, reservedQty: true, weightedAvgCost: true,
          minStockLevel: true, reorderLevel: true, updatedAt: true
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        ...(isPaginated && lowStockOnly !== 'true' ? { skip, take } : {})
      }),
      isPaginated && lowStockOnly !== 'true' ? prisma.rawMaterial.count({ where }) : Promise.resolve(0)
    ]);

    let formatted = rows.map((m) => {
      const onHand = toDecimal(m.onHandQty);
      const reserved = toDecimal(m.reservedQty);
      const available = onHand.minus(reserved);
      const avg = toDecimal(m.weightedAvgCost);
      const valuation = onHand.times(avg);
      const threshold = Decimal.max(toDecimal(m.minStockLevel), toDecimal(m.reorderLevel));
      const isLowStock = threshold.gt(0) && available.lte(threshold);
      return {
        ...m,
        onHandQty: Number(onHand.toFixed(4)),
        reservedQty: Number(reserved.toFixed(4)),
        availableQty: Number(available.toFixed(4)),
        weightedAvgCost: Number(avg.toFixed(4)),
        stockValuation: Number(valuation.toFixed(2)),
        minStockLevel: Number(toDecimal(m.minStockLevel).toFixed(4)),
        reorderLevel: Number(toDecimal(m.reorderLevel).toFixed(4)),
        isLowStock
      };
    });

    if (lowStockOnly === 'true') {
      formatted = formatted.filter((m) => m.isLowStock);
      if (isPaginated) {
        return res.json(buildPaginatedResponse(formatted.slice(skip, skip + take), formatted.length, page, limit));
      }
      return res.json(formatted);
    }

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }
    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

const getInventoryMovements = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { rawMaterialId, movementType } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (rawMaterialId) where.rawMaterialId = parsePositiveInt(rawMaterialId, 'rawMaterialId');
    if (movementType && movementType !== 'all') where.movementType = movementType;

    const [rows, totalRecords] = await Promise.all([
      prisma.inventoryTransaction.findMany({
        where,
        include: {
          rawMaterial: { select: { id: true, name: true, unit: true } },
          supplier: { select: { id: true, name: true, code: true } }
        },
        orderBy: [{ effectiveDate: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.inventoryTransaction.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const recordPurchaseReceipt = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const rawMaterialId = parsePositiveInt(req.body.rawMaterialId, 'rawMaterialId');
    const supplierId = req.body.supplierId ? parsePositiveInt(req.body.supplierId, 'supplierId') : null;
    const quantity = parseDecimalInput(req.body.quantity, 'quantity', { required: true, min: 0.0001 });
    const actualUnitPrice = parseDecimalInput(req.body.actualUnitPrice, 'actualUnitPrice', { required: true, min: 0 });
    const transportCost = parseDecimalInput(req.body.transportCost ?? 0, 'transportCost', { min: 0 });
    const discountAmount = parseDecimalInput(req.body.discountAmount ?? 0, 'discountAmount', { min: 0 });
    const nonRecoverableTax = parseDecimalInput(req.body.nonRecoverableTax ?? 0, 'nonRecoverableTax', { min: 0 });

    if (supplierId) {
      const sup = await prisma.supplier.findFirst({ where: { id: supplierId, manufacturerId, isArchived: false } });
      if (!sup) return res.status(404).json({ error: 'Active supplier not found' });
    }

    const totalIncomingValue = quantity.times(actualUnitPrice)
      .minus(discountAmount)
      .plus(transportCost)
      .plus(nonRecoverableTax);

    if (totalIncomingValue.lt(0)) {
      throw new ValidationError('Total incoming receipt value cannot be negative');
    }

    const txRow = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);
      const created = await InventoryAndProductionService.recordMovementInTx(tx, {
        manufacturerId,
        rawMaterialId,
        movementType: 'purchase_receipt',
        direction: 'IN',
        quantity,
        unit: req.body.unit,
        totalIncomingValue,
        supplierId,
        referenceNumber: req.body.referenceNumber || null,
        idempotencyKey: req.body.idempotencyKey || null,
        notes: req.body.notes || 'Supplier purchase receipt',
        effectiveDate: req.body.effectiveDate ? new Date(req.body.effectiveDate) : new Date(),
        recordedByUserId: userId
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'PURCHASE_RECEIPT',
          entity: 'InventoryTransaction',
          entityId: created.id,
          details: `Received ${created.quantity} ${created.unit} (total value ₹${Number(created.totalValue).toFixed(2)})`
        }
      });

      return created;
    });

    res.status(201).json(txRow);
  } catch (error) {
    next(error);
  }
};

const recordStockAdjustment = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const rawMaterialId = parsePositiveInt(req.body.rawMaterialId, 'rawMaterialId');
    const movementType = req.body.movementType || 'stock_adjustment';
    const direction = req.body.direction;
    if (!['IN', 'OUT'].includes(direction)) {
      throw new ValidationError('direction must be IN or OUT');
    }
    const quantity = parseDecimalInput(req.body.quantity, 'quantity', { required: true, min: 0.0001 });
    const unitCost = req.body.unitCost !== undefined && req.body.unitCost !== null && req.body.unitCost !== ''
      ? parseDecimalInput(req.body.unitCost, 'unitCost', { min: 0 })
      : null;

    const txRow = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);
      const created = await InventoryAndProductionService.recordMovementInTx(tx, {
        manufacturerId,
        rawMaterialId,
        movementType,
        direction,
        quantity,
        unit: req.body.unit,
        unitCost,
        referenceNumber: req.body.referenceNumber || null,
        idempotencyKey: req.body.idempotencyKey || null,
        notes: req.body.notes || 'Manual stock adjustment',
        recordedByUserId: userId
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'STOCK_ADJUSTMENT',
          entity: 'InventoryTransaction',
          entityId: created.id,
          details: `${movementType} (${direction}) ${created.quantity} ${created.unit}`
        }
      });

      return created;
    });

    res.status(201).json(txRow);
  } catch (error) {
    next(error);
  }
};

// ==================== PRODUCTION BATCHES ====================

const getProductionBatches = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { status, productId } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (status && status !== 'all') where.status = status;
    if (productId) where.productId = parsePositiveInt(productId, 'productId');

    const [rows, totalRecords] = await Promise.all([
      prisma.productionBatch.findMany({
        where,
        include: {
          product: { select: { id: true, name: true, sku: true } },
          consumptions: {
            include: { rawMaterial: { select: { id: true, name: true, unit: true } } }
          }
        },
        orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.productionBatch.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const createProductionBatch = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const productId = parsePositiveInt(req.body.productId, 'productId');
    const plannedQty = parseDecimalInput(req.body.plannedQty, 'plannedQty', { required: true, min: 0.0001 });

    const product = await prisma.product.findFirst({
      where: { id: productId, manufacturerId, isArchived: false },
      include: {
        components: {
          include: {
            component: {
              include: { materials: { include: { rawMaterial: true } } }
            }
          }
        }
      }
    });
    if (!product) return res.status(404).json({ error: 'Active product not found' });

    const expectedUnitCost = toDecimal(product.manufacturingCost);
    const expectedTotalCost = plannedQty.times(expectedUnitCost);

    // Aggregate planned raw material quantities from BOM
    const plannedMatMap = new Map();
    for (const pc of product.components) {
      for (const cm of pc.component.materials) {
        const qtyInBase = convertQuantity(cm.quantity, cm.unit, cm.rawMaterial.unit);
        const totalForBatch = qtyInBase.times(toDecimal(pc.quantity)).times(plannedQty);
        const existing = plannedMatMap.get(cm.rawMaterialId) || { qty: new Decimal(0), unit: cm.rawMaterial.unit };
        existing.qty = existing.qty.plus(totalForBatch);
        plannedMatMap.set(cm.rawMaterialId, existing);
      }
    }

    const batchNumber = req.body.batchNumber
      ? String(req.body.batchNumber).trim()
      : `PB-${Date.now()}`;

    const batch = await prisma.productionBatch.create({
      data: {
        manufacturerId,
        batchNumber,
        productId: product.id,
        status: 'planned',
        plannedQty,
        expectedUnitCost,
        expectedTotalCost,
        startDate: req.body.startDate ? new Date(req.body.startDate) : new Date(),
        notes: req.body.notes || null,
        createdByUserId: userId,
        consumptions: {
          create: [...plannedMatMap.entries()].map(([rmId, info]) => ({
            manufacturerId,
            rawMaterialId: rmId,
            plannedQty: info.qty,
            unit: info.unit
          }))
        }
      },
      include: {
        product: { select: { id: true, name: true, sku: true } },
        consumptions: { include: { rawMaterial: { select: { id: true, name: true, unit: true } } } }
      }
    });

    res.status(201).json(batch);
  } catch (error) {
    next(error);
  }
};

const issueMaterialToBatch = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const batchId = parsePositiveInt(req.params.id, 'batchId');
    const rawMaterialId = parsePositiveInt(req.body.rawMaterialId, 'rawMaterialId');
    const quantity = parseDecimalInput(req.body.quantity, 'quantity', { required: true, min: 0.0001 });

    const result = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const batch = await tx.productionBatch.findFirst({ where: { id: batchId, manufacturerId } });
      if (!batch) throw new ValidationError('Production batch not found');
      if (['completed', 'cancelled'].includes(batch.status)) {
        const err = new Error(`Cannot issue material to ${batch.status} batch`);
        err.statusCode = 409;
        throw err;
      }

      const invTx = await InventoryAndProductionService.recordMovementInTx(tx, {
        manufacturerId,
        rawMaterialId,
        movementType: 'production_issue',
        direction: 'OUT',
        quantity,
        unit: req.body.unit,
        batchId,
        referenceNumber: batch.batchNumber,
        idempotencyKey: req.body.idempotencyKey || null,
        notes: `Issued to batch ${batch.batchNumber}`,
        recordedByUserId: userId
      });

      const existingCons = await tx.batchMaterialConsumption.findUnique({
        where: { batchId_rawMaterialId: { batchId, rawMaterialId } }
      });

      const issuedQty = toDecimal(existingCons?.issuedQty || 0).plus(invTx.quantity);
      const returnedQty = toDecimal(existingCons?.returnedQty || 0);
      const netQty = issuedQty.minus(returnedQty);
      const prevTotalCost = toDecimal(existingCons?.totalCost || 0);
      const newTotalCost = prevTotalCost.plus(invTx.totalValue);
      const avgIssueCost = netQty.gt(0) ? newTotalCost.dividedBy(netQty) : toDecimal(invTx.unitCost);

      await tx.batchMaterialConsumption.upsert({
        where: { batchId_rawMaterialId: { batchId, rawMaterialId } },
        create: {
          manufacturerId,
          batchId,
          rawMaterialId,
          plannedQty: 0,
          issuedQty,
          returnedQty: 0,
          netQty,
          unit: invTx.unit,
          issueUnitCost: avgIssueCost,
          totalCost: newTotalCost
        },
        update: {
          issuedQty,
          netQty,
          issueUnitCost: avgIssueCost,
          totalCost: newTotalCost
        }
      });

      const allCons = await tx.batchMaterialConsumption.findMany({ where: { batchId } });
      const actualMatCost = allCons.reduce((acc, c) => acc.plus(toDecimal(c.totalCost)), new Decimal(0));

      const updatedBatch = await tx.productionBatch.update({
        where: { id: batchId },
        data: {
          status: 'in_progress',
          actualMaterialCost: actualMatCost
        },
        include: {
          product: { select: { id: true, name: true, sku: true } },
          consumptions: { include: { rawMaterial: { select: { id: true, name: true, unit: true } } } }
        }
      });

      return { batch: updatedBatch, transaction: invTx };
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
};

const returnMaterialFromBatch = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const batchId = parsePositiveInt(req.params.id, 'batchId');
    const rawMaterialId = parsePositiveInt(req.body.rawMaterialId, 'rawMaterialId');
    const quantity = parseDecimalInput(req.body.quantity, 'quantity', { required: true, min: 0.0001 });

    const result = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const batch = await tx.productionBatch.findFirst({ where: { id: batchId, manufacturerId } });
      if (!batch) throw new ValidationError('Production batch not found');
      if (['completed', 'cancelled'].includes(batch.status)) {
        const err = new Error(`Cannot return material from ${batch.status} batch`);
        err.statusCode = 409;
        throw err;
      }

      const cons = await tx.batchMaterialConsumption.findUnique({
        where: { batchId_rawMaterialId: { batchId, rawMaterialId } }
      });
      if (!cons) throw new ValidationError('No material issue found for this batch');

      const qtyInUnit = convertQuantity(quantity, req.body.unit || cons.unit, cons.unit);
      if (qtyInUnit.gt(toDecimal(cons.netQty))) {
        throw new ValidationError(`Cannot return ${qtyInUnit.toFixed(4)} ${cons.unit}; only ${toDecimal(cons.netQty).toFixed(4)} ${cons.unit} net issued`);
      }

      const invTx = await InventoryAndProductionService.recordMovementInTx(tx, {
        manufacturerId,
        rawMaterialId,
        movementType: 'production_return',
        direction: 'IN',
        quantity: qtyInUnit,
        unit: cons.unit,
        unitCost: cons.issueUnitCost,
        batchId,
        referenceNumber: batch.batchNumber,
        notes: `Returned from batch ${batch.batchNumber}`,
        recordedByUserId: userId
      });

      const returnedQty = toDecimal(cons.returnedQty).plus(invTx.quantity);
      const netQty = toDecimal(cons.issuedQty).minus(returnedQty);
      const totalCost = Decimal.max(new Decimal(0), toDecimal(cons.totalCost).minus(invTx.totalValue));

      await tx.batchMaterialConsumption.update({
        where: { id: cons.id },
        data: { returnedQty, netQty, totalCost }
      });

      const allCons = await tx.batchMaterialConsumption.findMany({ where: { batchId } });
      const actualMatCost = allCons.reduce((acc, c) => acc.plus(toDecimal(c.totalCost)), new Decimal(0));

      const updatedBatch = await tx.productionBatch.update({
        where: { id: batchId },
        data: { actualMaterialCost: actualMatCost },
        include: {
          product: { select: { id: true, name: true, sku: true } },
          consumptions: { include: { rawMaterial: { select: { id: true, name: true, unit: true } } } }
        }
      });

      return { batch: updatedBatch, transaction: invTx };
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
};

const completeProductionBatch = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const batchId = parsePositiveInt(req.params.id, 'batchId');
    const actualGoodQty = parseDecimalInput(req.body.actualGoodQty, 'actualGoodQty', { required: true, min: 0 });
    const rejectedQty = parseDecimalInput(req.body.rejectedQty ?? 0, 'rejectedQty', { min: 0 });
    const actualLabourCost = parseDecimalInput(req.body.actualLabourCost ?? 0, 'actualLabourCost', { min: 0 });
    const actualMachineryCost = parseDecimalInput(req.body.actualMachineryCost ?? 0, 'actualMachineryCost', { min: 0 });
    const actualElectricityCost = parseDecimalInput(req.body.actualElectricityCost ?? 0, 'actualElectricityCost', { min: 0 });
    const actualPackagingCost = parseDecimalInput(req.body.actualPackagingCost ?? 0, 'actualPackagingCost', { min: 0 });
    const actualOverheadCost = parseDecimalInput(req.body.actualOverheadCost ?? 0, 'actualOverheadCost', { min: 0 });

    const completed = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const batch = await tx.productionBatch.findFirst({ where: { id: batchId, manufacturerId } });
      if (!batch) throw new ValidationError('Production batch not found');
      if (batch.status === 'completed') {
        const err = new Error('Production batch is already completed');
        err.statusCode = 409;
        throw err;
      }
      if (batch.status === 'cancelled') {
        const err = new Error('Cancelled production batch cannot be completed');
        err.statusCode = 409;
        throw err;
      }

      const actualMaterialCost = req.body.actualMaterialCost !== undefined
        ? parseDecimalInput(req.body.actualMaterialCost, 'actualMaterialCost', { min: 0 })
        : toDecimal(batch.actualMaterialCost);

      const calc = InventoryAndProductionService.calculateBatchCompletion({
        expectedUnitCost: batch.expectedUnitCost,
        actualGoodQty,
        rejectedQty,
        actualMaterialCost,
        actualLabourCost,
        actualMachineryCost,
        actualElectricityCost,
        actualPackagingCost,
        actualOverheadCost
      });

      const updated = await tx.productionBatch.update({
        where: { id: batchId },
        data: {
          status: 'completed',
          actualGoodQty,
          rejectedQty,
          actualMaterialCost,
          actualLabourCost,
          actualMachineryCost,
          actualElectricityCost,
          actualPackagingCost,
          actualOverheadCost,
          actualTotalCost: calc.actualTotalCost,
          actualUnitCost: calc.actualUnitCost,
          costVariance: calc.costVariance,
          yieldPct: calc.yieldPct,
          completionDate: req.body.completionDate ? new Date(req.body.completionDate) : new Date(),
          completedByUserId: userId
        },
        include: {
          product: { select: { id: true, name: true, sku: true } },
          consumptions: { include: { rawMaterial: { select: { id: true, name: true, unit: true } } } }
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'COMPLETE_BATCH',
          entity: 'ProductionBatch',
          entityId: batchId,
          details: `Completed batch ${batch.batchNumber}: ${actualGoodQty} good units @ ₹${Number(calc.actualUnitCost).toFixed(2)}/unit (variance ₹${Number(calc.costVariance).toFixed(2)})`
        }
      });

      return updated;
    });

    res.json(completed);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getInventoryStock,
  getInventoryMovements,
  recordPurchaseReceipt,
  recordStockAdjustment,
  getProductionBatches,
  createProductionBatch,
  issueMaterialToBatch,
  returnMaterialFromBatch,
  completeProductionBatch
};
