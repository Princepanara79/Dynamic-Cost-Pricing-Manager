const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const AlertService = require('./AlertService');
const { toDecimal } = require('../utils/decimalUtils');
const { convertQuantity } = require('../utils/unitConversion');
const { ValidationError, parseDecimalInput, parsePositiveInt } = require('../utils/validation');

class BulkPricingAndControlService {
  /**
   * Read-only impact preview for multiple raw material price updates simultaneously.
   * Uses combined final material prices without mutating the database.
   */
  static async previewBulkPriceUpdates(manufacturerId, updates) {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new ValidationError('At least one material price update is required');
    }

    const materialIds = [...new Set(updates.map((u) => parsePositiveInt(u.rawMaterialId, 'rawMaterialId')))];
    const proposedMap = new Map();
    for (const u of updates) {
      const id = parsePositiveInt(u.rawMaterialId, 'rawMaterialId');
      const newPrice = parseDecimalInput(u.newPrice, 'newPrice', { required: true, min: 0 });
      proposedMap.set(id, newPrice);
    }

    const materials = await prisma.rawMaterial.findMany({
      where: { id: { in: materialIds }, manufacturerId, isArchived: false }
    });
    if (materials.length !== materialIds.length) {
      throw new ValidationError('One or more raw materials not found or access denied');
    }

    const materialMap = new Map(materials.map((m) => [m.id, m]));

    // Find all affected components
    const compMats = await prisma.componentMaterial.findMany({
      where: {
        rawMaterialId: { in: materialIds },
        component: { manufacturerId, isArchived: false }
      },
      select: { componentId: true }
    });
    const affectedCompIds = [...new Set(compMats.map((cm) => cm.componentId))];

    const newCompCostMap = new Map();
    if (affectedCompIds.length > 0) {
      const allCompRows = await prisma.component.findMany({
        where: { id: { in: affectedCompIds }, manufacturerId },
        include: {
          materials: { include: { rawMaterial: true } }
        }
      });

      for (const comp of allCompRows) {
        let totalMatCost = new Decimal(0);
        for (const cm of comp.materials) {
          const price = proposedMap.has(cm.rawMaterialId)
            ? proposedMap.get(cm.rawMaterialId)
            : toDecimal(cm.rawMaterial.currentPrice);
          const convertedQty = convertQuantity(cm.quantity, cm.unit, cm.rawMaterial.unit);
          totalMatCost = totalMatCost.plus(convertedQty.times(price));
        }
        newCompCostMap.set(comp.id, totalMatCost.plus(toDecimal(comp.additionalCost)));
      }
    }

    // Find all affected products
    const prodComps = affectedCompIds.length > 0
      ? await prisma.productComponent.findMany({
          where: {
            componentId: { in: affectedCompIds },
            product: { manufacturerId, isArchived: false }
          },
          select: { productId: true }
        })
      : [];
    const affectedProdIds = [...new Set(prodComps.map((pc) => pc.productId))];

    const [mfg, rules, products] = await Promise.all([
      prisma.manufacturer.findUnique({ where: { id: manufacturerId }, select: { defaultMinMarginPct: true } }),
      prisma.profitMarginRule.findMany({ where: { manufacturerId, isActive: true } }),
      affectedProdIds.length > 0
        ? prisma.product.findMany({
            where: { id: { in: affectedProdIds }, manufacturerId },
            include: {
              components: { include: { component: true } },
              packagingConfig: true
            }
          })
        : Promise.resolve([])
    ]);

    let lossMakingCount = 0;
    let belowTargetMarginCount = 0;
    let profitableCount = 0;

