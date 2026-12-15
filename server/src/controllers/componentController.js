const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const BomGraphService = require('../services/BomGraphService');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, sanitizeSortBy, parseDecimalInput } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

const ALLOWED_COMPONENT_SORT_FIELDS = ['name', 'currentCost', 'additionalCost', 'createdAt', 'updatedAt'];

// GET /api/components
const getComponents = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { search, status = 'active', sortBy = 'name', sortOrder = 'asc' } = req.query;

    const where = { manufacturerId };
    if (status === 'active') {
      where.isArchived = false;
    } else if (status === 'archived') {
      where.isArchived = true;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_COMPONENT_SORT_FIELDS, 'name');
    const dir = sortOrder.toLowerCase() === 'desc' ? 'desc' : 'asc';
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const [components, totalRecords] = await Promise.all([
      prisma.component.findMany({
        where,
        orderBy: [{ [safeSortBy]: dir }, { id: 'asc' }],
        ...(isPaginated ? { skip, take } : {}),
        include: {
          materials: {
            include: {
              rawMaterial: { select: { id: true, name: true, category: true, currentPrice: true, unit: true } }
            }
          },
          subComponents: {
            include: {
              childComponent: { select: { id: true, name: true, currentCost: true } }
            }
          },
          _count: {
            select: { productComponents: true, usedInComponents: true }
          }
        }
      }),
      isPaginated ? prisma.component.count({ where }) : Promise.resolve(0)
    ]);

    const formatted = components.map(c => {
      const materialCount = c.materials.length;
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        additionalCost: toDecimal(c.additionalCost).toNumber(),
        labourCost: toDecimal(c.labourCost).toNumber(),
        machineryCost: toDecimal(c.machineryCost).toNumber(),
        overheadCost: toDecimal(c.overheadCost).toNumber(),
        wastagePct: toDecimal(c.wastagePct).toNumber(),
        currentCost: toDecimal(c.currentCost).toNumber(),
        previousCost: c.previousCost ? toDecimal(c.previousCost).toNumber() : null,
        status: c.status,
        isArchived: c.isArchived,
        updatedAt: c.updatedAt,
        materialsCount: materialCount,
        subComponentsCount: c.subComponents.length,
        productsCount: c._count.productComponents,
        usedInComponentsCount: c._count.usedInComponents,
        materials: c.materials.map(m => ({
          id: m.id,
          rawMaterialId: m.rawMaterialId,
          name: m.rawMaterial.name,
          category: m.rawMaterial.category,
          quantity: toDecimal(m.quantity).toNumber(),
          unit: m.unit,
          rate: toDecimal(m.rawMaterial.currentPrice).toNumber(),
          materialUnit: m.rawMaterial.unit,
          cost: toDecimal(m.cost).toNumber()
        })),
        subComponents: c.subComponents.map(s => ({
          id: s.id,
          childComponentId: s.childComponentId,
          name: s.childComponent.name,
          quantity: toDecimal(s.quantity).toNumber(),
          unit: s.unit,
          wastagePct: toDecimal(s.wastagePct).toNumber(),
          unitCost: toDecimal(s.childComponent.currentCost).toNumber(),
          cost: toDecimal(s.cost).toNumber()
        }))
      };
    });

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }

    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

