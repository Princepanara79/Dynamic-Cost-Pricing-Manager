const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt } = require('../utils/validation');
const prisma = require('../lib/prisma');
const ErpIntegrationService = require('../services/ErpIntegrationService');

router.use(authenticate);

router.get('/connectors', async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const rows = await ErpIntegrationService.listConnectors(manufacturerId);
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post('/connectors', authorize(['manufacturer_admin', 'super_admin']), async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const created = await ErpIntegrationService.upsertConnector(manufacturerId, userId, req.body);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.post('/connectors/:id/sync', authorize(['manufacturer_admin', 'super_admin']), async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { entityType = 'products', idempotencyKey } = req.body;
    const result = await ErpIntegrationService.exportNeutralExchange(manufacturerId, req.params.id, entityType, idempotencyKey);
    if (!result) return res.status(404).json({ error: 'Connector not found' });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/connectors/:id/mappings', authorize(['manufacturer_admin', 'super_admin']), async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const mapping = await ErpIntegrationService.mapExternalRecord(manufacturerId, req.params.id, req.body);
    if (!mapping) return res.status(404).json({ error: 'Connector not found' });
    res.status(201).json(mapping);
  } catch (err) {
    next(err);
  }
});

router.get('/connectors/:id/logs', async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const cid = parsePositiveInt(req.params.id, 'connectorId');
    const logs = await prisma.integrationSyncLog.findMany({
      where: { manufacturerId, connectorId: cid },
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
