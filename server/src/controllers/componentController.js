const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, sanitizeSortBy, parseDecimalInput } = require('../utils/validation');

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
        { name: { contains: search } },
        { description: { contains: search } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_COMPONENT_SORT_FIELDS, 'name');

    const components = await prisma.component.findMany({
      where,
      orderBy: { [safeSortBy]: sortOrder.toLowerCase() === 'desc' ? 'desc' : 'asc' },
      include: {
        materials: {
          include: {
            rawMaterial: true
          }
        },
        _count: {
          select: { productComponents: true }
        }
      }
    });

    const formatted = components.map(c => {
      const materialCount = c.materials.length;
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        additionalCost: toDecimal(c.additionalCost).toNumber(),
        currentCost: toDecimal(c.currentCost).toNumber(),
        previousCost: c.previousCost ? toDecimal(c.previousCost).toNumber() : null,
        status: c.status,
        isArchived: c.isArchived,
        updatedAt: c.updatedAt,
        materialsCount: materialCount,
        productsCount: c._count.productComponents,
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
        }))
      };
    });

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
    const { name, description, additionalCost = 0, materials = [] } = req.body;

    if (!name || name.trim() === '') {
      return res.status(400).json({ error: 'Component name is required' });
    }

    if (!materials || materials.length === 0) {
      return res.status(400).json({ error: 'At least one raw material is required for the component BOM' });
    }

    // Fetch raw materials to verify rates AND tenant ownership
    const rawMaterialIds = [...new Set(materials.map(m => Number(m.rawMaterialId)))];
    const rawMaterialsList = await prisma.rawMaterial.findMany({
      where: { id: { in: rawMaterialIds }, manufacturerId }
    });

    if (rawMaterialsList.length !== rawMaterialIds.length) {
      return res.status(403).json({ error: 'One or more raw materials do not exist or belong to another manufacturer.' });
    }

    const rmMap = new Map(rawMaterialsList.map(r => [r.id, r]));
    const calculatedMaterials = [];
    let totalMaterialCost = toDecimal(0);

    for (const item of materials) {
      const rm = rmMap.get(Number(item.rawMaterialId));
      if (!rm) {
        return res.status(400).json({ error: `Raw material #${item.rawMaterialId} not found` });
      }

      const qty = parseDecimalInput(item.quantity, `quantity for '${rm.name}'`, { required: true, min: 0, allowZero: false });

      const unit = (item.unit || rm.unit).toLowerCase();
      const lineCost = CostCalculationService.calculateRawMaterialCost(
        qty,
        unit,
        toDecimal(rm.currentPrice),
        rm.unit
      );

      totalMaterialCost = totalMaterialCost.plus(lineCost);
      calculatedMaterials.push({
        rawMaterialId: rm.id,
        quantity: qty,
        unit: unit,
        cost: lineCost
      });
    }

    const addCost = parseDecimalInput(additionalCost, 'additionalCost', { defaultValue: 0, min: 0 });
    const totalComponentCost = totalMaterialCost.plus(addCost);

    const component = await prisma.component.create({
      data: {
        manufacturerId,
        name,
        description,
        additionalCost: addCost,
        currentCost: totalComponentCost,
        materials: {
          create: calculatedMaterials
        }
      },
      include: {
        materials: {
          include: { rawMaterial: true }
        }
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'CREATE',
        entity: 'Component',
        entityId: component.id,
        details: `Created component '${name}' with total cost ₹${totalComponentCost.toFixed(2)}`
      }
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
    const { name, description, additionalCost = 0, materials = [] } = req.body;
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

      if (!materials || materials.length === 0) {
        const err = new Error('At least one raw material is required for the component BOM');
        err.statusCode = 400;
        throw err;
      }

      const addCost = parseDecimalInput(additionalCost, 'additionalCost', { defaultValue: 0, min: 0 });
      const rawMaterialIds = [...new Set(materials.map(m => parsePositiveInt(m.rawMaterialId, 'rawMaterialId')))];

      // Verify raw materials ownership inside locked transaction
      const rawMaterialsList = await tx.rawMaterial.findMany({
        where: { id: { in: rawMaterialIds }, manufacturerId }
      });

      if (rawMaterialsList.length !== rawMaterialIds.length) {
        const err = new Error('One or more raw materials do not exist or belong to another manufacturer.');
        err.statusCode = 403;
        throw err;
      }

      const rmMap = new Map(rawMaterialsList.map(r => [r.id, r]));
      const calculatedMaterials = [];
      let totalMaterialCost = toDecimal(0);

      for (const item of materials) {
        const rm = rmMap.get(Number(item.rawMaterialId));
        const qty = parseDecimalInput(item.quantity, `quantity for '${rm.name}'`, { required: true, min: 0, allowZero: false });

        const unit = (item.unit || rm.unit).toLowerCase();
        const lineCost = CostCalculationService.calculateRawMaterialCost(
          qty,
          unit,
          toDecimal(rm.currentPrice),
          rm.unit
        );

        totalMaterialCost = totalMaterialCost.plus(lineCost);
        calculatedMaterials.push({
          componentId: id,
          rawMaterialId: rm.id,
          quantity: qty,
          unit: unit,
          cost: lineCost
        });
      }

      const totalComponentCost = totalMaterialCost.plus(addCost);
      const oldCost = toDecimal(existing.currentCost);

      await tx.componentMaterial.deleteMany({
        where: { componentId: id }
      });

      await tx.componentMaterial.createMany({
        data: calculatedMaterials
      });

      await tx.component.update({
        where: { id },
        data: {
          name: name || existing.name,
          description: description !== undefined ? description : existing.description,
          additionalCost: addCost,
          currentCost: totalComponentCost,
          previousCost: oldCost,
          updatedAt: now
        }
      });

      if (!totalComponentCost.equals(oldCost)) {
        const reason = `Component '${name || existing.name}' cost updated from ₹${oldCost.toFixed(2)} to ₹${totalComponentCost.toFixed(2)}`;
        await CostCalculationService.recalculateAffectedProductsInsideTx(
          tx,
          [id],
          manufacturerId,
          now,
          reason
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
      include: { materials: true }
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
        currentCost: source.currentCost,
        materials: {
          create: source.materials.map(m => ({
            rawMaterialId: m.rawMaterialId,
            quantity: m.quantity,
            unit: m.unit,
            cost: m.cost
          }))
        }
      },
      include: {
        materials: { include: { rawMaterial: true } }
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
        _count: { select: { productComponents: true } }
      }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Component not found or access denied' });
    }

    if (existing._count.productComponents > 0) {
      const archived = await prisma.component.update({
        where: { id: compId },
        data: { isArchived: true, status: 'archived', archivedAt: new Date() }
      });
      return res.json({
        message: `Component is used in ${existing._count.productComponents} products and has been archived.`,
        archived: true,
        component: archived
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.componentMaterial.deleteMany({ where: { componentId: compId } });
      await tx.component.delete({ where: { id: compId } });
    });

    res.json({ message: 'Component deleted successfully', deleted: true });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getComponents,
  getComponentById,
  createComponent,
  updateComponent,
  duplicateComponent,
  deleteComponent
};