// GET /api/components/:id
const getComponentById = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'componentId');
    const component = await prisma.component.findFirst({
      where: { id, manufacturerId },
      include: {
        materials: {
          include: {
            rawMaterial: true
          }
        },
        productComponents: {
          include: {
            product: true
          }
        }
      }
    });

    if (!component) {
      return res.status(404).json({ error: 'Component not found or access denied' });
    }

    res.json({
      id: component.id,
      name: component.name,
      description: component.description,
      additionalCost: toDecimal(component.additionalCost).toNumber(),
      currentCost: toDecimal(component.currentCost).toNumber(),
      previousCost: component.previousCost ? toDecimal(component.previousCost).toNumber() : null,
      status: component.status,
      isArchived: component.isArchived,
      updatedAt: component.updatedAt,
      materials: component.materials.map(m => ({
        id: m.id,
        rawMaterialId: m.rawMaterialId,
        rawMaterialName: m.rawMaterial.name,
        category: m.rawMaterial.category,
        quantity: toDecimal(m.quantity).toNumber(),
        unit: m.unit,
        rate: toDecimal(m.rawMaterial.currentPrice).toNumber(),
        materialUnit: m.rawMaterial.unit,
        cost: toDecimal(m.cost).toNumber()
      })),
      products: component.productComponents.map(pc => ({
        id: pc.product.id,
        name: pc.product.name,
        sku: pc.product.sku,
        quantityUsed: toDecimal(pc.quantity).toNumber(),
        manufacturingCost: toDecimal(pc.product.manufacturingCost).toNumber(),
        recommendedSellingPrice: toDecimal(pc.product.recommendedSellingPrice).toNumber()
      }))
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/components
const createComponent = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const {
      name,
      description,
      additionalCost = 0,
      labourCost = 0,
      machineryCost = 0,
      overheadCost = 0,
      wastagePct = 0,
      materials = [],
      subComponents = []
    } = req.body;

    if (!name || name.trim() === '') {
      return res.status(400).json({ error: 'Component name is required' });
    }

    if ((!materials || materials.length === 0) && (!subComponents || subComponents.length === 0)) {
      return res.status(400).json({ error: 'At least one raw material or subcomponent is required for the component BOM' });
    }

    const addCost = parseDecimalInput(additionalCost, 'additionalCost', { defaultValue: 0, min: 0 });
    const labCost = parseDecimalInput(labourCost, 'labourCost', { defaultValue: 0, min: 0 });
    const machCost = parseDecimalInput(machineryCost, 'machineryCost', { defaultValue: 0, min: 0 });
    const ovhCost = parseDecimalInput(overheadCost, 'overheadCost', { defaultValue: 0, min: 0 });
    const wastPct = parseDecimalInput(wastagePct, 'wastagePct', { defaultValue: 0, min: 0, max: 100 });

    const component = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      let calculatedMaterials = [];
      if (materials.length > 0) {
        const rawMaterialIds = [...new Set(materials.map(m => parsePositiveInt(m.rawMaterialId, 'rawMaterialId')))];
        const rawMaterialsList = await tx.rawMaterial.findMany({
          where: { id: { in: rawMaterialIds }, manufacturerId }
        });
        if (rawMaterialsList.length !== rawMaterialIds.length) {
          const err = new Error('One or more raw materials do not exist or belong to another manufacturer.');
          err.statusCode = 403;
          throw err;
        }
        const rmMap = new Map(rawMaterialsList.map(r => [r.id, r]));
        ({ calculatedMaterials } = CostCalculationService.buildComponentMaterialsData(materials, rmMap));
      }

      const calculatedSubs = await BomGraphService.validateAndBuildSubComponentsInTx(tx, manufacturerId, null, subComponents);
      const breakdown = BomGraphService.calculateComponentBreakdown({
        materialRows: calculatedMaterials,
        subComponentRows: calculatedSubs,
        additionalCost: addCost,
        labourCost: labCost,
        machineryCost: machCost,
        overheadCost: ovhCost,
        wastagePct: wastPct
      });

      const created = await tx.component.create({
        data: {
          manufacturerId,
          name: name.trim(),
          description,
          additionalCost: addCost,
          labourCost: labCost,
          machineryCost: machCost,
          overheadCost: ovhCost,
          wastagePct: wastPct,
          currentCost: breakdown.totalCost,
          ...(calculatedMaterials.length > 0 ? { materials: { create: calculatedMaterials } } : {}),
          ...(calculatedSubs.length > 0 ? { subComponents: { create: calculatedSubs } } : {})
        },
        include: {
          materials: { include: { rawMaterial: true } },
          subComponents: { include: { childComponent: true } }
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'CREATE',
          entity: 'Component',
          entityId: created.id,
          details: `Created component '${created.name}' with total cost ₹${breakdown.totalCost.toFixed(2)}`
        }
      });

      return created;
    });

    res.status(201).json(component);
  } catch (error) {
    next(error);
  }
};

