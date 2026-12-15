const prisma = require('../lib/prisma');
const SupplierService = require('../services/SupplierService');
const CostCalculationService = require('../lib/CostCalculationService');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput, sanitizeSortBy, ValidationError } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');
const { convertQuantity } = require('../utils/unitConversion');
const { toDecimal } = require('../utils/decimalUtils');

const ALLOWED_SORT_FIELDS = ['name', 'code', 'city', 'leadTimeDays', 'createdAt', 'updatedAt'];

// GET /api/suppliers
const getSuppliers = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { search, status = 'active', sortBy = 'name', sortOrder = 'asc' } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (status === 'active') where.isArchived = false;
    else if (status === 'archived') where.isArchived = true;

    if (search && String(search).trim()) {
      const term = String(search).trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { code: { contains: term, mode: 'insensitive' } },
        { companyName: { contains: term, mode: 'insensitive' } },
        { contactPerson: { contains: term, mode: 'insensitive' } },
        { city: { contains: term, mode: 'insensitive' } }
      ];
    }

    const safeSortBy = sanitizeSortBy(sortBy, ALLOWED_SORT_FIELDS, 'name');
    const dir = String(sortOrder).toLowerCase() === 'desc' ? 'desc' : 'asc';

    const [suppliers, totalRecords] = await Promise.all([
      prisma.supplier.findMany({
        where,
        orderBy: [{ [safeSortBy]: dir }, { id: 'asc' }],
        ...(isPaginated ? { skip, take } : {}),
        include: {
          _count: { select: { supplierMaterials: true } }
        }
      }),
      isPaginated ? prisma.supplier.count({ where }) : Promise.resolve(0)
    ]);

    const formatted = suppliers.map((s) => ({
      ...s,
      materialsCount: s._count.supplierMaterials
    }));

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }
    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

// GET /api/suppliers/:id
const getSupplierById = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const supplierId = parsePositiveInt(req.params.id, 'supplierId');

    const supplier = await prisma.supplier.findFirst({
      where: { id: supplierId, manufacturerId },
      include: {
        supplierMaterials: {
          include: {
            rawMaterial: { select: { id: true, name: true, category: true, unit: true, currentPrice: true } }
          },
          orderBy: { rawMaterial: { name: 'asc' } }
        },
        priceHistory: {
          orderBy: { changedAt: 'desc' },
          take: 50
        }
      }
    });

    if (!supplier) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    res.json(supplier);
  } catch (error) {
    next(error);
  }
};

// POST /api/suppliers
const createSupplier = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const {
      name, code, companyName, contactPerson, phone, email,
      address, city, state, country, postalCode, gstin, paymentTerms, leadTimeDays, notes
    } = req.body;

    if (!name || !String(name).trim() || !code || !String(code).trim()) {
      throw new ValidationError('Supplier name and code are required');
    }

    const parsedLeadTime = leadTimeDays !== undefined && leadTimeDays !== null && leadTimeDays !== ''
      ? Number(leadTimeDays)
      : 0;
    if (!Number.isInteger(parsedLeadTime) || parsedLeadTime < 0) {
      throw new ValidationError('leadTimeDays must be a non-negative integer');
    }

    const supplier = await prisma.$transaction(async (tx) => {
      const created = await tx.supplier.create({
        data: {
          manufacturerId,
          name: String(name).trim(),
          code: String(code).trim(),
          companyName: companyName || null,
          contactPerson: contactPerson || null,
          phone: phone || null,
          email: email ? String(email).trim().toLowerCase() : null,
          address: address || null,
          city: city || null,
          state: state || null,
          country: country || 'India',
          postalCode: postalCode || null,
          gstin: gstin ? String(gstin).trim().toUpperCase() : null,
          paymentTerms: paymentTerms || null,
          leadTimeDays: parsedLeadTime,
          notes: notes || null
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'CREATE',
          entity: 'Supplier',
          entityId: created.id,
          newValue: JSON.stringify({ name: created.name, code: created.code }),
          details: `Created supplier ${created.name} (${created.code})`
        }
      });

      return created;
    });

    res.status(201).json(supplier);
  } catch (error) {
    next(error);
  }
};

