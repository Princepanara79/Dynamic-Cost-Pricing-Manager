const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const QuotationTaxAndTierService = require('../services/QuotationTaxAndTierService');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput, ValidationError } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');
const { toDecimal } = require('../utils/decimalUtils');

// ==================== PRICING TIERS ====================

const getPricingTiers = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { productId, clientId } = req.query;
    const where = { manufacturerId };
    if (productId) where.productId = parsePositiveInt(productId, 'productId');
    if (clientId) where.clientId = parsePositiveInt(clientId, 'clientId');

    const tiers = await prisma.pricingTier.findMany({
      where,
      include: {
        product: { select: { id: true, name: true, sku: true } },
        client: { select: { id: true, name: true, code: true } }
      },
      orderBy: [{ productId: 'asc' }, { clientId: 'asc' }, { minQuantity: 'asc' }]
    });
    res.json(tiers);
  } catch (error) {
    next(error);
  }
};

const createPricingTier = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const productId = parsePositiveInt(req.body.productId, 'productId');
    const clientId = req.body.clientId ? parsePositiveInt(req.body.clientId, 'clientId') : null;
    const minQuantity = parseDecimalInput(req.body.minQuantity, 'minQuantity', { required: true, min: 0.0001 });
    const maxQuantity = req.body.maxQuantity !== undefined && req.body.maxQuantity !== null && req.body.maxQuantity !== ''
      ? parseDecimalInput(req.body.maxQuantity, 'maxQuantity', { min: 0.0001 })
      : null;

    if (maxQuantity && maxQuantity.lt(minQuantity)) {
      throw new ValidationError('maxQuantity cannot be less than minQuantity');
    }

    const unitPrice = req.body.unitPrice !== undefined && req.body.unitPrice !== null && req.body.unitPrice !== ''
      ? parseDecimalInput(req.body.unitPrice, 'unitPrice', { min: 0 })
      : null;
    const discountPct = req.body.discountPct !== undefined && req.body.discountPct !== null && req.body.discountPct !== ''
      ? parseDecimalInput(req.body.discountPct, 'discountPct', { min: 0, max: 100 })
      : null;
    if (unitPrice === null && discountPct === null) {
      throw new ValidationError('Either unitPrice or discountPct is required');
    }

    const [prod, client] = await Promise.all([
      prisma.product.findFirst({ where: { id: productId, manufacturerId } }),
      clientId ? prisma.client.findFirst({ where: { id: clientId, manufacturerId } }) : Promise.resolve(true)
    ]);
    if (!prod) return res.status(404).json({ error: 'Product not found' });
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Prevent overlapping active tiers for same (manufacturerId, productId, clientId)
    const existingTiers = await prisma.pricingTier.findMany({
      where: { manufacturerId, productId, clientId, isActive: true }
    });
    for (const t of existingTiers) {
      const tMin = toDecimal(t.minQuantity);
      const tMax = t.maxQuantity !== null ? toDecimal(t.maxQuantity) : null;
      const newMax = maxQuantity;
      const overlaps =
        (newMax === null || newMax.gte(tMin)) &&
        (tMax === null || minQuantity.lte(tMax));
      if (overlaps) {
        throw new ValidationError(`Tier quantity range overlaps with existing tier #${t.id} (${tMin}–${tMax ?? '∞'})`);
      }
    }

    const tier = await prisma.pricingTier.create({
      data: {
        manufacturerId,
        productId,
        clientId,
        minQuantity,
        maxQuantity,
        unitPrice,
        discountPct,
        effectiveDate: req.body.effectiveDate ? new Date(req.body.effectiveDate) : null,
        expiryDate: req.body.expiryDate ? new Date(req.body.expiryDate) : null,
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : true
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'CREATE',
        entity: 'PricingTier',
        entityId: tier.id,
        details: `Created pricing tier for product #${productId} (minQty=${minQuantity})`
      }
    });

    res.status(201).json(tier);
  } catch (error) {
    next(error);
  }
};

const deletePricingTier = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'tierId');
    const existing = await prisma.pricingTier.findFirst({ where: { id, manufacturerId } });
    if (!existing) return res.status(404).json({ error: 'Pricing tier not found' });
    await prisma.pricingTier.delete({ where: { id } });
    res.json({ message: 'Pricing tier deleted' });
  } catch (error) {
    next(error);
  }
};

