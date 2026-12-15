const { Decimal } = require('decimal.js');
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const BomGraphService = require('../services/BomGraphService');
const {
  toDecimal,
  add,
  subtract,
  multiply,
  divide,
  calculatePercentageChange
} = require('../utils/decimalUtils');
const { calculateMaterialCost } = require('../utils/unitConversion');
const { ValidationError, parseDecimalInput } = require('../utils/validation');

class CostCalculationService {
  /**
   * Calculate the cost of a raw material used in a component
   * @param {Decimal|number|string} quantity - Quantity used
   * @param {string} usageUnit - Unit of quantity (e.g. gram, ml, kg, piece)
   * @param {Decimal|number|string} pricePerBaseUnit - Rate of material per base unit
   * @param {string} materialBaseUnit - Base unit of the material (e.g. kg, litre, piece)
   */
  static calculateRawMaterialCost(quantity, usageUnit, pricePerBaseUnit, materialBaseUnit = 'kg') {
    return calculateMaterialCost(quantity, usageUnit, pricePerBaseUnit, materialBaseUnit);
  }

  /**
   * Calculate total cost of a component from its materials and additional cost
   * @param {Array} materials - Array of { quantity, unit, rawMaterial: { currentPrice, unit } }
   * @param {Decimal|number|string} additionalCost - Additional processing cost for component
   */
  static calculateComponentCost(materials = [], additionalCost = 0) {
    let totalMaterialCost = new Decimal(0);
    const materialBreakdown = [];

    for (const item of materials) {
      const rate = item.rawMaterial ? item.rawMaterial.currentPrice : (item.price || 0);
      const baseUnit = item.rawMaterial ? item.rawMaterial.unit : (item.materialUnit || item.unit);
      const cost = this.calculateRawMaterialCost(item.quantity, item.unit, rate, baseUnit);
      
      totalMaterialCost = totalMaterialCost.plus(cost);
      materialBreakdown.push({
        rawMaterialId: item.rawMaterialId,
        rawMaterialName: item.rawMaterial?.name || item.name,
        quantity: toDecimal(item.quantity).toNumber(),
        unit: item.unit,
        rate: toDecimal(rate).toNumber(),
        baseUnit,
        cost: cost.toNumber()
      });
    }

    const totalCost = totalMaterialCost.plus(toDecimal(additionalCost));

    return {
      materialCost: totalMaterialCost.toDecimalPlaces(4),
      additionalCost: toDecimal(additionalCost).toDecimalPlaces(4),
      totalCost: totalCost.toDecimalPlaces(4),
      materials: materialBreakdown
    };
  }

  /**
   * Calculate material cost of a product from its components
   * @param {Array} productComponents - Array of { quantity, component: { currentCost } }
   */
  static calculateProductMaterialCost(productComponents = []) {
    let totalMaterialCost = new Decimal(0);
    const componentBreakdown = [];

    for (const pc of productComponents) {
      const qty = toDecimal(pc.quantity || 1);
      const unitCost = toDecimal(pc.component?.currentCost || pc.cost || 0);
      const cost = qty.times(unitCost);

      totalMaterialCost = totalMaterialCost.plus(cost);
      componentBreakdown.push({
        componentId: pc.componentId,
        componentName: pc.component?.name || pc.name,
        quantity: qty.toNumber(),
        unitCost: unitCost.toNumber(),
        cost: cost.toDecimalPlaces(4).toNumber()
      });
    }

    return {
      materialCost: totalMaterialCost.toDecimalPlaces(4),
      components: componentBreakdown
    };
  }

  /**
   * Validate packaging hierarchy (no self-refs, cycles, orphans, or invalid capacities)
   * and return items in topological order (parents before children).
   * @param {Array} packagingConfigs
   */
  static validateAndOrderPackagingHierarchy(packagingConfigs = []) {
    if (!Array.isArray(packagingConfigs) || packagingConfigs.length === 0) {
      return [];
    }

    const idToIndex = new Map();
    packagingConfigs.forEach((pkg, idx) => {
      if (pkg.id !== undefined && pkg.id !== null) {
        idToIndex.set(pkg.id, idx);
      }
      if (pkg.tempId !== undefined && pkg.tempId !== null) {
        idToIndex.set(pkg.tempId, idx);
      }
    });

    const resolvedParents = packagingConfigs.map((pkg, idx) => {
      const name = typeof pkg.name === 'string' ? pkg.name.trim() : '';
      if (!name) {
        throw new ValidationError(`Packaging item at row ${idx + 1} must have a name`);
      }

      const unitCost = toDecimal(pkg.unitCost ?? 0);
      const unitsPerParentNum = Number(pkg.unitsPerParent ?? 1);
      const productsPerUnitNum = Number(pkg.productsPerUnit ?? 1);

      if (unitCost.isNegative() || !unitCost.isFinite()) {
        throw new ValidationError(`Packaging '${name}' unitCost must be a non-negative number`);
      }
      if (!Number.isInteger(unitsPerParentNum) || unitsPerParentNum <= 0) {
        throw new ValidationError(`Packaging '${name}' unitsPerParent must be a positive integer`);
      }
      if (!Number.isInteger(productsPerUnitNum) || productsPerUnitNum <= 0) {
        throw new ValidationError(`Packaging '${name}' productsPerUnit must be a positive integer`);
      }

      let parentIdx = null;
      if (pkg.parentIndex !== undefined && pkg.parentIndex !== null && pkg.parentIndex !== '') {
        const pIdx = Number(pkg.parentIndex);
        if (!Number.isInteger(pIdx) || pIdx < 0 || pIdx >= packagingConfigs.length) {
          throw new ValidationError(`Packaging '${name}' references an invalid parentIndex`);
        }
        if (pIdx === idx) {
          throw new ValidationError(`Packaging '${name}' cannot reference itself as parent`);
        }
        parentIdx = pIdx;
      } else if (pkg.parentId !== undefined && pkg.parentId !== null && pkg.parentId !== '') {
        if (pkg.id !== undefined && pkg.id !== null && Number(pkg.parentId) === Number(pkg.id)) {
          throw new ValidationError(`Packaging '${name}' cannot reference itself as parent`);
        }
        if (!idToIndex.has(pkg.parentId) && !idToIndex.has(Number(pkg.parentId))) {
          throw new ValidationError(`Packaging '${name}' references an orphan or cross-product parentId`);
        }
        parentIdx = idToIndex.has(pkg.parentId) ? idToIndex.get(pkg.parentId) : idToIndex.get(Number(pkg.parentId));
        if (parentIdx === idx) {
          throw new ValidationError(`Packaging '${name}' cannot reference itself as parent`);
        }
      }

      return {
        originalIndex: idx,
        parentIdx,
        name,
        unitCost,
        unitsPerParent: unitsPerParentNum,
        productsPerUnit: productsPerUnitNum,
        explicitLevel: pkg.level !== undefined && pkg.level !== null ? Number(pkg.level) : null
      };
    });

    // Cycle detection & topological ordering
    const visited = new Array(resolvedParents.length).fill(0); // 0=unvisited, 1=visiting, 2=done
    const levels = new Array(resolvedParents.length).fill(0);
    const ordered = [];

    const visit = (idx) => {
      if (visited[idx] === 2) return;
      if (visited[idx] === 1) {
        throw new ValidationError(`Circular packaging parent-child reference detected involving '${resolvedParents[idx].name}'`);
      }
      visited[idx] = 1;
      const node = resolvedParents[idx];
      if (node.parentIdx !== null) {
        visit(node.parentIdx);
        levels[idx] = levels[node.parentIdx] + 1;
      } else {
        levels[idx] = node.explicitLevel !== null && node.explicitLevel >= 0 ? node.explicitLevel : 0;
      }
      visited[idx] = 2;
      ordered.push({
        ...node,
        level: levels[idx]
      });
    };

    for (let i = 0; i < resolvedParents.length; i++) {
      visit(i);
    }

    // Validate parent-child capacity consistency
    for (const node of ordered) {
      if (node.parentIdx !== null) {
        const parent = resolvedParents[node.parentIdx];
        const childTotalProducts = node.unitsPerParent * node.productsPerUnit;
        if (childTotalProducts > parent.productsPerUnit) {
          throw new ValidationError(
            `Packaging '${node.name}' capacity (${node.unitsPerParent} × ${node.productsPerUnit} = ${childTotalProducts}) exceeds parent '${parent.name}' capacity (${parent.productsPerUnit})`
          );
        }
        if (node.unitsPerParent > 1 && childTotalProducts !== parent.productsPerUnit) {
          throw new ValidationError(
            `Packaging '${node.name}' capacity (${node.unitsPerParent} × ${node.productsPerUnit} = ${childTotalProducts}) is inconsistent with parent '${parent.name}' capacity (${parent.productsPerUnit})`
          );
        }
      }
    }

    return ordered;
  }