    const productImpacts = products.map((p) => {
      let newMaterialCost = new Decimal(0);
      for (const pc of p.components) {
        const compCost = newCompCostMap.has(pc.componentId)
          ? newCompCostMap.get(pc.componentId)
          : toDecimal(pc.component.currentCost);
        newMaterialCost = newMaterialCost.plus(toDecimal(pc.quantity).times(compCost));
      }

      const oldMfgCost = toDecimal(p.manufacturingCost);
      const mfgCalc = CostCalculationService.calculateManufacturingCost({
        materialCost: newMaterialCost,
        labourCost: p.labourCost,
        machineCost: p.machineCost,
        manufacturingOverhead: p.manufacturingOverhead,
        otherCost: p.otherCost,
        packagingCost: p.packagingCost,
        transportationCost: p.transportationCost,
        wastagePct: p.wastagePct
      });
      const priceCalc = CostCalculationService.calculatePricing({
        manufacturingCost: mfgCalc.totalManufacturingCost,
        profitType: p.profitType,
        profitPercentage: p.profitPercentage,
        givenSellingPrice: p.givenSellingPrice
      });

      const newMfgCost = mfgCalc.totalManufacturingCost;
      const calc = { recommendedSellingPrice: priceCalc.recommendedSellingPrice };
      const currentSelling = p.givenSellingPrice && toDecimal(p.givenSellingPrice).gt(0)
        ? toDecimal(p.givenSellingPrice)
        : toDecimal(p.recommendedSellingPrice);

      const oldMargin = currentSelling.gt(0)
        ? currentSelling.minus(oldMfgCost).dividedBy(currentSelling).times(100)
        : new Decimal(0);
      const newMargin = currentSelling.gt(0)
        ? currentSelling.minus(newMfgCost).dividedBy(currentSelling).times(100)
        : new Decimal(0);

      const minMargin = p.minMarginPct !== null
        ? toDecimal(p.minMarginPct)
        : AlertService.resolveMinMarginPct({
            rules,
            defaultMinMarginPct: mfg?.defaultMinMarginPct,
            productId: p.id,
            category: p.category
          });

      if (currentSelling.minus(newMfgCost).lt(0)) lossMakingCount++;
      else if (newMargin.lt(minMargin)) belowTargetMarginCount++;
      else profitableCount++;

      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        previousCost: Number(oldMfgCost.toFixed(2)),
        newCost: Number(newMfgCost.toFixed(2)),
        costDifference: Number(newMfgCost.minus(oldMfgCost).toFixed(2)),
        currentSellingPrice: Number(currentSelling.toFixed(2)),
        previousMarginPct: Number(oldMargin.toFixed(2)),
        newMarginPct: Number(newMargin.toFixed(2)),
        recommendedSellingPrice: Number(toDecimal(calc.recommendedSellingPrice).toFixed(2)),
        targetMinMarginPct: Number(minMargin.toFixed(2))
      };
    });

    const materialImpacts = materials.map((m) => {
      const oldP = toDecimal(m.currentPrice);
      const newP = proposedMap.get(m.id);
      const pct = oldP.gt(0) ? newP.minus(oldP).dividedBy(oldP).times(100) : new Decimal(0);
      return {
        rawMaterialId: m.id,
        name: m.name,
        unit: m.unit,
        currentPrice: Number(oldP.toFixed(4)),
        proposedPrice: Number(newP.toFixed(4)),
        changePct: Number(pct.toFixed(2))
      };
    });

    return {
      baselineSnapshot: Object.fromEntries(materials.map((m) => [m.id, Number(toDecimal(m.currentPrice).toFixed(4))])),
      materialImpacts,
      affectedComponentsCount: affectedCompIds.length,
      productImpacts,
      summary: {
        totalAffectedProducts: productImpacts.length,
        lossMakingCount,
        belowTargetMarginCount,
        profitableCount
      }
    };
  }

  /**
   * Atomically apply multiple raw material price updates in one transaction,
   * recalculating shared components & products once using final combined prices,
   * creating CostVersion snapshots and evaluating margin alerts.
   */
  static async applyBulkMaterialPriceUpdates(manufacturerId, userId, updates, reason = 'Bulk material price update', approvalRequestId = null) {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new ValidationError('At least one material price update is required');
    }

    const proposedMap = new Map();
    for (const u of updates) {
      const id = parsePositiveInt(u.rawMaterialId, 'rawMaterialId');
      const newPrice = parseDecimalInput(u.newPrice, 'newPrice', { required: true, min: 0 });
      proposedMap.set(id, newPrice);
    }
    const materialIds = [...proposedMap.keys()];

    return prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const materials = await tx.rawMaterial.findMany({
        where: { id: { in: materialIds }, manufacturerId, isArchived: false }
      });
      if (materials.length !== materialIds.length) {
        throw new ValidationError('One or more raw materials not found or access denied');
      }

      const now = new Date();
      const rmHistoryRows = [];
      const rmVersionLookup = await tx.costVersion.groupBy({
        by: ['entityId'],
        where: { manufacturerId, entityType: 'raw_material', entityId: { in: materialIds } },
        _max: { versionNumber: true }
      });
      const rmMaxVerMap = new Map(rmVersionLookup.map((v) => [v.entityId, v._max.versionNumber || 0]));
      const rmVersionRows = [];

      for (const rm of materials) {
        const prevPrice = toDecimal(rm.currentPrice);
        const nextPrice = proposedMap.get(rm.id);
        const diff = nextPrice.minus(prevPrice);
        const pct = prevPrice.gt(0) ? diff.dividedBy(prevPrice).times(100) : new Decimal(0);

        await tx.rawMaterial.update({
          where: { id: rm.id },
          data: {
            previousPrice: prevPrice,
            currentPrice: nextPrice,
            priceChange: diff,
            priceChangePct: pct
          }
        });

        rmHistoryRows.push({
          manufacturerId,
          rawMaterialId: rm.id,
          previousPrice: prevPrice,
          newPrice: nextPrice,
          difference: diff,
          changePct: pct,
          changedAt: now
        });

        rmVersionRows.push({
          manufacturerId,
          entityType: 'raw_material',
          entityId: rm.id,
          versionNumber: (rmMaxVerMap.get(rm.id) || 0) + 1,
          snapshotJson: { name: rm.name, unit: rm.unit, price: Number(nextPrice.toFixed(4)) },
          previousCost: prevPrice,
          newCost: nextPrice,
          reason,
          approvalRequestId,
          createdByUserId: userId,
          effectiveDate: now
        });
      }
      if (rmHistoryRows.length > 0) {
        await tx.rawMaterialPriceHistory.createMany({ data: rmHistoryRows });
      }
      if (rmVersionRows.length > 0) {
        await tx.costVersion.createMany({ data: rmVersionRows });
      }

      // Find all affected components & recalculate using combined updated material prices
      const compMats = await tx.componentMaterial.findMany({
        where: {
          rawMaterialId: { in: materialIds },
          component: { manufacturerId, isArchived: false }
        },
        select: { componentId: true }
      });
      const affectedCompIds = [...new Set(compMats.map((cm) => cm.componentId))];

      if (affectedCompIds.length > 0) {
        const comps = await tx.component.findMany({
          where: { id: { in: affectedCompIds }, manufacturerId },
          include: { materials: { include: { rawMaterial: true } } }
        });

        for (const comp of comps) {
          let totalMatCost = new Decimal(0);
          for (const cm of comp.materials) {
            const qtyInRmUnit = convertQuantity(cm.quantity, cm.unit, cm.rawMaterial.unit);
            const lineCost = qtyInRmUnit.times(toDecimal(cm.rawMaterial.currentPrice));
            totalMatCost = totalMatCost.plus(lineCost);
            if (proposedMap.has(cm.rawMaterialId)) {
              await tx.componentMaterial.update({
                where: { id: cm.id },
                data: { cost: lineCost }
              });
            }
          }
          const newCompCost = totalMatCost.plus(toDecimal(comp.additionalCost));
          await tx.component.update({
            where: { id: comp.id },
            data: {
              previousCost: comp.currentCost,
              currentCost: newCompCost
            }
          });
        }
      }

      const affectedProducts = await CostCalculationService.recalculateAffectedProductsInsideTx(
        tx,
        affectedCompIds,
        manufacturerId,
        now,
        reason,
        materialIds.length === 1 ? materialIds[0] : null
      );

      const affectedProdIds = affectedProducts.map((p) => p.id);
      if (affectedProdIds.length > 0) {
        const [prodRows, prodVerLookup] = await Promise.all([
          tx.product.findMany({
            where: { id: { in: affectedProdIds }, manufacturerId },
            select: { id: true, name: true, sku: true, manufacturingCost: true, previousManufacturingCost: true, recommendedSellingPrice: true }
          }),
          tx.costVersion.groupBy({
            by: ['entityId'],
            where: { manufacturerId, entityType: 'product', entityId: { in: affectedProdIds } },
            _max: { versionNumber: true }
          })
        ]);
        const prodMaxVerMap = new Map(prodVerLookup.map((v) => [v.entityId, v._max.versionNumber || 0]));
        const prodVersionRows = prodRows.map((p) => ({
          manufacturerId,
          entityType: 'product',
          entityId: p.id,
          versionNumber: (prodMaxVerMap.get(p.id) || 0) + 1,
          snapshotJson: { name: p.name, sku: p.sku, manufacturingCost: Number(toDecimal(p.manufacturingCost).toFixed(4)) },
          previousCost: p.previousManufacturingCost,
          newCost: p.manufacturingCost,
          recommendedPrice: p.recommendedSellingPrice,
          reason,
          approvalRequestId,
          createdByUserId: userId,
          effectiveDate: now
        }));
        for (let i = 0; i < prodVersionRows.length; i += 500) {
          await tx.costVersion.createMany({ data: prodVersionRows.slice(i, i + 500) });
        }

        await AlertService.evaluateMarginAlertsInTx(tx, manufacturerId, affectedProdIds);
      }

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'BULK_PRICE_UPDATE',
          entity: 'RawMaterial',
          entityId: materialIds[0],
          newValue: JSON.stringify(materialIds.map((id) => ({ id, price: Number(proposedMap.get(id).toFixed(4)) }))),
          details: `${reason} (${materialIds.length} materials, ${affectedCompIds.length} components, ${affectedProdIds.length} products)`
        }
      });

      return {
        updatedMaterialsCount: materials.length,
        affectedComponentsCount: affectedCompIds.length,
        affectedProductsCount: affectedProdIds.length,
        affectedProducts
      };
    }, { maxWait: 10000, timeout: 30000 });
  }
}

module.exports = BulkPricingAndControlService;
