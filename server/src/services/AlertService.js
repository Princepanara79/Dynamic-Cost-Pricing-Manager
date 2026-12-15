const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const { toDecimal } = require('../utils/decimalUtils');

class AlertService {
  /**
   * Resolve applicable minimum margin % using precedence:
   * client_product -> product -> category -> manufacturer -> manufacturer.defaultMinMarginPct
   */
  static resolveMinMarginPct({ rules, defaultMinMarginPct, productId, category, clientId = null }) {
    if (clientId && productId) {
      const cpRule = rules.find(
        (r) => r.isActive && r.scope === 'client_product' && r.clientId === clientId && r.productId === productId
      );
      if (cpRule) return toDecimal(cpRule.minMarginPct);
    }
    if (productId) {
      const pRule = rules.find((r) => r.isActive && r.scope === 'product' && r.productId === productId);
      if (pRule) return toDecimal(pRule.minMarginPct);
    }
    if (category) {
      const cRule = rules.find(
        (r) => r.isActive && r.scope === 'category' && r.category && r.category.toLowerCase() === category.toLowerCase()
      );
      if (cRule) return toDecimal(cRule.minMarginPct);
    }
    const mRule = rules.find((r) => r.isActive && r.scope === 'manufacturer');
    if (mRule) return toDecimal(mRule.minMarginPct);
    return toDecimal(defaultMinMarginPct ?? 15);
  }

  /**
   * Upsert or auto-resolve a deduped BusinessAlert inside a transaction.
   */
  static async syncAlertInTx(tx, {
    manufacturerId,
    dedupeKey,
    shouldTrigger,
    alertType,
    severity,
    entityType,
    entityId,
    title,
    message,
    previousValue = null,
    currentValue = null,
    thresholdValue = null,
    suggestedAction = null
  }) {
    const existing = await tx.businessAlert.findFirst({
      where: {
        manufacturerId,
        dedupeKey,
        status: { in: ['new', 'acknowledged'] }
      }
    });

    if (shouldTrigger) {
      if (existing) {
        return tx.businessAlert.update({
          where: { id: existing.id },
          data: {
            severity,
            title,
            message,
            previousValue,
            currentValue,
            thresholdValue,
            suggestedAction
          }
        });
      }
      return tx.businessAlert.create({
        data: {
          manufacturerId,
          alertType,
          severity,
          status: 'new',
          entityType,
          entityId,
          title,
          message,
          previousValue,
          currentValue,
          thresholdValue,
          suggestedAction,
          dedupeKey
        }
      });
    } else if (existing) {
      return tx.businessAlert.update({
        where: { id: existing.id },
        data: {
          status: 'resolved',
          resolvedAt: new Date(),
          currentValue
        }
      });
    }
    return null;
  }