  /**
   * Persist packaging hierarchy for a product inside an active Prisma transaction
   */
  static async persistPackagingHierarchyInsideTx(tx, productId, packagingConfigs = []) {
    await tx.packagingConfig.updateMany({
      where: { productId: Number(productId) },
      data: { parentId: null }
    });
    await tx.packagingConfig.deleteMany({
      where: { productId: Number(productId) }
    });

    const ordered = this.validateAndOrderPackagingHierarchy(packagingConfigs);
    const indexToCreatedId = new Map();
    const createdRows = [];

    for (const node of ordered) {
      const parentDbId = node.parentIdx !== null ? indexToCreatedId.get(node.parentIdx) : null;
      const created = await tx.packagingConfig.create({
        data: {
          productId: Number(productId),
          name: node.name,
          level: node.level,
          parentId: parentDbId,
          unitCost: node.unitCost,
          unitsPerParent: node.unitsPerParent,
          productsPerUnit: node.productsPerUnit
        }
      });
      indexToCreatedId.set(node.originalIndex, created.id);
      createdRows.push(created);
    }

    return createdRows;
  }

  /**
   * Calculate packaging cost per product from packaging hierarchy configs
   * Formula per node: unitCost / productsPerUnit (using full Decimal precision before final rounding)
   * @param {Array} packagingConfigs
   */
  static calculatePackagingCostPerProduct(packagingConfigs = []) {
    if (!packagingConfigs || packagingConfigs.length === 0) {
      return new Decimal(0);
    }

    const ordered = this.validateAndOrderPackagingHierarchy(packagingConfigs);
    let totalPackagingCost = new Decimal(0);

    for (const pkg of ordered) {
      const perProductCost = pkg.unitCost.dividedBy(toDecimal(pkg.productsPerUnit));
      totalPackagingCost = totalPackagingCost.plus(perProductCost);
    }

    return totalPackagingCost.toDecimalPlaces(4);
  }

  /**
   * Calculate total manufacturing cost of a product
   */
  static calculateManufacturingCost({
    materialCost = 0,
    labourCost = 0,
    machineCost = 0,
    manufacturingOverhead = 0,
    otherCost = 0,
    packagingCost = 0,
    transportationCost = 0,
    wastagePct = 0
  }) {
    const mat = toDecimal(materialCost);
    const lab = toDecimal(labourCost);
    const mac = toDecimal(machineCost);
    const ovh = toDecimal(manufacturingOverhead);
    const oth = toDecimal(otherCost);
    const pkg = toDecimal(packagingCost);
    const tra = toDecimal(transportationCost);
    const wstPct = toDecimal(wastagePct);

    if (
      mat.isNegative() || lab.isNegative() || mac.isNegative() ||
      ovh.isNegative() || oth.isNegative() || pkg.isNegative() ||
      tra.isNegative() || wstPct.isNegative()
    ) {
      throw new ValidationError('Manufacturing cost components and wastage percentage cannot be negative');
    }

    // Wastage is calculated on material cost (or base cost)
    const wastageCost = mat.times(wstPct).dividedBy(100);

    const totalManufacturingCost = mat
      .plus(lab)
      .plus(mac)
      .plus(ovh)
      .plus(oth)
      .plus(pkg)
      .plus(wastageCost)
      .plus(tra);

    return {
      materialCost: mat.toDecimalPlaces(4),
      labourCost: lab.toDecimalPlaces(4),
      machineCost: mac.toDecimalPlaces(4),
      manufacturingOverhead: ovh.toDecimalPlaces(4),
      otherCost: oth.toDecimalPlaces(4),
      packagingCost: pkg.toDecimalPlaces(4),
      transportationCost: tra.toDecimalPlaces(4),
      wastagePct: wstPct.toDecimalPlaces(2),
      wastageCost: wastageCost.toDecimalPlaces(4),
      totalManufacturingCost: totalManufacturingCost.toDecimalPlaces(4)
    };
  }

