const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const prisma = require('../lib/prisma');
const { toDecimal } = require('../utils/decimalUtils');
const { ValidationError, parsePositiveInt } = require('../utils/validation');

const SUPPORTED_PROVIDERS = ['generic_rest', 'generic_csv', 'webhook', 'tally_prime', 'zoho_books', 'odoo', 'sap'];
const SUPPORTED_ENTITIES = ['raw_materials', 'suppliers', 'components', 'products', 'clients', 'sales', 'inventory_transactions', 'production_batches'];

function isRestrictedIp(ip) {
  if (!ip) return true;
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::' || lower === '0.0.0.0') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true;
  if (lower.startsWith('::ffff:')) {
    return isRestrictedIp(lower.slice(7));
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  return false;
}

/**
 * SSRF protection: reject non-HTTP(S) URLs, localhost, IPv4/IPv6 loopback, and private/link-local targets.
 */
function validateExternalWebhookUrl(urlString) {
  if (!urlString) return;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new ValidationError('Invalid integration URL');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new ValidationError('Integration URL must use http or https');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ValidationError('Destination URL points to a restricted internal/private network address');
  }
  if (net.isIP(host) && isRestrictedIp(host)) {
    throw new ValidationError('Destination URL points to a restricted internal/private network address');
  }
  return host;
}

async function validateExternalWebhookUrlAsync(urlString) {
  const host = validateExternalWebhookUrl(urlString);
  if (!host || net.isIP(host)) return;
  try {
    const records = await dns.promises.lookup(host, { all: true });
    for (const r of records) {
      if (isRestrictedIp(r.address)) {
        throw new ValidationError('Destination hostname resolves to a restricted private/loopback address');
      }
    }
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError('Unable to safely resolve destination hostname');
  }
}

function redactConnector(c) {
  return {
    id: c.id,
    name: c.name,
    provider: c.provider,
    status: c.status,
    baseUrl: c.baseUrl,
    hasSecret: Boolean(c.webhookSecret),
    fieldMappingJson: c.fieldMappingJson,
    lastSyncAt: c.lastSyncAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt
  };
}

class ErpIntegrationService {
  static async listConnectors(manufacturerId) {
    const rows = await prisma.integrationConnector.findMany({
      where: { manufacturerId },
      orderBy: { createdAt: 'desc' }
    });
    return rows.map(redactConnector);
  }

  static async upsertConnector(manufacturerId, userId, data) {
    const { name, provider = 'generic_rest', baseUrl = null, webhookSecret = null, fieldMappingJson = null } = data;
    if (!name || !String(name).trim()) {
      throw new ValidationError('Connector name is required');
    }
    if (!SUPPORTED_PROVIDERS.includes(provider)) {
      throw new ValidationError(`Unsupported provider: ${provider}`);
    }
    if (baseUrl) await validateExternalWebhookUrlAsync(baseUrl);

    const isExternalUnverified = ['tally_prime', 'zoho_books', 'odoo', 'sap'].includes(provider);
    const status = isExternalUnverified ? 'unconfigured' : 'active';

    const created = await prisma.integrationConnector.create({
      data: {
        manufacturerId,
        name: String(name).trim(),
        provider,
        status,
        baseUrl,
        webhookSecret: webhookSecret ? String(webhookSecret) : null,
        fieldMappingJson: fieldMappingJson || {
          sourceOfTruth: 'internal_erp_master',
          conflictPolicy: 'reject_overwrite_financials'
        }
      }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'CREATE',
        entity: 'IntegrationConnector',
        entityId: created.id,
        details: `Configured ${provider} integration connector '${created.name}' (status: ${status})`
      }
    });