  /**
   * Evaluate product & client-specific margin alerts inside an active transaction.
   */
  static async evaluateMarginAlertsInTx(tx, manufacturerId, productIds = null) {
    const [mfg, rules, existingAlerts] = await Promise.all([
      tx.manufacturer.findUnique({ where: { id: manufacturerId }, select: { defaultMinMarginPct: true } }),
      tx.profitMarginRule.findMany({ where: { manufacturerId, isActive: true } }),
      tx.businessAlert.findMany({
        where: { manufacturerId, status: { in: ['new', 'acknowledged'] } },
        select: { id: true, dedupeKey: true }
      })
    ]);
    const existingByKey = new Map(existingAlerts.map((a) => [a.dedupeKey, a]));
    const toCreate = [];
    const toResolveIds = [];
    const toUpdate = [];

    const collectAlert = (payload) => {
      const existing = existingByKey.get(payload.dedupeKey);
      if (payload.shouldTrigger) {
        if (existing) {
          toUpdate.push({ id: existing.id, payload });
        } else {
          toCreate.push({
            manufacturerId,
            alertType: payload.alertType,
            severity: payload.severity,
            status: 'new',
            entityType: payload.entityType,
            entityId: payload.entityId,
            title: payload.title,
            message: payload.message,
            previousValue: payload.previousValue ?? null,
            currentValue: payload.currentValue ?? null,
            thresholdValue: payload.thresholdValue ?? null,
            suggestedAction: payload.suggestedAction ?? null,
            dedupeKey: payload.dedupeKey
          });
        }
      } else if (existing) {
        toResolveIds.push(existing.id);
      }
    };

    const prodWhere = { manufacturerId, isArchived: false };
    if (Array.isArray(productIds) && productIds.length > 0) {
      prodWhere.id = { in: productIds };
    }

    const products = await tx.product.findMany({
      where: prodWhere,
      select: {
        id: true,
        name: true,
        sku: true,
        category: true,
        manufacturingCost: true,
        previousManufacturingCost: true,
        recommendedSellingPrice: true,
        givenSellingPrice: true,
        minMarginPct: true
      }
    });

    const cpWhere = { manufacturerId, isActive: true };
    if (Array.isArray(productIds) && productIds.length > 0) {
      cpWhere.productId = { in: productIds };
    }
    const clientPrices = await tx.clientProductPrice.findMany({
      where: cpWhere,
      include: {
        client: { select: { id: true, name: true, isArchived: true } },
        product: { select: { id: true, name: true, category: true, manufacturingCost: true, minMarginPct: true } }
      }
    });

    for (const p of products) {
      const mfgCost = toDecimal(p.manufacturingCost);
      const effectivePrice = p.givenSellingPrice && toDecimal(p.givenSellingPrice).gt(0)
        ? toDecimal(p.givenSellingPrice)
        : toDecimal(p.recommendedSellingPrice);
      const minMargin = p.minMarginPct !== null
        ? toDecimal(p.minMarginPct)
        : this.resolveMinMarginPct({
            rules,
            defaultMinMarginPct: mfg?.defaultMinMarginPct,
            productId: p.id,
            category: p.category
          });

      const profit = effectivePrice.minus(mfgCost);
      const actualMargin = effectivePrice.gt(0) ? profit.dividedBy(effectivePrice).times(100) : toDecimal(0);
      const isLoss = profit.lt(0);
      const isZero = profit.eq(0) && effectivePrice.gt(0);
      const isBelow = effectivePrice.gt(0) && actualMargin.lt(minMargin);

      const recommendedForMin = minMargin.lt(100)
        ? mfgCost.dividedBy(toDecimal(1).minus(minMargin.dividedBy(100)))
        : effectivePrice;

      collectAlert({
        manufacturerId,
        dedupeKey: `margin:product:${p.id}`,
        shouldTrigger: isLoss || isZero || isBelow,
        alertType: isLoss ? 'negative_profit' : isZero ? 'zero_profit' : 'below_target_margin',
        severity: isLoss ? 'critical' : 'warning',
        entityType: 'Product',
        entityId: p.id,
        title: isLoss
          ? `Loss-making product: ${p.name}`
          : `Low margin on product: ${p.name}`,
        message: `Selling ₹${effectivePrice.toFixed(2)} vs cost ₹${mfgCost.toFixed(2)} (${actualMargin.toFixed(2)}% margin < ${minMargin.toFixed(2)}% target).`,
        previousValue: p.previousManufacturingCost,
        currentValue: actualMargin.toFixed(2),
        thresholdValue: minMargin.toFixed(2),
        suggestedAction: `Raise selling price to at least ₹${recommendedForMin.toFixed(2)} for ${minMargin.toFixed(1)}% margin.`
      });
    }

    for (const cp of clientPrices) {
      if (cp.client?.isArchived) continue;
      const mfgCost = toDecimal(cp.product.manufacturingCost);
      const selling = toDecimal(cp.sellingPrice);
      const minMargin = this.resolveMinMarginPct({
        rules,
        defaultMinMarginPct: mfg?.defaultMinMarginPct,
        productId: cp.productId,
        category: cp.product.category,
        clientId: cp.clientId
      });

      const profit = selling.minus(mfgCost);
      const actualMargin = selling.gt(0) ? profit.dividedBy(selling).times(100) : toDecimal(0);
      const isLoss = profit.lt(0);
      const isBelow = selling.gt(0) && actualMargin.lt(minMargin);

      const recommendedForMin = minMargin.lt(100)
        ? mfgCost.dividedBy(toDecimal(1).minus(minMargin.dividedBy(100)))
        : selling;

      collectAlert({
        manufacturerId,
        dedupeKey: `margin:client_price:${cp.id}`,
        shouldTrigger: isLoss || isBelow,
        alertType: isLoss ? 'client_price_below_cost' : 'client_below_target_margin',
        severity: isLoss ? 'critical' : 'warning',
        entityType: 'ClientProductPrice',
        entityId: cp.id,
        title: isLoss
          ? `Client price below cost: ${cp.client.name} — ${cp.product.name}`
          : `Low client margin: ${cp.client.name} — ${cp.product.name}`,
        message: `Contract price ₹${selling.toFixed(2)} vs cost ₹${mfgCost.toFixed(2)} (${actualMargin.toFixed(2)}% margin < ${minMargin.toFixed(2)}% target). Contractual price preserved.`,
        currentValue: actualMargin.toFixed(2),
        thresholdValue: minMargin.toFixed(2),
        suggestedAction: `Propose price change request to ₹${recommendedForMin.toFixed(2)} for ${minMargin.toFixed(1)}% margin.`
      });
    }

    for (let i = 0; i < toCreate.length; i += 500) {
      await tx.businessAlert.createMany({ data: toCreate.slice(i, i + 500) });
    }
    if (toResolveIds.length > 0) {
      await tx.businessAlert.updateMany({
        where: { id: { in: toResolveIds } },
        data: { status: 'resolved', resolvedAt: new Date() }
      });
    }
    for (const item of toUpdate) {
      await tx.businessAlert.update({
        where: { id: item.id },
        data: {
          severity: item.payload.severity,
          title: item.payload.title,
          message: item.payload.message,
          previousValue: item.payload.previousValue ?? null,
          currentValue: item.payload.currentValue ?? null,
          thresholdValue: item.payload.thresholdValue ?? null,
          suggestedAction: item.payload.suggestedAction ?? null
        }
      });
    }
  }