  /**
   * Calculate selling price, profit, markup % and profit margin %
   * Markup: Selling Price = Cost * (1 + Markup% / 100)
   * Profit Margin: Selling Price = Cost / (1 - Margin% / 100)
   * Given: User entered selling price -> calculate profit, markup %, margin %
   */
  static calculatePricing({
    cost = 0,
    profitType = 'markup', // 'markup', 'margin', 'given'
    profitPercentage = 0,
    givenSellingPrice = null
  }) {
    const c = toDecimal(cost);
    const pct = toDecimal(profitPercentage);
    if (!['markup', 'margin', 'given'].includes(profitType)) {
      throw new ValidationError(`Invalid profitType: '${profitType}'. Must be 'markup', 'margin', or 'given'.`);
    }
    if (pct.isNegative()) {
      throw new ValidationError('Profit percentage cannot be negative');
    }
    if (givenSellingPrice !== null && givenSellingPrice !== undefined && toDecimal(givenSellingPrice).isNegative()) {
      throw new ValidationError('Selling price cannot be negative');
    }
    let sellingPrice = new Decimal(0);
    let profit = new Decimal(0);
    let markupPct = new Decimal(0);
    let marginPct = new Decimal(0);

    if (c.isZero()) {
      if (givenSellingPrice && toDecimal(givenSellingPrice).greaterThan(0)) {
        sellingPrice = toDecimal(givenSellingPrice);
        profit = sellingPrice;
        marginPct = new Decimal(100);
      }
      return {
        cost: new Decimal(0),
        profitType,
        profitPercentage: pct.toNumber(),
        sellingPrice: sellingPrice.toDecimalPlaces(2),
        profit: profit.toDecimalPlaces(2),
        markupPercentage: markupPct.toDecimalPlaces(2).toNumber(),
        profitMarginPercentage: marginPct.toDecimalPlaces(2).toNumber(),
        breakEvenPrice: new Decimal(0)
      };
    }

    if (profitType === 'markup') {
      // Selling Price = Cost * (1 + Markup% / 100)
      const factor = new Decimal(1).plus(pct.dividedBy(100));
      sellingPrice = c.times(factor);
      profit = sellingPrice.minus(c);
      markupPct = pct;
      marginPct = sellingPrice.greaterThan(0) ? profit.dividedBy(sellingPrice).times(100) : new Decimal(0);
    } else if (profitType === 'margin') {
      // Selling Price = Cost / (1 - Margin% / 100)
      if (pct.greaterThanOrEqualTo(100)) {
        throw new ValidationError('Profit margin cannot be 100% or greater');
      }
      const factor = new Decimal(1).minus(pct.dividedBy(100));
      sellingPrice = c.dividedBy(factor);
      profit = sellingPrice.minus(c);
      marginPct = pct;
      markupPct = c.greaterThan(0) ? profit.dividedBy(c).times(100) : new Decimal(0);
    } else if (profitType === 'given' || (givenSellingPrice !== null && givenSellingPrice !== undefined)) {
      sellingPrice = toDecimal(givenSellingPrice || 0);
      profit = sellingPrice.minus(c);
      markupPct = c.greaterThan(0) ? profit.dividedBy(c).times(100) : new Decimal(0);
      marginPct = sellingPrice.greaterThan(0) ? profit.dividedBy(sellingPrice).times(100) : new Decimal(0);
    }

    return {
      cost: c.toDecimalPlaces(4),
      profitType,
      profitPercentage: pct.toNumber(),
      sellingPrice: sellingPrice.toDecimalPlaces(2),
      profit: profit.toDecimalPlaces(2),
      markupPercentage: markupPct.toDecimalPlaces(2).toNumber(),
      profitMarginPercentage: marginPct.toDecimalPlaces(2).toNumber(),
      breakEvenPrice: c.toDecimalPlaces(2)
    };
  }

  /**
   * Find affected components when a raw material price changes
   */
  static async findAffectedComponents(rawMaterialId, manufacturerId, db = prisma) {
    return db.component.findMany({
      where: {
        isArchived: false,
        manufacturerId,
        materials: {
          some: {
            rawMaterialId: Number(rawMaterialId)
          }
        }
      },
      include: {
        materials: {
          include: {
            rawMaterial: true
          }
        }
      }
    });
  }

  /**
   * Find affected products from a list of component IDs
   */
  static async findAffectedProducts(componentIds = [], manufacturerId, db = prisma, triggerMaterialId = null) {
    const orFilters = [];
    if (componentIds.length > 0) {
      orFilters.push({ components: { some: { componentId: { in: componentIds.map(Number) } } } });
    }
    if (triggerMaterialId) {
      orFilters.push({ directMaterials: { some: { rawMaterialId: Number(triggerMaterialId) } } });
    }
    if (orFilters.length === 0) return [];

    return db.product.findMany({
      where: {
        isArchived: false,
        manufacturerId,
        OR: orFilters
      },
      include: {
        components: {
          include: {
            component: {
              select: { id: true, currentCost: true }
            }
          }
        },
        directMaterials: {
          include: {
            rawMaterial: true
          }
        },
        packagingConfig: true
      }
    });
  }

  /**
   * Calculate price impact preview without modifying database
   */
  static async calculatePriceImpactPreview(rawMaterialId, newPrice, manufacturerId) {
    const rawMaterial = await prisma.rawMaterial.findFirst({
      where: { id: Number(rawMaterialId), manufacturerId }
    });

    if (!rawMaterial) {
      throw new Error(`Raw material not found or access denied`);
    }

    const oldPrice = toDecimal(rawMaterial.currentPrice);
    const targetNewPrice = toDecimal(newPrice);
    const priceDiff = targetNewPrice.minus(oldPrice);
    const priceDiffPct = calculatePercentageChange(oldPrice, targetNewPrice);

    const affectedComponents = await this.findAffectedComponents(rawMaterialId, manufacturerId);
    const componentImpacts = [];
    const componentMap = new Map();

    for (const comp of affectedComponents) {
      const oldCost = toDecimal(comp.currentCost);
      // Simulate new component cost
      let simulatedMatCost = new Decimal(0);
      for (const cm of comp.materials) {
        const rate = cm.rawMaterialId === Number(rawMaterialId)
          ? targetNewPrice
          : toDecimal(cm.rawMaterial.currentPrice);
        const cost = this.calculateRawMaterialCost(cm.quantity, cm.unit, rate, cm.rawMaterial.unit);
        simulatedMatCost = simulatedMatCost.plus(cost);
      }
      const newCost = simulatedMatCost.plus(toDecimal(comp.additionalCost));
      const diff = newCost.minus(oldCost);
      const diffPct = calculatePercentageChange(oldCost, newCost);

      const impact = {
        id: comp.id,
        name: comp.name,
        oldCost: oldCost.toDecimalPlaces(2).toNumber(),
        newCost: newCost.toDecimalPlaces(2).toNumber(),
        difference: diff.toDecimalPlaces(2).toNumber(),
        differencePct: diffPct.toDecimalPlaces(2).toNumber()
      };
      componentImpacts.push(impact);
      componentMap.set(comp.id, newCost);
    }

    const componentIds = affectedComponents.map(c => c.id);
    const affectedProducts = await this.findAffectedProducts(componentIds, manufacturerId);
    const productImpacts = [];

    for (const prod of affectedProducts) {
      const oldCost = toDecimal(prod.manufacturingCost);
      const oldRecommendedPrice = toDecimal(prod.recommendedSellingPrice);
      const currentSellingPrice = prod.givenSellingPrice
        ? toDecimal(prod.givenSellingPrice)
        : oldRecommendedPrice;

      // Recalculate material cost with simulated component costs
      let simulatedProductMatCost = new Decimal(0);
      for (const pc of prod.components) {
        const compCost = componentMap.has(pc.componentId)
          ? componentMap.get(pc.componentId)
          : toDecimal(pc.component.currentCost);
        const lineCost = toDecimal(pc.quantity).times(compCost);
        simulatedProductMatCost = simulatedProductMatCost.plus(lineCost);
      }

      const packagingCost = prod.packagingConfig?.length > 0
        ? this.calculatePackagingCostPerProduct(prod.packagingConfig)
        : toDecimal(prod.packagingCost);

      const mfgCostResult = this.calculateManufacturingCost({
        materialCost: simulatedProductMatCost,
        labourCost: prod.labourCost,
        machineCost: prod.machineCost,
        manufacturingOverhead: prod.manufacturingOverhead,
        otherCost: prod.otherCost,
        packagingCost: packagingCost,
        transportationCost: prod.transportationCost,
        wastagePct: prod.wastagePct
      });

      const newManufacturingCost = mfgCostResult.totalManufacturingCost;
      const costDiff = newManufacturingCost.minus(oldCost);
      const costDiffPct = calculatePercentageChange(oldCost, newManufacturingCost);

      // Calculate new recommended price maintaining same profit type/percentage
      const pricingResult = this.calculatePricing({
        cost: newManufacturingCost,
        profitType: prod.profitType,
        profitPercentage: prod.profitPercentage,
        givenSellingPrice: prod.givenSellingPrice
      });

      const newRecommendedPrice = pricingResult.sellingPrice;
      const currentProfit = currentSellingPrice.minus(newManufacturingCost);
      const recommendedProfit = newRecommendedPrice.minus(newManufacturingCost);
      const profitDiff = currentProfit.minus(currentSellingPrice.minus(oldCost));

      productImpacts.push({
        id: prod.id,
        name: prod.name,
        sku: prod.sku,
        category: prod.category,
        oldCost: oldCost.toDecimalPlaces(2).toNumber(),
        newCost: newManufacturingCost.toDecimalPlaces(2).toNumber(),
        costDifference: costDiff.toDecimalPlaces(2).toNumber(),
        costDifferencePct: costDiffPct.toDecimalPlaces(2).toNumber(),
        currentSellingPrice: currentSellingPrice.toDecimalPlaces(2).toNumber(),
        oldRecommendedPrice: oldRecommendedPrice.toDecimalPlaces(2).toNumber(),
        newRecommendedSellingPrice: newRecommendedPrice.toDecimalPlaces(2).toNumber(),
        currentProfit: currentProfit.toDecimalPlaces(2).toNumber(),
        recommendedProfit: recommendedProfit.toDecimalPlaces(2).toNumber(),
        profitDifference: profitDiff.toDecimalPlaces(2).toNumber()
      });
    }

    return {
      rawMaterial: {
        id: rawMaterial.id,
        name: rawMaterial.name,
        category: rawMaterial.category,
        unit: rawMaterial.unit,
        oldPrice: oldPrice.toDecimalPlaces(2).toNumber(),
        newPrice: targetNewPrice.toDecimalPlaces(2).toNumber(),
        difference: priceDiff.toDecimalPlaces(2).toNumber(),
        differencePct: priceDiffPct.toDecimalPlaces(2).toNumber()
      },
      affectedComponentsCount: componentImpacts.length,
      affectedProductsCount: productImpacts.length,
      componentImpacts,
      productImpacts
    };
  }

