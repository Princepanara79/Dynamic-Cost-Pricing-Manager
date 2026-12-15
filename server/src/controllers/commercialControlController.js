const prisma = require('../lib/prisma');
const BulkPricingAndControlService = require('../services/BulkPricingAndControlService');
const AlertService = require('../services/AlertService');
const ImportExportService = require('../services/ImportExportService');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput, ValidationError } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');
const { toDecimal } = require('../utils/decimalUtils');

// ==================== BULK MATERIAL PRICING ====================

const previewBulkPricing = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const preview = await BulkPricingAndControlService.previewBulkPriceUpdates(manufacturerId, req.body.updates);
    res.json(preview);
  } catch (error) {
    next(error);
  }
};

const applyBulkPricing = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { updates, reason = 'Bulk raw material price update' } = req.body;

    const policy = await prisma.approvalPolicy.findUnique({
      where: { manufacturerId_operationType: { manufacturerId, operationType: 'bulk_material_price' } }
    });

    if (policy?.requiresApproval) {
      const preview = await BulkPricingAndControlService.previewBulkPriceUpdates(manufacturerId, updates);
      const reqRow = await prisma.priceChangeRequest.create({
        data: {
          manufacturerId,
          requestType: 'bulk_material_price',
          status: 'pending',
          reason,
          payloadJson: { updates },
          baselineSnapshotJson: preview.baselineSnapshot,
          impactPreviewJson: preview,
          requestedByUserId: userId
        }
      });
      return res.status(202).json({ requiresApproval: true, priceChangeRequest: reqRow });
    }

    const result = await BulkPricingAndControlService.applyBulkMaterialPriceUpdates(
      manufacturerId,
      userId,
      updates,
      reason
    );
    res.json({ requiresApproval: false, result });
  } catch (error) {
    next(error);
  }
};

// ==================== APPROVAL POLICIES & REQUESTS ====================

const getApprovalPolicies = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const [policies, mfg] = await Promise.all([
      prisma.approvalPolicy.findMany({ where: { manufacturerId } }),
      prisma.manufacturer.findUnique({ where: { id: manufacturerId }, select: { allowSelfApproval: true } })
    ]);
    res.json({ allowSelfApproval: Boolean(mfg?.allowSelfApproval), policies });
  } catch (error) {
    next(error);
  }
};

const upsertApprovalPolicy = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { operationType, requiresApproval, minChangePct, allowSelfApproval } = req.body;

    if (allowSelfApproval !== undefined) {
      await prisma.manufacturer.update({
        where: { id: manufacturerId },
        data: { allowSelfApproval: Boolean(allowSelfApproval) }
      });
    }

    let policy = null;
    if (operationType) {
      policy = await prisma.approvalPolicy.upsert({
        where: { manufacturerId_operationType: { manufacturerId, operationType } },
        create: {
          manufacturerId,
          operationType,
          requiresApproval: Boolean(requiresApproval),
          minChangePct: minChangePct !== undefined && minChangePct !== null
            ? parseDecimalInput(minChangePct, 'minChangePct', { min: 0 })
            : null
        },
        update: {
          requiresApproval: Boolean(requiresApproval),
          minChangePct: minChangePct !== undefined && minChangePct !== null
            ? parseDecimalInput(minChangePct, 'minChangePct', { min: 0 })
            : null
        }
      });
    }

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'UPDATE',
        entity: 'ApprovalPolicy',
        entityId: policy?.id || manufacturerId,
        newValue: JSON.stringify(req.body),
        details: `Updated approval policy ${operationType || 'settings'}`
      }
    });

    res.json({ policy });
  } catch (error) {
    next(error);
  }
};

const listPriceChangeRequests = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { status } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (status && status !== 'all') where.status = status;

    const [rows, totalRecords] = await Promise.all([
      prisma.priceChangeRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.priceChangeRequest.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const createPriceChangeRequest = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { requestType = 'bulk_material_price', updates, reason } = req.body;
    const preview = await BulkPricingAndControlService.previewBulkPriceUpdates(manufacturerId, updates);

    const reqRow = await prisma.priceChangeRequest.create({
      data: {
        manufacturerId,
        requestType,
        status: 'pending',
        reason: reason || 'Submitted for price approval',
        payloadJson: { updates },
        baselineSnapshotJson: preview.baselineSnapshot,
        impactPreviewJson: preview,
        requestedByUserId: userId
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'CREATE',
        entity: 'PriceChangeRequest',
        entityId: reqRow.id,
        details: `Created price change request #${reqRow.id}`
      }
    });

    res.status(201).json(reqRow);
  } catch (error) {
    next(error);
  }
};