const resolvePricePreview = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const productId = parsePositiveInt(req.query.productId, 'productId');
    const clientId = req.query.clientId ? parsePositiveInt(req.query.clientId, 'clientId') : null;
    const quantity = parseDecimalInput(req.query.quantity ?? 1, 'quantity', { required: true, min: 0.0001 });

    const product = await prisma.product.findFirst({ where: { id: productId, manufacturerId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const resolved = await QuotationTaxAndTierService.resolveUnitPriceForOrder(prisma, {
      manufacturerId,
      product,
      clientId,
      quantity
    });

    res.json({
      unitPrice: Number(resolved.unitPrice.toFixed(4)),
      appliedTierId: resolved.appliedTierId,
      source: resolved.source
    });
  } catch (error) {
    next(error);
  }
};

// ==================== TAX CONFIGURATION ====================

const getTaxConfig = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const mfg = await prisma.manufacturer.findUnique({
      where: { id: manufacturerId },
      select: {
        gstRegistered: true,
        gstin: true,
        state: true,
        stateCode: true,
        defaultTaxRate: true,
        taxInclusive: true
      }
    });
    res.json(mfg);
  } catch (error) {
    next(error);
  }
};

const updateTaxConfig = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { gstRegistered, gstin, state, stateCode, defaultTaxRate, taxInclusive } = req.body;
    const rate = defaultTaxRate !== undefined
      ? parseDecimalInput(defaultTaxRate, 'defaultTaxRate', { min: 0, max: 100 })
      : undefined;

    const updated = await prisma.manufacturer.update({
      where: { id: manufacturerId },
      data: {
        ...(gstRegistered !== undefined ? { gstRegistered: Boolean(gstRegistered) } : {}),
        ...(gstin !== undefined ? { gstin: gstin ? String(gstin).trim().toUpperCase() : null } : {}),
        ...(state !== undefined ? { state: state || null } : {}),
        ...(stateCode !== undefined ? { stateCode: stateCode || null } : {}),
        ...(rate !== undefined ? { defaultTaxRate: rate } : {}),
        ...(taxInclusive !== undefined ? { taxInclusive: Boolean(taxInclusive) } : {})
      },
      select: {
        gstRegistered: true, gstin: true, state: true, stateCode: true, defaultTaxRate: true, taxInclusive: true
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'UPDATE',
        entity: 'TaxConfiguration',
        entityId: manufacturerId,
        newValue: JSON.stringify(updated),
        details: 'Updated manufacturer GST/tax configuration'
      }
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

// ==================== QUOTATIONS ====================

const getQuotations = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { status, clientId, search } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (status && status !== 'all') where.status = status;
    if (clientId) where.clientId = parsePositiveInt(clientId, 'clientId');
    if (search && String(search).trim()) {
      const term = String(search).trim();
      where.OR = [
        { quotationNumber: { contains: term, mode: 'insensitive' } },
        { client: { name: { contains: term, mode: 'insensitive' } } }
      ];
    }

    const [rows, totalRecords] = await Promise.all([
      prisma.quotation.findMany({
        where,
        include: {
          client: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true } }
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.quotation.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const getQuotationById = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'quotationId');
    const q = await prisma.quotation.findFirst({
      where: { id, manufacturerId },
      include: {
        manufacturer: true,
        client: true,
        items: true
      }
    });
    if (!q) return res.status(404).json({ error: 'Quotation not found' });
    res.json(q);
  } catch (error) {
    next(error);
  }
};

const createQuotation = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const clientId = parsePositiveInt(req.body.clientId, 'clientId');
    const itemsInput = req.body.items;
    if (!Array.isArray(itemsInput) || itemsInput.length === 0) {
      throw new ValidationError('At least one quotation line item is required');
    }

    const quotation = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const [mfg, client] = await Promise.all([
        tx.manufacturer.findUnique({ where: { id: manufacturerId } }),
        tx.client.findFirst({ where: { id: clientId, manufacturerId, isArchived: false } })
      ]);
      if (!client) throw new ValidationError('Active client not found');

      const nextSeq = (mfg.quotationSeq || 0) + 1;
      await tx.manufacturer.update({
        where: { id: manufacturerId },
        data: { quotationSeq: nextSeq }
      });

      const year = new Date().getFullYear();
      const quotationNumber = `${mfg.quotationPrefix || 'QT'}-${year}-${String(nextSeq).padStart(4, '0')}`;
      const isTaxInclusive = req.body.isTaxInclusive !== undefined ? Boolean(req.body.isTaxInclusive) : Boolean(mfg.taxInclusive);
      const placeOfSupply = req.body.placeOfSupply || client.placeOfSupply || client.shippingState || client.billingState || mfg.state || '';

      let subtotal = new Decimal(0);
      let discountTotal = new Decimal(0);
      let taxableTotal = new Decimal(0);
      let cgstTotal = new Decimal(0);
      let sgstTotal = new Decimal(0);
      let utgstTotal = new Decimal(0);
      let igstTotal = new Decimal(0);
      let taxTotal = new Decimal(0);
      let grandTotal = new Decimal(0);
      let internalCostTotal = new Decimal(0);

      const lineRows = [];
      for (const line of itemsInput) {
        const productId = parsePositiveInt(line.productId, 'productId');
        const product = await tx.product.findFirst({
          where: { id: productId, manufacturerId, isArchived: false }
        });
        if (!product) throw new ValidationError(`Product #${productId} not found`);

        const qty = parseDecimalInput(line.quantity, 'quantity', { required: true, min: 0.0001 });
        const resolved = await QuotationTaxAndTierService.resolveUnitPriceForOrder(tx, {
          manufacturerId,
          product,
          clientId,
          quantity: qty
        });

        const unitPrice = line.unitPrice !== undefined && line.unitPrice !== null && line.unitPrice !== ''
          ? parseDecimalInput(line.unitPrice, 'unitPrice', { min: 0 })
          : resolved.unitPrice;
        const discountPct = line.discountPct !== undefined ? Number(line.discountPct) : 0;
        const taxRate = line.taxRate !== undefined && line.taxRate !== null && line.taxRate !== ''
          ? Number(line.taxRate)
          : (product.taxRate !== null ? Number(product.taxRate) : Number(mfg.defaultTaxRate || 0));

        const taxCalc = QuotationTaxAndTierService.calculateLineTax({
          quantity: qty,
          unitPrice,
          discountPct,
          taxRate,
          isTaxExempt: product.isTaxExempt,
          isTaxInclusive,
          manufacturerState: mfg.state || '',
          placeOfSupply
        });

        const internalUnitCost = toDecimal(product.manufacturingCost);
        internalCostTotal = internalCostTotal.plus(internalUnitCost.times(qty));
        subtotal = subtotal.plus(taxCalc.gross);
        discountTotal = discountTotal.plus(taxCalc.discountAmount);
        taxableTotal = taxableTotal.plus(taxCalc.taxableAmount);
        cgstTotal = cgstTotal.plus(taxCalc.cgstAmount);
        sgstTotal = sgstTotal.plus(taxCalc.sgstAmount);
        utgstTotal = utgstTotal.plus(taxCalc.utgstAmount);
        igstTotal = igstTotal.plus(taxCalc.igstAmount);
        taxTotal = taxTotal.plus(taxCalc.taxAmount);
        grandTotal = grandTotal.plus(taxCalc.lineTotal);

        lineRows.push({
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          hsnCode: product.hsnCode || null,
          description: line.description || product.description || null,
          unit: line.unit || 'unit',
          quantity: qty,
          unitPrice,
          discountPct,
          discountAmount: taxCalc.discountAmount,
          taxableAmount: taxCalc.taxableAmount,
          taxRate: taxCalc.taxRate,
          cgstAmount: taxCalc.cgstAmount,
          sgstAmount: taxCalc.sgstAmount,
          utgstAmount: taxCalc.utgstAmount,
          igstAmount: taxCalc.igstAmount,
          taxAmount: taxCalc.taxAmount,
          lineTotal: taxCalc.lineTotal,
          internalUnitCost,
          appliedTierId: resolved.appliedTierId
        });
      }

      const validUntil = req.body.validUntil
        ? new Date(req.body.validUntil)
        : new Date(Date.now() + 30 * 86400000);

      const created = await tx.quotation.create({
        data: {
          manufacturerId,
          quotationNumber,
          revision: req.body.revision || 1,
          parentQuotationId: req.body.parentQuotationId || null,
          clientId,
          status: 'draft',
          quotationDate: req.body.quotationDate ? new Date(req.body.quotationDate) : new Date(),
          validUntil,
          deliveryTerms: req.body.deliveryTerms || null,
          paymentTerms: req.body.paymentTerms || null,
          notes: req.body.notes || null,
          termsAndConditions: req.body.termsAndConditions || null,
          isTaxInclusive,
          placeOfSupply: placeOfSupply || null,
          subtotal,
          discountTotal,
          taxableTotal,
          cgstTotal,
          sgstTotal,
          utgstTotal,
          igstTotal,
          taxTotal,
          grandTotal,
          internalCostTotal,
          createdByUserId: userId,
          items: { create: lineRows }
        },
        include: { client: true, items: true }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'CREATE',
          entity: 'Quotation',
          entityId: created.id,
          details: `Created quotation ${created.quotationNumber} (Grand Total: ₹${Number(grandTotal).toFixed(2)})`
        }
      });

      return created;
    });

    res.status(201).json(quotation);
  } catch (error) {
    next(error);
  }
};