  /**
   * Synchronize client product price profit/markup/margin metrics inside an active transaction
   */
  static async syncClientProductPricesInsideTx(tx, productId, newMfgCost, manufacturerId, now = new Date()) {
    const clientPrices = await tx.clientProductPrice.findMany({
      where: { productId: Number(productId), manufacturerId }
    });

    const cost = toDecimal(newMfgCost);
    for (const cp of clientPrices) {
      const clientSellingPrice = toDecimal(cp.sellingPrice);
      const newClientProfit = clientSellingPrice.minus(cost);
      const newClientMarkup = cost.greaterThan(0) ? newClientProfit.dividedBy(cost).times(100) : new Decimal(0);
      const newClientMargin = clientSellingPrice.greaterThan(0) ? newClientProfit.dividedBy(clientSellingPrice).times(100) : new Decimal(0);

      await tx.clientProductPrice.update({
        where: { id: cp.id },
        data: {
          profit: newClientProfit,
          markup: newClientMarkup,
          profitMargin: newClientMargin,
          updatedAt: now
        }
      });
    }
  }

  /**
   * Execute chunked parameterized batch UPDATE helper inside an active transaction
   */
  static async batchExecuteChunks(items, chunkSize, fn) {
    for (let i = 0; i < items.length; i += chunkSize) {
      await fn(items.slice(i, i + chunkSize));
    }
  }