// PUT /api/components/:id
const updateComponent = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'componentId');
    const {
      name,
      description,
      additionalCost = 0,
      labourCost = 0,
      machineryCost = 0,
      overheadCost = 0,
      wastagePct = 0,
      materials = [],
      subComponents = []
    } = req.body;
    const now = new Date();

    const updated = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const existing = await tx.component.findFirst({
        where: { id, manufacturerId }
      });

      if (!existing) {
        const err = new Error('Component not found or access denied');
        err.statusCode = 404;
        throw err;
      }

      if ((!materials || materials.length === 0) && (!subComponents || subComponents.length === 0)) {
        const err = new Error('At least one raw material or subcomponent is required for the component BOM');
        err.statusCode = 400;
        throw err;
      }

      const addCost = parseDecimalInput(additionalCost, 'additionalCost', { defaultValue: 0, min: 0 });
      const labCost = parseDecimalInput(labourCost, 'labourCost', { defaultValue: 0, min: 0 });
      const machCost = parseDecimalInput(machineryCost, 'machineryCost', { defaultValue: 0, min: 0 });
      const ovhCost = parseDecimalInput(overheadCost, 'overheadCost', { defaultValue: 0, min: 0 });
      const wastPct = parseDecimalInput(wastagePct, 'wastagePct', { defaultValue: 0, min: 0, max: 100 });

      let calculatedMaterials = [];
      if (materials.length > 0) {
        const rawMaterialIds = [...new Set(materials.map(m => parsePositiveInt(m.rawMaterialId, 'rawMaterialId')))];
        const rawMaterialsList = await tx.rawMaterial.findMany({
          where: { id: { in: rawMaterialIds }, manufacturerId }
        });
        if (rawMaterialsList.length !== rawMaterialIds.length) {
          const err = new Error('One or more raw materials do not exist or belong to another manufacturer.');
          err.statusCode = 403;
          throw err;
        }
        const rmMap = new Map(rawMaterialsList.map(r => [r.id, r]));
        ({ calculatedMaterials } = CostCalculationService.buildComponentMaterialsData(materials, rmMap, id));
      }

      const calculatedSubs = await BomGraphService.validateAndBuildSubComponentsInTx(tx, manufacturerId, id, subComponents);
      const breakdown = BomGraphService.calculateComponentBreakdown({
        materialRows: calculatedMaterials,
        subComponentRows: calculatedSubs,
        additionalCost: addCost,
        labourCost: labCost,
        machineryCost: machCost,
        overheadCost: ovhCost,
        wastagePct: wastPct
      });

      const totalComponentCost = breakdown.totalCost;
      const oldCost = toDecimal(existing.currentCost);

      await tx.componentMaterial.deleteMany({ where: { componentId: id } });
      if (calculatedMaterials.length > 0) {
        await tx.componentMaterial.createMany({ data: calculatedMaterials });
      }

      await tx.componentDependency.deleteMany({ where: { parentComponentId: id } });
      if (calculatedSubs.length > 0) {
        await tx.componentDependency.createMany({
          data: calculatedSubs.map((s) => ({ ...s, parentComponentId: id }))
        });
      }

      await tx.component.update({
        where: { id },
        data: {
          name: name || existing.name,
          description: description !== undefined ? description : existing.description,
          additionalCost: addCost,
          labourCost: labCost,
          machineryCost: machCost,
          overheadCost: ovhCost,
          wastagePct: wastPct,
          currentCost: totalComponentCost,
          previousCost: oldCost,
          updatedAt: now
        }
      });

      if (!totalComponentCost.equals(oldCost)) {
        const reason = `Component '${name || existing.name}' cost updated from ₹${oldCost.toFixed(2)} to ₹${totalComponentCost.toFixed(2)}`;
        const topoRes = await BomGraphService.recalculateComponentsTopoInTx(tx, manufacturerId, [id]);
        await CostCalculationService.recalculateAffectedProductsInsideTx(
          tx,
          topoRes.affectedComponentIds,
          manufacturerId,
          now,
          reason,
          null,
          topoRes.freshComponentCostMap
        );
      }

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'UPDATE',
          entity: 'Component',
          entityId: id,
          details: `Updated component '${name || existing.name}' (cost: ₹${totalComponentCost.toFixed(2)})`
        }
      });

      return tx.component.findFirst({
        where: { id, manufacturerId },
        include: {
          materials: { include: { rawMaterial: true } }
        }
      });
    }, { maxWait: 10000, timeout: 30000 });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