const updateQuotationStatus = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'quotationId');
    const { status } = req.body;

    const q = await prisma.quotation.findFirst({ where: { id, manufacturerId } });
    if (!q) return res.status(404).json({ error: 'Quotation not found' });

    const allowedTransitions = {
      draft: ['issued', 'cancelled'],
      issued: ['accepted', 'rejected', 'expired', 'revised', 'cancelled'],
      accepted: ['cancelled'],
      rejected: ['revised'],
      expired: ['revised'],
      revised: [],
      cancelled: []
    };

    if (!allowedTransitions[q.status]?.includes(status)) {
      return res.status(409).json({ error: `Invalid transition from '${q.status}' to '${status}'` });
    }

    const updated = await prisma.quotation.update({
      where: { id },
      data: {
        status,
        ...(status === 'issued' && !q.issuedAt ? { issuedAt: new Date() } : {})
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'QUOTATION_STATUS',
        entity: 'Quotation',
        entityId: id,
        oldValue: q.status,
        newValue: status,
        details: `Quotation ${q.quotationNumber} status: ${q.status} -> ${status}`
      }
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

const downloadQuotationPdf = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'quotationId');
    const q = await prisma.quotation.findFirst({
      where: { id, manufacturerId },
      include: { manufacturer: true, client: true, items: true }
    });
    if (!q) return res.status(404).json({ error: 'Quotation not found' });

    const pdfBuf = await QuotationTaxAndTierService.generateQuotationPdfBuffer(q);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${q.quotationNumber}-rev${q.revision}.pdf"`);
    res.send(pdfBuf);
  } catch (error) {
    next(error);
  }
};