const approveAndApplyRequest = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const requestId = parsePositiveInt(req.params.id, 'requestId');

    const [reqRow, mfg] = await Promise.all([
      prisma.priceChangeRequest.findFirst({ where: { id: requestId, manufacturerId } }),
      prisma.manufacturer.findUnique({ where: { id: manufacturerId }, select: { allowSelfApproval: true } })
    ]);

    if (!reqRow) return res.status(404).json({ error: 'Price change request not found' });
    if (reqRow.status !== 'pending') {
      return res.status(409).json({ error: `Cannot approve request in status '${reqRow.status}'` });
    }
    if (reqRow.requestedByUserId === userId && !mfg?.allowSelfApproval) {
      return res.status(403).json({ error: 'Self-approval is disabled by manufacturer policy' });
    }

    // Stale baseline protection: verify material prices haven't changed since submission
    const baseline = reqRow.baselineSnapshotJson || {};
    const matIds = Object.keys(baseline).map((k) => Number(k)).filter(Boolean);
    if (matIds.length > 0) {
      const currentMats = await prisma.rawMaterial.findMany({
        where: { id: { in: matIds }, manufacturerId },
        select: { id: true, currentPrice: true, name: true }
      });
      for (const m of currentMats) {
        const cur = Number(toDecimal(m.currentPrice).toFixed(4));
        if (cur !== Number(baseline[m.id])) {
          await prisma.priceChangeRequest.update({
            where: { id: reqRow.id },
            data: { status: 'superseded', reviewNotes: `Stale: ${m.name} changed from ${baseline[m.id]} to ${cur}` }
          });
          return res.status(409).json({
            error: `Stale request detected: ${m.name} price changed from ${baseline[m.id]} to ${cur}. Marked superseded.`
          });
        }
      }
    }

    const updates = reqRow.payloadJson?.updates || [];
    const applyResult = await BulkPricingAndControlService.applyBulkMaterialPriceUpdates(
      manufacturerId,
      userId,
      updates,
      reqRow.reason || `Approved request #${reqRow.id}`,
      reqRow.id
    );

    const updatedReq = await prisma.priceChangeRequest.update({
      where: { id: reqRow.id },
      data: {
        status: 'applied',
        reviewedByUserId: userId,
        reviewNotes: req.body.reviewNotes || 'Approved and applied',
        reviewedAt: new Date(),
        appliedAt: new Date()
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'APPROVE_PRICE_REQUEST',
        entity: 'PriceChangeRequest',
        entityId: reqRow.id,
        details: `Approved & applied price change request #${reqRow.id}`
      }
    });

    res.json({ request: updatedReq, applyResult });
  } catch (error) {
    next(error);
  }
};