// POST /api/components/:id/duplicate
const duplicateComponent = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { id } = req.params;
    const source = await prisma.component.findFirst({
      where: { id: Number(id), manufacturerId },
      include: { materials: true, subComponents: true }
    });

    if (!source) {
      return res.status(404).json({ error: 'Component not found or access denied' });
    }

    const duplicated = await prisma.component.create({
      data: {
        manufacturerId,
        name: `${source.name} (Copy)`,
        description: source.description,
        additionalCost: source.additionalCost,
        labourCost: source.labourCost,
        machineryCost: source.machineryCost,
        overheadCost: source.overheadCost,
        wastagePct: source.wastagePct,
        currentCost: source.currentCost,
        materials: {
          create: source.materials.map(m => ({
            rawMaterialId: m.rawMaterialId,
            quantity: m.quantity,
            unit: m.unit,
            cost: m.cost
          }))
        },
        ...(source.subComponents.length > 0 ? {
          subComponents: {
            create: source.subComponents.map(s => ({
              manufacturerId,
              childComponentId: s.childComponentId,
              quantity: s.quantity,
              unit: s.unit,
              wastagePct: s.wastagePct,
              cost: s.cost
            }))
          }
        } : {})
      },
      include: {
        materials: { include: { rawMaterial: true } },
        subComponents: { include: { childComponent: true } }
      }
    });

    res.status(201).json(duplicated);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/components/:id
const deleteComponent = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const compId = parsePositiveInt(req.params.id, 'componentId');

    const existing = await prisma.component.findFirst({
      where: { id: compId, manufacturerId },
      include: {
        _count: { select: { productComponents: true, usedInComponents: true } }
      }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Component not found or access denied' });
    }

    if (existing._count.productComponents > 0 || existing._count.usedInComponents > 0) {
      const archived = await prisma.component.update({
        where: { id: compId },
        data: { isArchived: true, status: 'archived', archivedAt: new Date() }
      });
      return res.json({
        message: `Component is used in ${existing._count.productComponents} products and ${existing._count.usedInComponents} assemblies and has been archived.`,
        archived: true,
        component: archived
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.componentDependency.deleteMany({ where: { parentComponentId: compId } });
      await tx.componentMaterial.deleteMany({ where: { componentId: compId } });
      await tx.component.delete({ where: { id: compId } });
    });

    res.json({ message: 'Component deleted successfully', deleted: true });
  } catch (error) {
    next(error);
  }
};

// GET /api/components/:id/bom-tree
const getComponentBomTree = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'componentId');
    const result = await BomGraphService.getComponentBomTree(manufacturerId, id);
    if (!result) {
      return res.status(404).json({ error: 'Component not found or access denied' });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getComponents,
  getComponentById,
  getComponentBomTree,
  createComponent,
  updateComponent,
  duplicateComponent,
  deleteComponent
};