const convertQuotationToSales = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'quotationId');

    const result = await prisma.$transaction(async (tx) => {
      await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

      const q = await tx.quotation.findFirst({
        where: { id, manufacturerId },
        include: { items: true }
      });
      if (!q) throw new ValidationError('Quotation not found');
      if (q.status !== 'accepted') {
        const err = new Error('Only accepted quotations can be converted to sales');
        err.statusCode = 409;
        throw err;
      }
      if (Array.isArray(q.convertedSaleIds) && q.convertedSaleIds.length > 0) {
        const err = new Error('Quotation has already been converted to sales');
        err.statusCode = 409;
        throw err;
      }

      const saleDate = req.body.date ? new Date(req.body.date) : new Date();
      const createdSales = [];

      for (const item of q.items) {
        const product = await tx.product.findFirst({
          where: { id: item.productId, manufacturerId }
        });
        if (!product) throw new ValidationError(`Product #${item.productId} not found`);

        const costAtSale = await CostCalculationService.resolveHistoricalCostAtSale(
          tx,
          product,
          manufacturerId,
          saleDate,
          Boolean(req.body.date)
        );

        const qty = toDecimal(item.quantity);
        // Revenue excludes collected GST (taxableAmount / qty = effective net unit selling price)
        const netUnitPrice = qty.gt(0) ? toDecimal(item.taxableAmount).dividedBy(qty) : toDecimal(item.unitPrice);
        const financials = CostCalculationService.calculateSaleFinancials(qty, netUnitPrice, costAtSale);

        const sale = await tx.sale.create({
          data: {
            manufacturerId,
            date: saleDate,
            clientId: q.clientId,
            productId: item.productId,
            quantity: qty,
            sellingPrice: netUnitPrice,
            costAtSale,
            revenue: financials.revenue,
            totalCost: financials.totalCost,
            profit: financials.profit,
            profitMargin: financials.profitMargin,
            taxableAmount: item.taxableAmount,
            taxRate: item.taxRate,
            cgstAmount: item.cgstAmount,
            sgstAmount: item.sgstAmount,
            utgstAmount: item.utgstAmount,
            igstAmount: item.igstAmount,
            totalTaxAmount: item.taxAmount,
            grandTotal: item.lineTotal,
            quotationId: q.id,
            appliedTierId: item.appliedTierId,
            notes: `Converted from quotation ${q.quotationNumber}`,
            userId
          }
        });
        createdSales.push(sale);
      }

      await tx.quotation.update({
        where: { id: q.id },
        data: { convertedSaleIds: createdSales.map((s) => s.id) }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'QUOTATION_CONVERT',
          entity: 'Quotation',
          entityId: q.id,
          newValue: JSON.stringify(createdSales.map((s) => s.id)),
          details: `Converted quotation ${q.quotationNumber} into ${createdSales.length} sale(s)`
        }
      });

      return createdSales;
    });

    res.status(201).json({ sales: result });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getPricingTiers,
  createPricingTier,
  deletePricingTier,
  resolvePricePreview,
  getTaxConfig,
  updateTaxConfig,
  getQuotations,
  getQuotationById,
  createQuotation,
  updateQuotationStatus,
  downloadQuotationPdf,
  convertQuotationToSales
};