  /**
   * Recalculate all active products using any of componentIds inside an active transaction (batched)
   */
  static async recalculateAffectedProductsInsideTx(
    tx,
    componentIds,
    manufacturerId,
    now,
    reason,
    triggerMaterialId = null,
    freshComponentCostMap = null
  ) {
    const affectedProducts = await this.findAffectedProducts(componentIds, manufacturerId, tx, triggerMaterialId);
    if (affectedProducts.length === 0) return [];

    // Build component cost map if not provided (1 query instead of N per-product queries)
    let compCostMap = freshComponentCostMap;
    if (!compCostMap) {
      const allCompIds = [...new Set(affectedProducts.flatMap(p => p.components.map(pc => pc.componentId)))];
      const comps = await tx.component.findMany({
        where: { id: { in: allCompIds }, manufacturerId },
        select: { id: true, currentCost: true }
      });
      compCostMap = new Map(comps.map(c => [c.id, toDecimal(c.currentCost)]));
    }

    const pcUpdates = [];
    const pmUpdates = [];
    const prodUpdates = [];
    const historyRows = [];
    const updatedProducts = [];
    const prodNewCostMap = new Map();

    for (const prod of affectedProducts) {
      const oldMfgCost = toDecimal(prod.manufacturingCost);
      const oldRecPrice = toDecimal(prod.recommendedSellingPrice);

      let newProdMatCost = new Decimal(0);
      for (const pc of prod.components) {
        const compCost = compCostMap.has(pc.componentId)
          ? compCostMap.get(pc.componentId)
          : toDecimal(pc.component.currentCost);
        const lineCost = toDecimal(pc.quantity).times(compCost);
        pcUpdates.push({ id: pc.id, cost: lineCost.toFixed(4) });
        newProdMatCost = newProdMatCost.plus(lineCost);
      }
      for (const pm of (prod.directMaterials || [])) {
        const lineCost = this.calculateRawMaterialCost(pm.quantity, pm.unit, pm.rawMaterial.currentPrice, pm.rawMaterial.unit);
        pmUpdates.push({ id: pm.id, cost: lineCost.toFixed(4) });
        newProdMatCost = newProdMatCost.plus(lineCost);
      }

      const packagingCost = prod.packagingConfig?.length > 0
        ? this.calculatePackagingCostPerProduct(prod.packagingConfig)
        : toDecimal(prod.packagingCost);

      const mfgResult = this.calculateManufacturingCost({
        materialCost: newProdMatCost,
        labourCost: prod.labourCost,
        machineCost: prod.machineCost,
        manufacturingOverhead: prod.manufacturingOverhead,
        otherCost: prod.otherCost,
        packagingCost,
        transportationCost: prod.transportationCost,
        wastagePct: prod.wastagePct
      });

      const newMfgCost = mfgResult.totalManufacturingCost;
      const costDiff = newMfgCost.minus(oldMfgCost);
      const costDiffPct = calculatePercentageChange(oldMfgCost, newMfgCost);

      const pricingResult = this.calculatePricing({
        cost: newMfgCost,
        profitType: prod.profitType,
        profitPercentage: prod.profitPercentage,
        givenSellingPrice: prod.givenSellingPrice
      });

      const newRecPrice = pricingResult.sellingPrice;
      prodNewCostMap.set(prod.id, newMfgCost);

      prodUpdates.push({
        id: prod.id,
        materialCost: mfgResult.materialCost.toFixed(4),
        wastageCost: mfgResult.wastageCost.toFixed(4),
        packagingCost: mfgResult.packagingCost.toFixed(4),
        manufacturingCost: newMfgCost.toFixed(4),
        previousManufacturingCost: oldMfgCost.toFixed(4),
        recommendedSellingPrice: newRecPrice.toFixed(2)
      });

      historyRows.push({
        productId: prod.id,
        manufacturerId,
        previousCost: oldMfgCost,
        newCost: newMfgCost,
        difference: costDiff,
        differencePct: costDiffPct,
        previousRecommendedPrice: oldRecPrice,
        newRecommendedPrice: newRecPrice,
        reason,
        triggerMaterialId: triggerMaterialId ? Number(triggerMaterialId) : null,
        changedAt: now
      });

      updatedProducts.push({
        id: prod.id,
        name: prod.name,
        sku: prod.sku,
        oldCost: oldMfgCost.toDecimalPlaces(2).toNumber(),
        newCost: newMfgCost.toDecimalPlaces(2).toNumber(),
        costDifference: costDiff.toDecimalPlaces(2).toNumber(),
        costDifferencePct: costDiffPct.toDecimalPlaces(2).toNumber(),
        oldRecommendedSellingPrice: oldRecPrice.toDecimalPlaces(2).toNumber(),
        newRecommendedSellingPrice: newRecPrice.toDecimalPlaces(2).toNumber()
      });
    }

    // Batch update product_components & product_materials
    if (pcUpdates.length > 0) {
      await this.batchExecuteChunks(pcUpdates, 500, async (chunk) => {
        const values = Prisma.join(chunk.map(r => Prisma.sql`(${r.id}::int, ${r.cost}::numeric)`));
        await tx.$executeRaw`
          UPDATE product_components AS pc
          SET cost = v.cost
          FROM (VALUES ${values}) AS v(id, cost)
          WHERE pc.id = v.id
        `;
      });
    }
    if (pmUpdates.length > 0) {
      await this.batchExecuteChunks(pmUpdates, 500, async (chunk) => {
        const values = Prisma.join(chunk.map(r => Prisma.sql`(${r.id}::int, ${r.cost}::numeric)`));
        await tx.$executeRaw`
          UPDATE product_materials AS pm
          SET cost = v.cost
          FROM (VALUES ${values}) AS v(id, cost)
          WHERE pm.id = v.id
        `;
      });
    }

    // Batch update products
    await this.batchExecuteChunks(prodUpdates, 500, async (chunk) => {
      const values = Prisma.join(
        chunk.map(r => Prisma.sql`(${r.id}::int, ${r.materialCost}::numeric, ${r.wastageCost}::numeric, ${r.packagingCost}::numeric, ${r.manufacturingCost}::numeric, ${r.previousManufacturingCost}::numeric, ${r.recommendedSellingPrice}::numeric)`)
      );
      await tx.$executeRaw`
        UPDATE products AS p
        SET
          "materialCost" = v.mat_cost,
          "wastageCost" = v.wst_cost,
          "packagingCost" = v.pkg_cost,
          "manufacturingCost" = v.mfg_cost,
          "previousManufacturingCost" = v.prev_mfg_cost,
          "recommendedSellingPrice" = v.rec_price,
          "lastRecalculatedAt" = ${now}::timestamptz,
          "updatedAt" = ${now}::timestamptz
        FROM (VALUES ${values}) AS v(id, mat_cost, wst_cost, pkg_cost, mfg_cost, prev_mfg_cost, rec_price)
        WHERE p.id = v.id AND p."manufacturerId" = ${Number(manufacturerId)}::int
      `;
    });

    // Batch insert cost_change_history
    await tx.costChangeHistory.createMany({ data: historyRows });

    // Batch fetch and update client_product_prices
    const affectedProdIds = affectedProducts.map(p => p.id);
    const clientPrices = await tx.clientProductPrice.findMany({
      where: { productId: { in: affectedProdIds }, manufacturerId },
      select: { id: true, productId: true, sellingPrice: true }
    });

    if (clientPrices.length > 0) {
      const cpUpdates = clientPrices.map(cp => {
        const newMfgCost = prodNewCostMap.get(cp.productId);
        const { profit, markup, profitMargin } = this.calculateClientPriceMetrics(cp.sellingPrice, newMfgCost);
        return {
          id: cp.id,
          profit: profit.toFixed(4),
          markup: markup.toFixed(4),
          profitMargin: profitMargin.toFixed(4)
        };
      });

      await this.batchExecuteChunks(cpUpdates, 500, async (chunk) => {
        const values = Prisma.join(
          chunk.map(r => Prisma.sql`(${r.id}::int, ${r.profit}::numeric, ${r.markup}::numeric, ${r.profitMargin}::numeric)`)
        );
        await tx.$executeRaw`
          UPDATE client_product_prices AS cpp
          SET
            profit = v.profit,
            markup = v.markup,
            "profitMargin" = v.margin,
            "updatedAt" = ${now}::timestamptz
          FROM (VALUES ${values}) AS v(id, profit, markup, margin)
          WHERE cpp.id = v.id AND cpp."manufacturerId" = ${Number(manufacturerId)}::int
        `;
      });
    }

    return updatedProducts;
  }

