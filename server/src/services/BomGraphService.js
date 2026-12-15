const { Decimal } = require('decimal.js');
const { Prisma } = require('@prisma/client');
const prisma = require('../lib/prisma');
const { toDecimal } = require('../utils/decimalUtils');
const { convertQuantity } = require('../utils/unitConversion');
const { ValidationError, parseDecimalInput, parsePositiveInt } = require('../utils/validation');

const MAX_BOM_DEPTH = 25;
const MAX_BOM_NODES = 1000;

class BomGraphService {
  /**
   * Calculate authoritative component cost including direct materials,
   * child subcomponents, labour, machinery, overhead, additionalCost, and wastagePct.
   */
  static calculateComponentBreakdown({
    materialRows = [],
    subComponentRows = [],
    additionalCost = 0,
    labourCost = 0,
    machineryCost = 0,
    overheadCost = 0,
    wastagePct = 0
  }) {
    let directMaterialCost = new Decimal(0);
    for (const m of materialRows) {
      directMaterialCost = directMaterialCost.plus(toDecimal(m.cost));
    }

    let subComponentCost = new Decimal(0);
    for (const s of subComponentRows) {
      subComponentCost = subComponentCost.plus(toDecimal(s.cost));
    }

    const addDec = toDecimal(additionalCost);
    const labDec = toDecimal(labourCost);
    const machDec = toDecimal(machineryCost);
    const ovhDec = toDecimal(overheadCost);
    const wasPct = toDecimal(wastagePct);

    const baseCost = directMaterialCost
      .plus(subComponentCost)
      .plus(addDec)
      .plus(labDec)
      .plus(machDec)
      .plus(ovhDec);

    const wastageCost = wasPct.gt(0) ? baseCost.times(wasPct).dividedBy(100) : new Decimal(0);
    const totalCost = baseCost.plus(wastageCost);

    return {
      directMaterialCost,
      subComponentCost,
      additionalCost: addDec,
      labourCost: labDec,
      machineryCost: machDec,
      overheadCost: ovhDec,
      wastagePct: wasPct,
      wastageCost,
      totalCost
    };
  }

  /**
   * Validate subComponent inputs and ensure no self-reference, duplicate child,
   * cross-tenant reference, or cycle is created. Must be called inside a locked transaction.
   */
  static async validateAndBuildSubComponentsInTx(tx, manufacturerId, parentComponentId, subComponents = []) {
    if (!Array.isArray(subComponents) || subComponents.length === 0) {
      return [];
    }

    const seenChildIds = new Set();
    const parsedItems = [];
    for (const item of subComponents) {
      const childId = parsePositiveInt(item.childComponentId, 'childComponentId');
      if (parentComponentId && childId === Number(parentComponentId)) {
        throw new ValidationError('Self-referencing component dependency is not allowed (A -> A)');
      }
      if (seenChildIds.has(childId)) {
        throw new ValidationError(`Duplicate child component #${childId} in BOM`);
      }
      seenChildIds.add(childId);

      const qty = parseDecimalInput(item.quantity, `quantity for subcomponent #${childId}`, {
        required: true,
        min: 0,
        allowZero: false
      });
      const lineWastagePct = parseDecimalInput(item.wastagePct ?? 0, `wastagePct for subcomponent #${childId}`, {
        defaultValue: 0,
        min: 0,
        max: 100
      });
      parsedItems.push({
        childComponentId: childId,
        quantity: qty,
        unit: (item.unit || 'unit').trim() || 'unit',
        wastagePct: lineWastagePct
      });
    }

    const childIds = parsedItems.map((i) => i.childComponentId);
    const childRows = await tx.component.findMany({
      where: { id: { in: childIds }, manufacturerId, isArchived: false },
      select: { id: true, name: true, currentCost: true }
    });
    if (childRows.length !== childIds.length) {
      throw new ValidationError('One or more child components not found, archived, or belong to another manufacturer');
    }
    const childMap = new Map(childRows.map((c) => [c.id, c]));

    // Iterative BFS downward from childIds to detect cycles (if parentComponentId is reachable) & depth limits
    const allEdges = await tx.componentDependency.findMany({
      where: { manufacturerId },
      select: { parentComponentId: true, childComponentId: true }
    });
    const adj = new Map();
    for (const e of allEdges) {
      if (!adj.has(e.parentComponentId)) adj.set(e.parentComponentId, []);
      adj.get(e.parentComponentId).push(e.childComponentId);
    }

    const visited = new Set();
    let frontier = childIds.map((id) => ({ id, depth: 1 }));
    while (frontier.length > 0) {
      const nextFrontier = [];
      for (const node of frontier) {
        if (parentComponentId && node.id === Number(parentComponentId)) {
          const cname = childMap.get(node.id)?.name || `#${node.id}`;
          throw new ValidationError(`Circular component dependency detected involving '${cname}'`);
        }
        if (node.depth > MAX_BOM_DEPTH) {
          throw new ValidationError(`BOM hierarchy exceeds maximum supported depth of ${MAX_BOM_DEPTH} levels`);
        }
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        if (visited.size > MAX_BOM_NODES) {
          throw new ValidationError(`BOM dependency graph exceeds maximum ${MAX_BOM_NODES} nodes`);
        }
        const children = adj.get(node.id) || [];
        for (const cId of children) {
          if (parentComponentId && cId === Number(parentComponentId)) {
            throw new ValidationError(`Circular component dependency detected: component #${parentComponentId} cannot depend on itself transitively`);
          }
          if (!visited.has(cId)) {
            nextFrontier.push({ id: cId, depth: node.depth + 1 });
          }
        }
      }
      frontier = nextFrontier;
    }

    return parsedItems.map((item) => {
      const child = childMap.get(item.childComponentId);
      const lineBase = item.quantity.times(toDecimal(child.currentCost));
      const lineCost = item.wastagePct.gt(0)
        ? lineBase.times(new Decimal(1).plus(item.wastagePct.dividedBy(100)))
        : lineBase;
      return {
        manufacturerId,
        childComponentId: item.childComponentId,
        quantity: item.quantity,
        unit: item.unit,
        wastagePct: item.wastagePct,
        cost: lineCost
      };
    });
  }