// PUT /api/suppliers/:id
const updateSupplier = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const supplierId = parsePositiveInt(req.params.id, 'supplierId');

    const existing = await prisma.supplier.findFirst({
      where: { id: supplierId, manufacturerId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    const {
      name, code, companyName, contactPerson, phone, email,
      address, city, state, country, postalCode, gstin, paymentTerms, leadTimeDays, notes
    } = req.body;

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.supplier.update({
        where: { id: supplierId },
        data: {
          name: name !== undefined ? String(name).trim() : existing.name,
          code: code !== undefined ? String(code).trim() : existing.code,
          companyName: companyName !== undefined ? companyName : existing.companyName,
          contactPerson: contactPerson !== undefined ? contactPerson : existing.contactPerson,
          phone: phone !== undefined ? phone : existing.phone,
          email: email !== undefined ? (email ? String(email).trim().toLowerCase() : null) : existing.email,
          address: address !== undefined ? address : existing.address,
          city: city !== undefined ? city : existing.city,
          state: state !== undefined ? state : existing.state,
          country: country !== undefined ? country : existing.country,
          postalCode: postalCode !== undefined ? postalCode : existing.postalCode,
          gstin: gstin !== undefined ? (gstin ? String(gstin).trim().toUpperCase() : null) : existing.gstin,
          paymentTerms: paymentTerms !== undefined ? paymentTerms : existing.paymentTerms,
          leadTimeDays: leadTimeDays !== undefined ? Number(leadTimeDays) : existing.leadTimeDays,
          notes: notes !== undefined ? notes : existing.notes
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'UPDATE',
          entity: 'Supplier',
          entityId: row.id,
          oldValue: JSON.stringify({ name: existing.name, code: existing.code }),
          newValue: JSON.stringify({ name: row.name, code: row.code }),
          details: `Updated supplier ${row.name}`
        }
      });

      return row;
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/suppliers/:id (Archive)
const archiveSupplier = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const supplierId = parsePositiveInt(req.params.id, 'supplierId');

    const existing = await prisma.supplier.findFirst({
      where: { id: supplierId, manufacturerId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.supplier.update({
        where: { id: supplierId },
        data: { isArchived: true, status: 'archived', archivedAt: new Date() }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'ARCHIVE',
          entity: 'Supplier',
          entityId: supplierId,
          details: `Archived supplier ${existing.name}`
        }
      });

      return row;
    });

    res.json({ message: 'Supplier archived successfully', supplier: updated });
  } catch (error) {
    next(error);
  }
};

// POST /api/suppliers/:id/materials
const upsertSupplierMaterial = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const supplierId = parsePositiveInt(req.params.id, 'supplierId');
    const rawMaterialId = parsePositiveInt(req.body.rawMaterialId, 'rawMaterialId');

    const [supplier, rawMaterial] = await Promise.all([
      prisma.supplier.findFirst({ where: { id: supplierId, manufacturerId } }),
      prisma.rawMaterial.findFirst({ where: { id: rawMaterialId, manufacturerId } })
    ]);

    if (!supplier) return res.status(404).json({ error: 'Supplier not found' });
    if (!rawMaterial) return res.status(404).json({ error: 'Raw material not found' });

    const quotedPrice = parseDecimalInput(req.body.quotedPrice, 'quotedPrice', { required: true, min: 0 });
    const moq = parseDecimalInput(req.body.moq ?? 1, 'moq', { required: false, min: 0.0001 });
    const orderIncrement = parseDecimalInput(req.body.orderIncrement ?? 1, 'orderIncrement', { required: false, min: 0.0001 });
    const transportCost = parseDecimalInput(req.body.transportCost ?? 0, 'transportCost', { required: false, min: 0 });
    const discountPct = parseDecimalInput(req.body.discountPct ?? 0, 'discountPct', { required: false, min: 0, max: 100 });
    const nonRecoverableTaxPct = parseDecimalInput(req.body.nonRecoverableTaxPct ?? 0, 'nonRecoverableTaxPct', { required: false, min: 0, max: 100 });
    const additionalCharges = parseDecimalInput(req.body.additionalCharges ?? 0, 'additionalCharges', { required: false, min: 0 });
    const unit = req.body.unit ? String(req.body.unit).trim() : rawMaterial.unit;

    // Validate unit compatibility against rawMaterial.unit
    convertQuantity(1, unit, rawMaterial.unit);

    const leadTimeDays = req.body.leadTimeDays !== undefined ? Number(req.body.leadTimeDays) : (supplier.leadTimeDays || 0);
    const effectiveDate = req.body.effectiveDate ? new Date(req.body.effectiveDate) : new Date();
    const expiryDate = req.body.expiryDate ? new Date(req.body.expiryDate) : null;

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.supplierMaterial.findUnique({
        where: { supplierId_rawMaterialId: { supplierId, rawMaterialId } }
      });

      const record = await tx.supplierMaterial.upsert({
        where: { supplierId_rawMaterialId: { supplierId, rawMaterialId } },
        create: {
          manufacturerId,
          supplierId,
          rawMaterialId,
          supplierMaterialCode: req.body.supplierMaterialCode || null,
          unit,
          quotedPrice,
          currency: req.body.currency || 'INR',
          moq,
          orderIncrement,
          leadTimeDays,
          transportCost,
          discountPct,
          nonRecoverableTaxPct,
          additionalCharges,
          paymentTerms: req.body.paymentTerms || supplier.paymentTerms || null,
          effectiveDate,
          expiryDate,
          isPreferred: Boolean(req.body.isPreferred),
          isAvailable: req.body.isAvailable !== undefined ? Boolean(req.body.isAvailable) : true
        },
        update: {
          supplierMaterialCode: req.body.supplierMaterialCode !== undefined ? req.body.supplierMaterialCode : existing?.supplierMaterialCode,
          unit,
          quotedPrice,
          currency: req.body.currency || existing?.currency || 'INR',
          moq,
          orderIncrement,
          leadTimeDays,
          transportCost,
          discountPct,
          nonRecoverableTaxPct,
          additionalCharges,
          paymentTerms: req.body.paymentTerms !== undefined ? req.body.paymentTerms : existing?.paymentTerms,
          effectiveDate,
          expiryDate,
          isPreferred: req.body.isPreferred !== undefined ? Boolean(req.body.isPreferred) : existing?.isPreferred,
          isAvailable: req.body.isAvailable !== undefined ? Boolean(req.body.isAvailable) : existing?.isAvailable
        }
      });

      const prevPrice = existing ? toDecimal(existing.quotedPrice) : toDecimal(0);
      if (!existing || !prevPrice.equals(quotedPrice)) {
        await tx.supplierPriceHistory.create({
          data: {
            manufacturerId,
            supplierId,
            rawMaterialId,
            supplierMaterialId: record.id,
            previousPrice: prevPrice,
            newPrice: quotedPrice,
            effectiveDate,
            changedByUserId: userId,
            reason: req.body.reason || (existing ? 'Supplier quote updated' : 'Initial supplier quote')
          }
        });
      }

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: existing ? 'UPDATE' : 'CREATE',
          entity: 'SupplierMaterial',
          entityId: record.id,
          oldValue: existing ? String(existing.quotedPrice) : null,
          newValue: String(quotedPrice),
          details: `Supplier ${supplier.name} quote for ${rawMaterial.name}: ${quotedPrice}/${unit}`
        }
      });

      return record;
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