  static async acquireTenantCostLock(tx, manufacturerId) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1001::integer, ${Number(manufacturerId)}::integer)`;
  }

  /**
   * Execute full automated price propagation and update database atomically
   */
  static async propagateRawMaterialPrice(rawMaterialId, newPrice, userId = null, customReason = null, manufacturerId) {
    const materialId = Number(rawMaterialId);
    const targetNewPrice = toDecimal(newPrice);
    if (targetNewPrice.isNegative()) {
      throw new ValidationError('Price cannot be negative');
    }

    return prisma.$transaction(async (tx) => {
      // Acquire tenant-scoped transaction advisory lock to serialize cross-material & dependent updates
      await this.acquireTenantCostLock(tx, manufacturerId);
      // Also lock the raw material row
      await tx.$queryRaw`SELECT id FROM raw_materials WHERE id = ${materialId} AND "manufacturerId" = ${manufacturerId} FOR UPDATE`;

      const rawMaterial = await tx.rawMaterial.findFirst({
        where: { id: materialId, manufacturerId }
      });

      if (!rawMaterial) {
        throw new Error(`Raw material not found or access denied`);
      }

      const oldPrice = toDecimal(rawMaterial.currentPrice);
      const diff = targetNewPrice.minus(oldPrice);
      const diffPct = calculatePercentageChange(oldPrice, targetNewPrice);
      const now = new Date();

      const reason = customReason || `Raw material '${rawMaterial.name}' price changed from ₹${oldPrice.toFixed(2)}/${rawMaterial.unit} to ₹${targetNewPrice.toFixed(2)}/${rawMaterial.unit}`;

      // 1. Update Raw Material and create price history
      await tx.rawMaterial.update({
        where: { id: rawMaterial.id },
        data: {
          previousPrice: oldPrice,
          currentPrice: targetNewPrice,
          priceChange: diff,
          priceChangePct: diffPct,
          updatedAt: now
        }
      });

      await tx.rawMaterialPriceHistory.create({
        data: {
          rawMaterialId: rawMaterial.id,
          manufacturerId,
          previousPrice: oldPrice,
          newPrice: targetNewPrice,
          difference: diff,
          changePct: diffPct,
          changedAt: now
        }
      });

      // 2. Find and recalculate affected components inside transaction (topological if recursive BOM exists)
      const hasRecursiveDeps = (await tx.componentDependency.count({ where: { manufacturerId } })) > 0;
      let updatedComponents = [];
      let freshComponentCostMap = new Map();
      let componentIds = [];

      if (hasRecursiveDeps) {
        const seedRows = await tx.componentMaterial.findMany({
          where: { rawMaterialId: materialId, component: { manufacturerId, isArchived: false } },
          select: { componentId: true }
        });
        const seedIds = [...new Set(seedRows.map(r => r.componentId))];
        const topoRes = await BomGraphService.recalculateComponentsTopoInTx(
          tx,
          manufacturerId,
          seedIds,
          new Map([[materialId, targetNewPrice]])
        );
        componentIds = topoRes.affectedComponentIds;
        updatedComponents = topoRes.updatedComponents;
        freshComponentCostMap = topoRes.freshComponentCostMap;
      } else {
        const affectedComponents = await this.findAffectedComponents(materialId, manufacturerId, tx);
        const cmUpdates = [];
        const compUpdates = [];

        for (const comp of affectedComponents) {
          const oldCompCost = toDecimal(comp.currentCost);

          let newCompMatCost = new Decimal(0);
          for (const cm of comp.materials) {
            const rate = cm.rawMaterialId === materialId
              ? targetNewPrice
              : toDecimal(cm.rawMaterial.currentPrice);
            const lineCost = this.calculateRawMaterialCost(cm.quantity, cm.unit, rate, cm.rawMaterial.unit);
            cmUpdates.push({ id: cm.id, cost: lineCost.toFixed(4) });
            newCompMatCost = newCompMatCost.plus(lineCost);
          }

          const newTotalCompCost = newCompMatCost.plus(toDecimal(comp.additionalCost));
          freshComponentCostMap.set(comp.id, newTotalCompCost);

          compUpdates.push({
            id: comp.id,
            previousCost: oldCompCost.toFixed(4),
            currentCost: newTotalCompCost.toFixed(4)
          });

          updatedComponents.push({
            id: comp.id,
            name: comp.name,
            oldCost: oldCompCost.toDecimalPlaces(2).toNumber(),
            newCost: newTotalCompCost.toDecimalPlaces(2).toNumber()
          });
        }

        if (cmUpdates.length > 0) {
          await this.batchExecuteChunks(cmUpdates, 500, async (chunk) => {
            const values = Prisma.join(chunk.map(r => Prisma.sql`(${r.id}::int, ${r.cost}::numeric)`));
            await tx.$executeRaw`
              UPDATE component_materials AS cm
              SET cost = v.cost
              FROM (VALUES ${values}) AS v(id, cost)
              WHERE cm.id = v.id
            `;
          });
        }

        if (compUpdates.length > 0) {
          await this.batchExecuteChunks(compUpdates, 500, async (chunk) => {
            const values = Prisma.join(
              chunk.map(r => Prisma.sql`(${r.id}::int, ${r.previousCost}::numeric, ${r.currentCost}::numeric)`)
            );
            await tx.$executeRaw`
              UPDATE components AS c
              SET
                "previousCost" = v.prev_cost,
                "currentCost" = v.curr_cost,
                "updatedAt" = ${now}::timestamptz
              FROM (VALUES ${values}) AS v(id, prev_cost, curr_cost)
              WHERE c.id = v.id AND c."manufacturerId" = ${Number(manufacturerId)}::int
            `;
          });
        }

        componentIds = affectedComponents.map(c => c.id);
      }

      // 3. Find and recalculate affected products inside transaction (batched)
      const updatedProducts = await this.recalculateAffectedProductsInsideTx(
        tx,
        componentIds,
        manufacturerId,
        now,
        reason,
        materialId,
        freshComponentCostMap
      );

      // 4. Record Audit Log inside transaction
      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'PRICE_PROPAGATION',
          entity: 'RawMaterial',
          entityId: materialId,
          oldValue: JSON.stringify({ price: oldPrice.toNumber() }),
          newValue: JSON.stringify({ price: targetNewPrice.toNumber() }),
          details: `${reason}. Affected ${updatedComponents.length} components, ${updatedProducts.length} products.`
        }
      });

      return {
        rawMaterial: {
          id: rawMaterial.id,
          name: rawMaterial.name,
          unit: rawMaterial.unit,
          oldPrice: oldPrice.toDecimalPlaces(2).toNumber(),
          newPrice: targetNewPrice.toDecimalPlaces(2).toNumber(),
          difference: diff.toDecimalPlaces(2).toNumber(),
          differencePct: diffPct.toDecimalPlaces(2).toNumber()
        },
        affectedComponents: updatedComponents,
        affectedProducts: updatedProducts
      };
    }, { maxWait: 10000, timeout: 30000 });
  }

  /**
   * Authoritative calculation for client-specific profitability metrics
   */
  static calculateClientPriceMetrics(sellingPrice, manufacturingCost) {
    const price = toDecimal(sellingPrice);
    const cost = toDecimal(manufacturingCost);
    const profit = price.minus(cost);
    const markup = cost.greaterThan(0) ? profit.dividedBy(cost).times(100) : new Decimal(0);
    const profitMargin = price.greaterThan(0) ? profit.dividedBy(price).times(100) : new Decimal(0);
    return { profit, markup, profitMargin };
  }

  /**
   * Authoritative calculation for sale revenue, totalCost, profit and profitMargin
   */
  static calculateSaleFinancials(quantity, sellingPrice, costAtSale) {
    const qty = toDecimal(quantity);
    const unitPrice = toDecimal(sellingPrice);
    const unitCost = toDecimal(costAtSale);
    const revenue = qty.times(unitPrice);
    const totalCost = qty.times(unitCost);
    const profit = revenue.minus(totalCost);
    const profitMargin = revenue.greaterThan(0) ? profit.dividedBy(revenue).times(100) : new Decimal(0);
    return { revenue, totalCost, profit, profitMargin };
  }

  /**
   * Resolve manufacturing cost effective at a given saleDate inside an active transaction
   */
  static async resolveHistoricalCostAtSale(tx, product, manufacturerId, saleDate, hasExplicitDate) {
    let lockedCostAtSale = toDecimal(product.manufacturingCost);
    if (!hasExplicitDate) return lockedCostAtSale;

    const productCreatedDay = new Date(product.createdAt.toISOString().slice(0, 10));
    const saleDay = new Date(saleDate.toISOString().slice(0, 10));
    if (saleDay < productCreatedDay) {
      const err = new Error('Sale date cannot precede product creation date');
      err.statusCode = 400;
      throw err;
    }

    const firstChangeAfterSale = await tx.costChangeHistory.findFirst({
      where: {
        productId: product.id,
        manufacturerId,
        changedAt: { gt: saleDate }
      },
      orderBy: { changedAt: 'asc' }
    });

    if (firstChangeAfterSale) {
      return toDecimal(firstChangeAfterSale.previousCost);
    }

    if (
      product.lastRecalculatedAt &&
      new Date(product.lastRecalculatedAt.toISOString().slice(0, 10)) > saleDay
    ) {
      const err = new Error('Historical manufacturing cost is unavailable for the requested backdated sale date');
      err.statusCode = 400;
      throw err;
    }

    return lockedCostAtSale;
  }

  /**
   * Build validated component material rows and total material cost
   */
  static buildComponentMaterialsData(materials, rmMap, componentId = null) {
    const calculatedMaterials = [];
    let totalMaterialCost = new Decimal(0);

    for (const item of materials) {
      const rm = rmMap.get(Number(item.rawMaterialId));
      if (!rm) {
        throw new ValidationError(`Raw material #${item.rawMaterialId} not found`);
      }
      const qty = parseDecimalInput(item.quantity, `quantity for '${rm.name}'`, {
        required: true,
        min: 0,
        allowZero: false
      });
      const unit = (item.unit || rm.unit).toLowerCase();
      const lineCost = this.calculateRawMaterialCost(qty, unit, toDecimal(rm.currentPrice), rm.unit);
      totalMaterialCost = totalMaterialCost.plus(lineCost);

      const row = {
        rawMaterialId: rm.id,
        quantity: qty,
        unit,
        cost: lineCost
      };
      if (componentId !== null) row.componentId = Number(componentId);
      calculatedMaterials.push(row);
    }

    return { calculatedMaterials, totalMaterialCost };
  }

  /**
   * Build validated product component rows, manufacturing cost breakdown, and pricing
   */
  static buildProductCostingData({
    components,
    compMap,
    directMaterials = [],
    rmMap = new Map(),
    packagingConfigs = [],
    manualPackagingCost = 0,
    labourCost = 0,
    machineCost = 0,
    manufacturingOverhead = 0,
    otherCost = 0,
    transportationCost = 0,
    wastagePct = 0,
    profitType = 'markup',
    profitPercentage = 0,
    givenSellingPrice = null,
    productId = null
  }) {
    let calculatedProductMatCost = new Decimal(0);
    const calculatedComponents = [];
    const calculatedDirectMaterials = [];

    for (const item of components) {
      const comp = compMap.get(Number(item.componentId));
      if (!comp) {
        throw new ValidationError(`Component #${item.componentId} not found`);
      }
      const qty = parseDecimalInput(item.quantity ?? 1, `quantity for '${comp.name}'`, {
        required: true,
        min: 0,
        allowZero: false
      });
      const lineCost = qty.times(toDecimal(comp.currentCost));
      calculatedProductMatCost = calculatedProductMatCost.plus(lineCost);

      const row = { componentId: comp.id, quantity: qty, cost: lineCost };
      if (productId !== null) row.productId = Number(productId);
      calculatedComponents.push(row);
    }

    for (const dm of (directMaterials || [])) {
      const mat = rmMap.get(Number(dm.rawMaterialId));
      if (!mat) {
        throw new ValidationError(`Raw material #${dm.rawMaterialId} not found`);
      }
      const qty = parseDecimalInput(dm.quantity, `quantity for '${mat.name}'`, {
        required: true,
        min: 0,
        allowZero: false
      });
      const unit = (dm.unit || mat.unit).trim();
      const lineCost = this.calculateRawMaterialCost(qty, unit, mat.currentPrice, mat.unit);
      calculatedProductMatCost = calculatedProductMatCost.plus(lineCost);

      const row = { rawMaterialId: mat.id, quantity: qty, unit, cost: lineCost };
      if (productId !== null) row.productId = Number(productId);
      calculatedDirectMaterials.push(row);
    }

    let packagingCost = parseDecimalInput(manualPackagingCost, 'packagingCost', { defaultValue: 0, min: 0 });
    if (packagingConfigs && packagingConfigs.length > 0) {
      packagingCost = this.calculatePackagingCostPerProduct(packagingConfigs);
    }

    const mfgResult = this.calculateManufacturingCost({
      materialCost: calculatedProductMatCost,
      labourCost: parseDecimalInput(labourCost, 'labourCost', { defaultValue: 0, min: 0 }),
      machineCost: parseDecimalInput(machineCost, 'machineCost', { defaultValue: 0, min: 0 }),
      manufacturingOverhead: parseDecimalInput(manufacturingOverhead, 'manufacturingOverhead', { defaultValue: 0, min: 0 }),
      otherCost: parseDecimalInput(otherCost, 'otherCost', { defaultValue: 0, min: 0 }),
      packagingCost,
      transportationCost: parseDecimalInput(transportationCost, 'transportationCost', { defaultValue: 0, min: 0 }),
      wastagePct: parseDecimalInput(wastagePct, 'wastagePct', { defaultValue: 0, min: 0, max: 100 })
    });

    const validProfitPct = parseDecimalInput(profitPercentage, 'profitPercentage', { defaultValue: 0, min: 0 });
    const parsedGivenPrice = parseDecimalInput(givenSellingPrice, 'givenSellingPrice', { required: false, min: 0 });

    const pricing = this.calculatePricing({
      cost: mfgResult.totalManufacturingCost,
      profitType,
      profitPercentage: validProfitPct,
      givenSellingPrice: parsedGivenPrice
    });

    return {
      calculatedComponents,
      calculatedDirectMaterials,
      mfgResult,
      pricing,
      validProfitPct,
      parsedGivenPrice
    };
  }

  /**
   * Simulate product cost and pricing without modifying the database
   */
  static simulateProductCost(product, overrides = {}) {
    const {
      rawMaterialPriceOverrides = {},
      componentQuantityOverrides = {},
      labourCost,
      machineCost,
      manufacturingOverhead,
      otherCost,
      packagingCost,
      transportationCost,
      wastagePct,
      profitType,
      profitPercentage,
      givenSellingPrice
    } = overrides;

    const currentCost = toDecimal(product.manufacturingCost).toNumber();
    const currentRecPrice = toDecimal(product.recommendedSellingPrice).toNumber();
    const currentSellingPrice = product.givenSellingPrice !== null && product.givenSellingPrice !== undefined
      ? toDecimal(product.givenSellingPrice).toNumber()
      : currentRecPrice;
    const currentProfit = currentSellingPrice - currentCost;
    const currentMargin = currentSellingPrice > 0 ? (currentProfit / currentSellingPrice) * 100 : 0;

    let simulatedMaterialCost = toDecimal(0);
    const simulatedComponentsBreakdown = [];

    for (const pc of product.components) {
      const comp = pc.component;
      const simQty = componentQuantityOverrides[comp.id] !== undefined
        ? parseDecimalInput(componentQuantityOverrides[comp.id], `componentQuantityOverrides[${comp.id}]`, { required: true, min: 0, allowZero: false })
        : toDecimal(pc.quantity);

      let simCompMatCost = toDecimal(0);
      for (const cm of comp.materials) {
        const rate = rawMaterialPriceOverrides[cm.rawMaterialId] !== undefined
          ? parseDecimalInput(rawMaterialPriceOverrides[cm.rawMaterialId], `rawMaterialPriceOverrides[${cm.rawMaterialId}]`, { required: true, min: 0 })
          : toDecimal(cm.rawMaterial.currentPrice);

        const lineCost = this.calculateRawMaterialCost(cm.quantity, cm.unit, rate, cm.rawMaterial.unit);
        simCompMatCost = simCompMatCost.plus(lineCost);
      }

      const simTotalCompCost = simCompMatCost.plus(toDecimal(comp.additionalCost));
      const simCompProductLineCost = simQty.times(simTotalCompCost);
      simulatedMaterialCost = simulatedMaterialCost.plus(simCompProductLineCost);

      simulatedComponentsBreakdown.push({
        componentId: comp.id,
        name: comp.name,
        baselineQuantity: toDecimal(pc.quantity).toNumber(),
        simulatedQuantity: simQty.toNumber(),
        baselineUnitCost: toDecimal(comp.currentCost).toNumber(),
        simulatedUnitCost: simTotalCompCost.toDecimalPlaces(2).toNumber(),
        simulatedTotalCost: simCompProductLineCost.toDecimalPlaces(2).toNumber()
      });
    }

    const simLabour = labourCost !== undefined ? parseDecimalInput(labourCost, 'labourCost', { required: true, min: 0 }) : toDecimal(product.labourCost);
    const simMachine = machineCost !== undefined ? parseDecimalInput(machineCost, 'machineCost', { required: true, min: 0 }) : toDecimal(product.machineCost);
    const simOverhead = manufacturingOverhead !== undefined ? parseDecimalInput(manufacturingOverhead, 'manufacturingOverhead', { required: true, min: 0 }) : toDecimal(product.manufacturingOverhead);
    const simOther = otherCost !== undefined ? parseDecimalInput(otherCost, 'otherCost', { required: true, min: 0 }) : toDecimal(product.otherCost);
    const simPackaging = packagingCost !== undefined
      ? parseDecimalInput(packagingCost, 'packagingCost', { required: true, min: 0 })
      : (product.packagingConfig?.length > 0
        ? this.calculatePackagingCostPerProduct(product.packagingConfig)
        : toDecimal(product.packagingCost));
    const simTransportation = transportationCost !== undefined ? parseDecimalInput(transportationCost, 'transportationCost', { required: true, min: 0 }) : toDecimal(product.transportationCost);
    const simWastagePct = wastagePct !== undefined ? parseDecimalInput(wastagePct, 'wastagePct', { required: true, min: 0, max: 100 }) : toDecimal(product.wastagePct);

    const mfgResult = this.calculateManufacturingCost({
      materialCost: simulatedMaterialCost,
      labourCost: simLabour,
      machineCost: simMachine,
      manufacturingOverhead: simOverhead,
      otherCost: simOther,
      packagingCost: simPackaging,
      transportationCost: simTransportation,
      wastagePct: simWastagePct
    });

    const simProfitType = profitType || product.profitType;
    const simProfitPct = profitPercentage !== undefined ? profitPercentage : toDecimal(product.profitPercentage).toNumber();
    const simGivenPrice = givenSellingPrice !== undefined ? givenSellingPrice : product.givenSellingPrice;

    const pricingResult = this.calculatePricing({
      cost: mfgResult.totalManufacturingCost,
      profitType: simProfitType,
      profitPercentage: simProfitPct,
      givenSellingPrice: simGivenPrice
    });

    const simCost = mfgResult.totalManufacturingCost.toNumber();
    const simRecPrice = pricingResult.sellingPrice.toNumber();
    const simSellPrice = simGivenPrice !== null && simGivenPrice !== undefined ? toDecimal(simGivenPrice).toNumber() : simRecPrice;
    const simProfit = simSellPrice - simCost;
    const simMargin = simSellPrice > 0 ? (simProfit / simSellPrice) * 100 : 0;
    const costDiff = simCost - currentCost;
    const costDiffPct = currentCost > 0 ? ((costDiff / currentCost) * 100) : 0;

    return {
      product: { id: product.id, name: product.name, sku: product.sku },
      baseline: {
        materialCost: toDecimal(product.materialCost).toNumber(),
        labourCost: toDecimal(product.labourCost).toNumber(),
        machineCost: toDecimal(product.machineCost).toNumber(),
        manufacturingOverhead: toDecimal(product.manufacturingOverhead).toNumber(),
        otherCost: toDecimal(product.otherCost).toNumber(),
        packagingCost: toDecimal(product.packagingCost).toNumber(),
        transportationCost: toDecimal(product.transportationCost).toNumber(),
        wastageCost: toDecimal(product.wastageCost).toNumber(),
        manufacturingCost: currentCost,
        recommendedSellingPrice: currentRecPrice,
        sellingPrice: currentSellingPrice,
        profit: Number(currentProfit.toFixed(2)),
        profitMargin: Number(currentMargin.toFixed(2))
      },
      simulated: {
        materialCost: mfgResult.materialCost.toNumber(),
        labourCost: mfgResult.labourCost.toNumber(),
        machineCost: mfgResult.machineCost.toNumber(),
        manufacturingOverhead: mfgResult.manufacturingOverhead.toNumber(),
        otherCost: mfgResult.otherCost.toNumber(),
        packagingCost: mfgResult.packagingCost.toNumber(),
        transportationCost: mfgResult.transportationCost.toNumber(),
        wastageCost: mfgResult.wastageCost.toNumber(),
        manufacturingCost: simCost,
        recommendedSellingPrice: simRecPrice,
        sellingPrice: simSellPrice,
        profit: Number(simProfit.toFixed(2)),
        profitMargin: Number(simMargin.toFixed(2)),
        components: simulatedComponentsBreakdown
      },
      delta: {
        costDifference: Number(costDiff.toFixed(2)),
        costDifferencePct: Number(costDiffPct.toFixed(2)),
        profitDifference: Number((simProfit - currentProfit).toFixed(2)),
        marginDifference: Number((simMargin - currentMargin).toFixed(2))
      }
    };
  }
}

module.exports = CostCalculationService;