const rejectRequest = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const requestId = parsePositiveInt(req.params.id, 'requestId');
    const reqRow = await prisma.priceChangeRequest.findFirst({ where: { id: requestId, manufacturerId } });
    if (!reqRow) return res.status(404).json({ error: 'Price change request not found' });
    if (reqRow.status !== 'pending') {
      return res.status(409).json({ error: `Cannot reject request in status '${reqRow.status}'` });
    }

    const updated = await prisma.priceChangeRequest.update({
      where: { id: requestId },
      data: {
        status: 'rejected',
        reviewedByUserId: userId,
        reviewNotes: req.body.reviewNotes || 'Rejected',
        reviewedAt: new Date()
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'REJECT_PRICE_REQUEST',
        entity: 'PriceChangeRequest',
        entityId: requestId,
        details: `Rejected price change request #${requestId}`
      }
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

// ==================== COST VERSIONING & ROLLBACK ====================

const getCostVersions = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { entityType, entityId } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = parsePositiveInt(entityId, 'entityId');

    const [rows, totalRecords] = await Promise.all([
      prisma.costVersion.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { versionNumber: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.costVersion.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const compareCostVersions = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const v1Id = parsePositiveInt(req.query.v1, 'v1');
    const v2Id = parsePositiveInt(req.query.v2, 'v2');

    const [v1, v2] = await Promise.all([
      prisma.costVersion.findFirst({ where: { id: v1Id, manufacturerId } }),
      prisma.costVersion.findFirst({ where: { id: v2Id, manufacturerId } })
    ]);
    if (!v1 || !v2) return res.status(404).json({ error: 'Cost version not found' });

    const c1 = toDecimal(v1.newCost);
    const c2 = toDecimal(v2.newCost);
    const diff = c2.minus(c1);
    const pct = c1.gt(0) ? diff.dividedBy(c1).times(100) : toDecimal(0);

    res.json({
      from: v1,
      to: v2,
      costDifference: Number(diff.toFixed(4)),
      costDifferencePct: Number(pct.toFixed(2))
    });
  } catch (error) {
    next(error);
  }
};

const previewOrApplyCostRestoration = async (req, res, next, apply = false) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const versionId = parsePositiveInt(req.params.id, 'versionId');

    const ver = await prisma.costVersion.findFirst({ where: { id: versionId, manufacturerId } });
    if (!ver) return res.status(404).json({ error: 'Cost version not found' });
    if (ver.entityType !== 'raw_material') {
      throw new ValidationError('Cost restoration currently supports raw_material price versions');
    }

    const targetPrice = Number(toDecimal(ver.newCost).toFixed(4));
    const updates = [{ rawMaterialId: ver.entityId, newPrice: targetPrice }];
    const preview = await BulkPricingAndControlService.previewBulkPriceUpdates(manufacturerId, updates);

    if (!apply) {
      return res.json({ version: ver, preview });
    }

    const policy = await prisma.approvalPolicy.findUnique({
      where: { manufacturerId_operationType: { manufacturerId, operationType: 'cost_restoration' } }
    });
    if (policy?.requiresApproval) {
      const reqRow = await prisma.priceChangeRequest.create({
        data: {
          manufacturerId,
          requestType: 'cost_restoration',
          status: 'pending',
          reason: req.body.reason || `Restore version #${ver.versionNumber}`,
          payloadJson: { updates, versionId: ver.id },
          baselineSnapshotJson: preview.baselineSnapshot,
          impactPreviewJson: preview,
          requestedByUserId: userId
        }
      });
      return res.status(202).json({ requiresApproval: true, priceChangeRequest: reqRow });
    }

    const result = await BulkPricingAndControlService.applyBulkMaterialPriceUpdates(
      manufacturerId,
      userId,
      updates,
      req.body.reason || `Restored version #${ver.versionNumber} (₹${targetPrice})`
    );
    res.json({ requiresApproval: false, version: ver, result });
  } catch (error) {
    next(error);
  }
};

// ==================== MARGIN RULES & ALERTS ====================

const getAlerts = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { status, severity } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (status && status !== 'all') where.status = status;
    if (severity && severity !== 'all') where.severity = severity;

    const [rows, totalRecords] = await Promise.all([
      prisma.businessAlert.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.businessAlert.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(rows, totalRecords, page, limit));
    }
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const evaluateAlertsNow = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    await prisma.$transaction(async (tx) => {
      await AlertService.evaluateMarginAlertsInTx(tx, manufacturerId);
      await AlertService.evaluateLowStockAlertsInTx(tx, manufacturerId);
    });
    const activeCount = await prisma.businessAlert.count({
      where: { manufacturerId, status: { in: ['new', 'acknowledged'] } }
    });
    res.json({ message: 'Alerts evaluated', activeCount });
  } catch (error) {
    next(error);
  }
};