  /**
   * Evaluate low-stock alerts for raw materials inside an active transaction.
   */
  static async evaluateLowStockAlertsInTx(tx, manufacturerId, rawMaterialIds = null) {
    const where = { manufacturerId, isArchived: false };
    if (Array.isArray(rawMaterialIds) && rawMaterialIds.length > 0) {
      where.id = { in: rawMaterialIds };
    }
    const materials = await tx.rawMaterial.findMany({
      where,
      select: { id: true, name: true, unit: true, onHandQty: true, reservedQty: true, minStockLevel: true, reorderLevel: true }
    });

    for (const m of materials) {
      const available = toDecimal(m.onHandQty).minus(toDecimal(m.reservedQty));
      const minLvl = toDecimal(m.minStockLevel);
      const reorderLvl = toDecimal(m.reorderLevel);
      const threshold = Decimal.max(minLvl, reorderLvl);
      const isLow = threshold.gt(0) && available.lte(threshold);
      const isCritical = minLvl.gt(0) && available.lte(minLvl);

      await this.syncAlertInTx(tx, {
        manufacturerId,
        dedupeKey: `inventory:low_stock:${m.id}`,
        shouldTrigger: isLow,
        alertType: 'low_stock',
        severity: isCritical ? 'critical' : 'warning',
        entityType: 'RawMaterial',
        entityId: m.id,
        title: `Low stock: ${m.name}`,
        message: `Available ${available.toFixed(2)} ${m.unit} (reorder level ${threshold.toFixed(2)} ${m.unit}).`,
        currentValue: available.toFixed(4),
        thresholdValue: threshold.toFixed(4),
        suggestedAction: 'Review supplier comparison and record a purchase receipt.'
      });
    }
  }
}

module.exports = AlertService;