    return redactConnector(created);
  }

  static verifyWebhookSignature({ secret, timestampHeader, signatureHeader, rawBody }) {
    if (!secret) throw new ValidationError('Connector secret not configured');
    const ts = Number(timestampHeader);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
      throw new ValidationError('Webhook timestamp expired or invalid (replay protection)');
    }
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody)}`)
      .digest('hex');

    if (!signatureHeader || signatureHeader.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected))) {
      throw new ValidationError('Invalid webhook HMAC signature');
    }
    return true;
  }

  static async exportNeutralExchange(manufacturerId, connectorId, entityType, idempotencyKey) {
    const cid = parsePositiveInt(connectorId, 'connectorId');
    if (!SUPPORTED_ENTITIES.includes(entityType)) {
      throw new ValidationError(`Unsupported integration entity: ${entityType}`);
    }
    if (!idempotencyKey || String(idempotencyKey).trim().length < 4) {
      throw new ValidationError('Valid idempotencyKey is required for synchronization');
    }

    const connector = await prisma.integrationConnector.findFirst({
      where: { id: cid, manufacturerId }
    });
    if (!connector) return null;

    // Duplicate synchronization guard
    const existingSync = await prisma.integrationSyncLog.findUnique({
      where: {
        manufacturerId_connectorId_idempotencyKey: {
          manufacturerId,
          connectorId: cid,
          idempotencyKey: String(idempotencyKey)
        }
      }
    });
    if (existingSync) {
      return {
        duplicateSkipped: true,
        syncLog: existingSync,
        payload: existingSync.responsePayload
      };
    }

    let records = [];
    if (entityType === 'products') {
      const prods = await prisma.product.findMany({ where: { manufacturerId, isArchived: false }, take: 500 });
      records = prods.map((p) => ({
        internalId: p.id,
        sku: p.sku,
        name: p.name,
        manufacturingCost: Number(toDecimal(p.manufacturingCost).toFixed(2)),
        recommendedSellingPrice: Number(toDecimal(p.recommendedSellingPrice).toFixed(2))
      }));
    } else if (entityType === 'raw_materials') {
      const rms = await prisma.rawMaterial.findMany({ where: { manufacturerId, isArchived: false }, take: 500 });
      records = rms.map((r) => ({
        internalId: r.id,
        code: r.code,
        name: r.name,
        unit: r.unit,
        currentPrice: Number(toDecimal(r.currentPrice).toFixed(4)),
        onHandQty: Number(toDecimal(r.onHandQty).toFixed(2))
      }));
    } else if (entityType === 'suppliers') {
      const sups = await prisma.supplier.findMany({ where: { manufacturerId, isArchived: false }, take: 500 });
      records = sups.map((s) => ({ internalId: s.id, code: s.code, name: s.name, gstin: s.gstin }));
    } else if (entityType === 'clients') {
      const cls = await prisma.client.findMany({ where: { manufacturerId, isArchived: false }, take: 500 });
      records = cls.map((c) => ({ internalId: c.id, code: c.code, name: c.name, gstin: c.gstin }));
    }

    const neutralPayload = {
      schemaVersion: '1.0',
      manufacturerId,
      connector: connector.name,
      provider: connector.provider,
      entityType,
      exportedAt: new Date().toISOString(),
      recordCount: records.length,
      records
    };

    const log = await prisma.integrationSyncLog.create({
      data: {
        manufacturerId,
        connectorId: cid,
        direction: 'outbound',
        entityType,
        idempotencyKey: String(idempotencyKey),
        status: 'success',
        responsePayload: { recordCount: records.length, schemaVersion: '1.0' }
      }
    });

    await prisma.integrationConnector.update({
      where: { id: cid },
      data: { lastSyncAt: new Date() }
    });

    return { duplicateSkipped: false, syncLog: log, payload: neutralPayload };
  }

  static async mapExternalRecord(manufacturerId, connectorId, { entityType, internalId, externalId }) {
    const cid = parsePositiveInt(connectorId, 'connectorId');
    const connector = await prisma.integrationConnector.findFirst({ where: { id: cid, manufacturerId } });
    if (!connector) return null;
    if (!SUPPORTED_ENTITIES.includes(entityType)) throw new ValidationError(`Unsupported entityType: ${entityType}`);

    return prisma.externalRecordMapping.upsert({
      where: {
        connectorId_entityType_externalId: {
          connectorId: cid,
          entityType,
          externalId: String(externalId)
        }
      },
      update: { internalId: parsePositiveInt(internalId, 'internalId'), externalUpdatedAt: new Date() },
      create: {
        manufacturerId,
        connectorId: cid,
        entityType,
        internalId: parsePositiveInt(internalId, 'internalId'),
        externalId: String(externalId),
        externalUpdatedAt: new Date()
      }
    });
  }
}

module.exports = ErpIntegrationService;
