const { Decimal } = require('decimal.js');
const prisma = require('./prisma');
const {
  toDecimal,
  add,
  subtract,
  multiply,
  divide,
  calculatePercentageChange
} = require('../utils/decimalUtils');
const { calculateMaterialCost } = require('../utils/unitConversion');
const { ValidationError } = require('../utils/validation');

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
  static async findAffectedProducts(componentIds = [], manufacturerId, db = prisma) {
    if (componentIds.length === 0) return [];
    return db.product.findMany({
      where: {
        isArchived: false,
        manufacturerId,
        components: {
          some: {
            componentId: { in: componentIds.map(Number) }
          }
        }
      },
      include: {
        components: {
          include: {
            component: {
              include: {
                materials: {
                  include: {
                    rawMaterial: true
                  }
                }
              }
            }
          }
        },
        packagingConfig: true,
        clientPrices: {
          include: {
            client: true
          }
        }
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
   * Recalculate all active products using any of componentIds inside an active transaction
   */
  static async recalculateAffectedProductsInsideTx(tx, componentIds, manufacturerId, now, reason, triggerMaterialId = null) {
    const affectedProducts = await this.findAffectedProducts(componentIds, manufacturerId, tx);
    const updatedProducts = [];

    for (const prod of affectedProducts) {
      const oldMfgCost = toDecimal(prod.manufacturingCost);
      const oldRecPrice = toDecimal(prod.recommendedSellingPrice);

      let newProdMatCost = new Decimal(0);
      for (const pc of prod.components) {
        const freshComp = await tx.component.findFirst({
          where: { id: pc.componentId, manufacturerId }
        });
        const compCost = toDecimal(freshComp.currentCost);
        const lineCost = toDecimal(pc.quantity).times(compCost);

        await tx.productComponent.update({
          where: { id: pc.id },
          data: { cost: lineCost }
        });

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

      await tx.product.update({
        where: { id: prod.id },
        data: {
          materialCost: mfgResult.materialCost,
          wastageCost: mfgResult.wastageCost,
          packagingCost: mfgResult.packagingCost,
          manufacturingCost: newMfgCost,
          previousManufacturingCost: oldMfgCost,
          recommendedSellingPrice: newRecPrice,
          lastRecalculatedAt: now,
          updatedAt: now
        }
      });

      await tx.costChangeHistory.create({
        data: {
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
        }
      });

      await this.syncClientProductPricesInsideTx(tx, prod.id, newMfgCost, manufacturerId, now);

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

      // 2. Find and recalculate affected components inside transaction
      const affectedComponents = await this.findAffectedComponents(materialId, manufacturerId, tx);
      const updatedComponents = [];

      for (const comp of affectedComponents) {
        const oldCompCost = toDecimal(comp.currentCost);

        let newCompMatCost = new Decimal(0);
        for (const cm of comp.materials) {
          const rate = cm.rawMaterialId === materialId
            ? targetNewPrice
            : toDecimal(cm.rawMaterial.currentPrice);
          const lineCost = this.calculateRawMaterialCost(cm.quantity, cm.unit, rate, cm.rawMaterial.unit);

          await tx.componentMaterial.update({
            where: { id: cm.id },
            data: { cost: lineCost }
          });

          newCompMatCost = newCompMatCost.plus(lineCost);
        }

        const newTotalCompCost = newCompMatCost.plus(toDecimal(comp.additionalCost));

        await tx.component.update({
          where: { id: comp.id },
          data: {
            previousCost: oldCompCost,
            currentCost: newTotalCompCost,
            updatedAt: now
          }
        });

        updatedComponents.push({
          id: comp.id,
          name: comp.name,
          oldCost: oldCompCost.toDecimalPlaces(2).toNumber(),
          newCost: newTotalCompCost.toDecimalPlaces(2).toNumber()
        });
      }

      // 3. Find and recalculate affected products inside transaction
      const componentIds = affectedComponents.map(c => c.id);
      const updatedProducts = await this.recalculateAffectedProductsInsideTx(
        tx,
        componentIds,
        manufacturerId,
        now,
        reason,
        materialId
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
}

module.exports = CostCalculationService;