const updateAlertStatus = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const alertId = parsePositiveInt(req.params.id, 'alertId');
    const { status } = req.body;
    if (!['acknowledged', 'resolved', 'dismissed'].includes(status)) {
      throw new ValidationError('Invalid alert status');
    }

    const existing = await prisma.businessAlert.findFirst({ where: { id: alertId, manufacturerId } });
    if (!existing) return res.status(404).json({ error: 'Alert not found' });

    const updated = await prisma.businessAlert.update({
      where: { id: alertId },
      data: {
        status,
        ...(status === 'acknowledged' ? { acknowledgedByUserId: userId, acknowledgedAt: new Date() } : {}),
        ...(status === 'resolved' ? { resolvedAt: new Date() } : {})
      }
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

const getMarginRules = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const rules = await prisma.profitMarginRule.findMany({
      where: { manufacturerId },
      orderBy: [{ scope: 'asc' }, { id: 'desc' }]
    });
    res.json(rules);
  } catch (error) {
    next(error);
  }
};

const upsertMarginRule = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { scope, category, productId, clientId, minMarginPct } = req.body;
    if (!['manufacturer', 'category', 'product', 'client_product'].includes(scope)) {
      throw new ValidationError('Invalid rule scope');
    }
    const minPct = parseDecimalInput(minMarginPct, 'minMarginPct', { required: true, min: 0, max: 99.99 });

    const rule = await prisma.profitMarginRule.create({
      data: {
        manufacturerId,
        scope,
        category: category || null,
        productId: productId ? parsePositiveInt(productId, 'productId') : null,
        clientId: clientId ? parsePositiveInt(clientId, 'clientId') : null,
        minMarginPct: minPct
      }
    });

    await prisma.$transaction(async (tx) => {
      await AlertService.evaluateMarginAlertsInTx(tx, manufacturerId);
    });

    res.status(201).json(rule);
  } catch (error) {
    next(error);
  }
};

const deleteMarginRule = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'ruleId');
    const existing = await prisma.profitMarginRule.findFirst({ where: { id, manufacturerId } });
    if (!existing) return res.status(404).json({ error: 'Margin rule not found' });
    await prisma.profitMarginRule.delete({ where: { id } });
    res.json({ message: 'Margin rule deleted' });
  } catch (error) {
    next(error);
  }
};

// ==================== IMPORT / EXPORT ====================

const downloadTemplate = async (req, res, next) => {
  try {
    const { module = 'raw_materials', format = 'csv' } = req.query;
    const { buffer, contentType, fileName } = await ImportExportService.generateTemplate(module, format);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (error) {
    next(error);
  }
};

const previewImport = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    if (!req.file) throw new ValidationError('Import file is required');
    const { module: moduleName, mode = 'create_or_update' } = req.body;
    const result = await ImportExportService.previewImport({
      manufacturerId,
      userId,
      moduleName,
      mode,
      buffer: req.file.buffer,
      fileName: req.file.originalname
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const confirmImport = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const importJobId = parsePositiveInt(req.params.id, 'importJobId');
    const result = await ImportExportService.confirmImport({ manufacturerId, userId, importJobId });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const getImportJobs = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const jobs = await prisma.importJob.findMany({
      where: { manufacturerId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true, module: true, fileName: true, format: true, mode: true, status: true,
        totalRows: true, validRows: true, invalidRows: true, createdCount: true, updatedCount: true,
        skippedCount: true, errorsJson: true, confirmedAt: true, createdAt: true
      }
    });
    res.json(jobs);
  } catch (error) {
    next(error);
  }
};

const exportModuleData = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { module = 'raw_materials', format = 'csv', search = '' } = req.query;
    const { buffer, contentType, fileName } = await ImportExportService.exportModule({
      manufacturerId,
      moduleName: module,
      format,
      search
    });
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  previewBulkPricing,
  applyBulkPricing,
  getApprovalPolicies,
  upsertApprovalPolicy,
  listPriceChangeRequests,
  createPriceChangeRequest,
  approveAndApplyRequest,
  rejectRequest,
  getCostVersions,
  compareCostVersions,
  previewCostRestoration: (req, res, next) => previewOrApplyCostRestoration(req, res, next, false),
  applyCostRestoration: (req, res, next) => previewOrApplyCostRestoration(req, res, next, true),
  getAlerts,
  evaluateAlertsNow,
  updateAlertStatus,
  getMarginRules,
  upsertMarginRule,
  deleteMarginRule,
  downloadTemplate,
  previewImport,
  confirmImport,
  getImportJobs,
  exportModuleData
};