  /**
   * Iteratively discover all ancestor components starting from seedComponentIds,
   * topologically sort them (children before parents), and recalculate each node once.
   */
  static async recalculateComponentsTopoInTx(tx, manufacturerId, seedComponentIds, materialPriceOverrides = new Map()) {
    if (!seedComponentIds || seedComponentIds.length === 0) {
      return { affectedComponentIds: [], updatedComponents: [], freshComponentCostMap: new Map() };
    }

    const allEdges = await tx.componentDependency.findMany({
      where: { manufacturerId },
      select: { id: true, parentComponentId: true, childComponentId: true, quantity: true, wastagePct: true }
    });

    const parentAdj = new Map(); // childId -> [parentId]
    const childAdj = new Map(); // parentId -> [childId]
    for (const e of allEdges) {
      if (!parentAdj.has(e.childComponentId)) parentAdj.set(e.childComponentId, []);
      parentAdj.get(e.childComponentId).push(e.parentComponentId);
      if (!childAdj.has(e.parentComponentId)) childAdj.set(e.parentComponentId, []);
      childAdj.get(e.parentComponentId).push(e.childComponentId);
    }

    // Iterative upward BFS to collect all affected components (seeds + ancestors)
    const affectedSet = new Set(seedComponentIds.map(Number));
    let frontier = [...affectedSet];
    let depth = 0;
    while (frontier.length > 0) {
      depth++;
      if (depth > MAX_BOM_DEPTH) {
        throw new ValidationError(`BOM propagation depth exceeds maximum ${MAX_BOM_DEPTH} levels`);
      }
      const nextFrontier = [];
      for (const cid of frontier) {
        const parents = parentAdj.get(cid) || [];
        for (const pid of parents) {
          if (!affectedSet.has(pid)) {
            affectedSet.add(pid);
            if (affectedSet.size > MAX_BOM_NODES) {
              throw new ValidationError(`BOM propagation node count exceeds maximum ${MAX_BOM_NODES}`);
            }
            nextFrontier.push(pid);
          }
        }
      }
      frontier = nextFrontier;
    }

    // Kahn's topological sort on induced subgraph of affectedSet (child -> parent)
    const inDegree = new Map();
    for (const id of affectedSet) inDegree.set(id, 0);
    for (const id of affectedSet) {
      const children = childAdj.get(id) || [];
      for (const cId of children) {
        if (affectedSet.has(cId)) {
          inDegree.set(id, (inDegree.get(id) || 0) + 1);
        }
      }
    }

    const queue = [];
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) queue.push(id);
    }

    const topoOrder = [];
    while (queue.length > 0) {
      const curr = queue.shift();
      topoOrder.push(curr);
      for (const pid of parentAdj.get(curr) || []) {
        if (affectedSet.has(pid)) {
          const nextDeg = inDegree.get(pid) - 1;
          inDegree.set(pid, nextDeg);
          if (nextDeg === 0) queue.push(pid);
        }
      }
    }

    if (topoOrder.length !== affectedSet.size) {
      throw new ValidationError('Cycle detected in component dependency graph during propagation');
    }

    // Fetch all affected components + direct materials + subcomponent edges in 1 batched query
    const comps = await tx.component.findMany({
      where: { id: { in: topoOrder }, manufacturerId },
      include: {
        materials: { include: { rawMaterial: true } },
        subComponents: true
      }
    });
    const compMap = new Map(comps.map((c) => [c.id, c]));

    const freshComponentCostMap = new Map();
    const cmUpdates = [];
    const depUpdates = [];
    const compUpdates = [];
    const updatedComponents = [];

    for (const compId of topoOrder) {
      const comp = compMap.get(compId);
      if (!comp) continue;

      const oldCompCost = toDecimal(comp.currentCost);
      const materialRows = [];
      for (const cm of comp.materials) {
        const rate = materialPriceOverrides.has(cm.rawMaterialId)
          ? toDecimal(materialPriceOverrides.get(cm.rawMaterialId))
          : toDecimal(cm.rawMaterial.currentPrice);
        const qtyInRmUnit = convertQuantity(cm.quantity, cm.unit, cm.rawMaterial.unit);
        const lineCost = qtyInRmUnit.times(rate);
        cmUpdates.push({ id: cm.id, cost: lineCost.toFixed(4) });
        materialRows.push({ cost: lineCost });
      }

      const subComponentRows = [];
      for (const dep of comp.subComponents) {
        const childCost = freshComponentCostMap.has(dep.childComponentId)
          ? freshComponentCostMap.get(dep.childComponentId)
          : toDecimal((await tx.component.findUnique({ where: { id: dep.childComponentId }, select: { currentCost: true } }))?.currentCost || 0);
        const lineBase = toDecimal(dep.quantity).times(childCost);
        const wPct = toDecimal(dep.wastagePct);
        const lineCost = wPct.gt(0) ? lineBase.times(new Decimal(1).plus(wPct.dividedBy(100))) : lineBase;
        depUpdates.push({ id: dep.id, cost: lineCost.toFixed(4) });
        subComponentRows.push({ cost: lineCost });
      }

      const breakdown = this.calculateComponentBreakdown({
        materialRows,
        subComponentRows,
        additionalCost: comp.additionalCost,
        labourCost: comp.labourCost,
        machineryCost: comp.machineryCost,
        overheadCost: comp.overheadCost,
        wastagePct: comp.wastagePct
      });

      freshComponentCostMap.set(comp.id, breakdown.totalCost);
      compUpdates.push({
        id: comp.id,
        previousCost: oldCompCost.toFixed(4),
        currentCost: breakdown.totalCost.toFixed(4)
      });
      updatedComponents.push({
        id: comp.id,
        name: comp.name,
        oldCost: oldCompCost.toDecimalPlaces(2).toNumber(),
        newCost: breakdown.totalCost.toDecimalPlaces(2).toNumber()
      });
    }

    const runChunks = async (rows, fn) => {
      for (let i = 0; i < rows.length; i += 500) {
        await fn(rows.slice(i, i + 500));
      }
    };

    if (cmUpdates.length > 0) {
      await runChunks(cmUpdates, async (chunk) => {
        const values = Prisma.join(chunk.map((r) => Prisma.sql`(${r.id}::int, ${r.cost}::numeric)`));
        await tx.$executeRaw`UPDATE component_materials AS cm SET cost = v.cost FROM (VALUES ${values}) AS v(id, cost) WHERE cm.id = v.id`;
      });
    }
    if (depUpdates.length > 0) {
      await runChunks(depUpdates, async (chunk) => {
        const values = Prisma.join(chunk.map((r) => Prisma.sql`(${r.id}::int, ${r.cost}::numeric)`));
        await tx.$executeRaw`UPDATE component_dependencies AS cd SET cost = v.cost FROM (VALUES ${values}) AS v(id, cost) WHERE cd.id = v.id`;
      });
    }
    if (compUpdates.length > 0) {
      await runChunks(compUpdates, async (chunk) => {
        const values = Prisma.join(chunk.map((r) => Prisma.sql`(${r.id}::int, ${r.previousCost}::numeric, ${r.currentCost}::numeric)`));
        await tx.$executeRaw`UPDATE components AS c SET "previousCost" = v."previousCost", "currentCost" = v."currentCost", "updatedAt" = NOW() FROM (VALUES ${values}) AS v(id, "previousCost", "currentCost") WHERE c.id = v.id`;
      });
    }

    return {
      affectedComponentIds: topoOrder,
      updatedComponents,
      freshComponentCostMap
    };
  }

  /**
   * Build recursive expandable BOM tree + flattened raw material rollup for a component or product.
   */
  static async getComponentBomTree(manufacturerId, componentId) {
    const allComps = await prisma.component.findMany({
      where: { manufacturerId },
      include: {
        materials: { include: { rawMaterial: true } },
        subComponents: true,
        productComponents: { include: { product: { select: { id: true, name: true, sku: true, isArchived: true } } } }
      }
    });
    const compMap = new Map(allComps.map((c) => [c.id, c]));
    const root = compMap.get(Number(componentId));
    if (!root) return null;

    const rawRollup = new Map();
    const buildNode = (compId, multiplier = new Decimal(1), depth = 0, ancestors = new Set()) => {
      if (depth > MAX_BOM_DEPTH || ancestors.has(compId)) return null;
      const c = compMap.get(compId);
      if (!c) return null;
      const nextAnc = new Set(ancestors);
      nextAnc.add(compId);

      const materials = c.materials.map((m) => {
        const reqQty = toDecimal(m.quantity).times(multiplier);
        const key = `${m.rawMaterialId}:${m.unit}`;
        const prev = rawRollup.get(key) || {
          rawMaterialId: m.rawMaterialId,
          name: m.rawMaterial.name,
          unit: m.unit,
          totalQuantity: new Decimal(0),
          currentPrice: toDecimal(m.rawMaterial.currentPrice).toNumber()
        };
        prev.totalQuantity = prev.totalQuantity.plus(reqQty);
        rawRollup.set(key, prev);

        return {
          rawMaterialId: m.rawMaterialId,
          name: m.rawMaterial.name,
          quantity: toDecimal(m.quantity).toNumber(),
          unit: m.unit,
          cost: toDecimal(m.cost).toNumber()
        };
      });

      const subComponents = c.subComponents.map((dep) => ({
        childComponentId: dep.childComponentId,
        quantity: toDecimal(dep.quantity).toNumber(),
        unit: dep.unit,
        wastagePct: toDecimal(dep.wastagePct).toNumber(),
        cost: toDecimal(dep.cost).toNumber(),
        node: buildNode(dep.childComponentId, multiplier.times(toDecimal(dep.quantity)), depth + 1, nextAnc)
      }));

      return {
        id: c.id,
        name: c.name,
        depth,
        currentCost: toDecimal(c.currentCost).toNumber(),
        additionalCost: toDecimal(c.additionalCost).toNumber(),
        labourCost: toDecimal(c.labourCost).toNumber(),
        machineryCost: toDecimal(c.machineryCost).toNumber(),
        overheadCost: toDecimal(c.overheadCost).toNumber(),
        wastagePct: toDecimal(c.wastagePct).toNumber(),
        materials,
        subComponents
      };
    };

    const tree = buildNode(root.id);
    const whereUsedComponents = allComps
      .filter((c) => c.subComponents.some((s) => s.childComponentId === root.id))
      .map((c) => ({ id: c.id, name: c.name }));
    const whereUsedProducts = root.productComponents
      .filter((pc) => !pc.product.isArchived)
      .map((pc) => ({ id: pc.product.id, name: pc.product.name, sku: pc.product.sku, quantity: toDecimal(pc.quantity).toNumber() }));

    return {
      tree,
      materialRequirements: [...rawRollup.values()].map((r) => ({
        ...r,
        totalQuantity: Number(r.totalQuantity.toFixed(4))
      })),
      whereUsed: {
        components: whereUsedComponents,
        products: whereUsedProducts
      }
    };
  }
}

module.exports = BomGraphService;