// GET /api/suppliers/compare?rawMaterialId=1&quantity=100
const compareSuppliersForMaterial = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const rawMaterialId = parsePositiveInt(req.query.rawMaterialId, 'rawMaterialId');
    const quantity = parseDecimalInput(req.query.quantity ?? 100, 'quantity', { required: true, min: 0.0001 });

    const rawMaterial = await prisma.rawMaterial.findFirst({
      where: { id: rawMaterialId, manufacturerId }
    });
    if (!rawMaterial) {
      return res.status(404).json({ error: 'Raw material not found' });
    }

    const supplierMaterials = await prisma.supplierMaterial.findMany({
      where: { manufacturerId, rawMaterialId },
      include: {
        supplier: true
      }
    });

    const comparison = SupplierService.compareSuppliers(rawMaterial, supplierMaterials, quantity);

    res.json({
      rawMaterial: {
        id: rawMaterial.id,
        name: rawMaterial.name,
        unit: rawMaterial.unit,
        currentAuthoritativePrice: Number(toDecimal(rawMaterial.currentPrice).toFixed(4))
      },
      requestedQuantity: Number(quantity.toFixed(4)),
      suppliers: comparison
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/suppliers/propose-price
const proposeMaterialPriceFromSupplier = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const supplierMaterialId = parsePositiveInt(req.body.supplierMaterialId, 'supplierMaterialId');
    const quantity = parseDecimalInput(req.body.quantity ?? 100, 'quantity', { required: true, min: 0.0001 });

    const sm = await prisma.supplierMaterial.findFirst({
      where: { id: supplierMaterialId, manufacturerId },
      include: { supplier: true, rawMaterial: true }
    });
    if (!sm || sm.supplier.isArchived) {
      return res.status(404).json({ error: 'Active supplier material quote not found' });
    }

    const calc = SupplierService.calculateEffectiveProcurementCost({
      requestedQty: quantity,
      materialUnit: sm.rawMaterial.unit,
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

    const proposedPrice = req.body.useEffectiveCost === false
      ? Number(convertQuantity(1, sm.rawMaterial.unit, sm.unit).times(toDecimal(sm.quotedPrice)).toFixed(4))
      : calc.effectiveUnitCost;

    const policy = await prisma.approvalPolicy.findUnique({
      where: { manufacturerId_operationType: { manufacturerId, operationType: 'material_price' } }
    });

    if (policy?.requiresApproval) {
      const requestRow = await prisma.priceChangeRequest.create({
        data: {
          manufacturerId,
          requestType: 'material_price',
          status: 'pending',
          reason: req.body.reason || `Supplier ${sm.supplier.name} quote adoption`,
          payloadJson: {
            updates: [{ rawMaterialId: sm.rawMaterialId, newPrice: proposedPrice }],
            supplierMaterialId: sm.id
          },
          baselineSnapshotJson: {
            [sm.rawMaterialId]: Number(toDecimal(sm.rawMaterial.currentPrice).toFixed(4))
          },
          impactPreviewJson: {
            supplierName: sm.supplier.name,
            proposedPrice,
            effectiveCalculation: calc
          },
          requestedByUserId: userId
        }
      });
      return res.status(202).json({
        requiresApproval: true,
        priceChangeRequest: requestRow
      });
    }

    const result = await CostCalculationService.propagateRawMaterialPrice(
      sm.rawMaterialId,
      proposedPrice,
      userId,
      req.body.reason || `Applied supplier ${sm.supplier.name} effective cost`,
      manufacturerId
    );

    res.json({ requiresApproval: false, result });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  archiveSupplier,
  upsertSupplierMaterial,
  compareSuppliersForMaterial,
  proposeMaterialPriceFromSupplier
};
