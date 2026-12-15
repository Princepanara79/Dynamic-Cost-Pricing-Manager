const crypto = require('crypto');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');
const ImportExportService = require('../src/services/ImportExportService');
const ErpIntegrationService = require('../src/services/ErpIntegrationService');
const QuotationTaxAndTierService = require('../src/services/QuotationTaxAndTierService');

describe('Phase 4 — Recursive BOM, Intelligent Pricing, Forecasting, Integration & Hardening', () => {
  let tokenA;
  let mfgA;
  let tokenB;
  let mfgB;

  beforeAll(async () => {
    const hash = await bcrypt.hash('Phase4TestPass15!', 10);
    mfgA = await prisma.manufacturer.create({
      data: {
        name: `P4 Alpha Mfg ${Date.now()}`,
        state: 'Gujarat',
        stateCode: '24',
        gstRegistered: true,
        defaultMinMarginPct: 15
      }
    });
    const userA = await prisma.user.create({
      data: {
        name: 'P4 Alpha Admin',
        email: `p4-alpha-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgA.id
      }
    });
    const loginA = await request(app).post('/api/auth/login').send({ email: userA.email, password: 'Phase4TestPass15!' });
    tokenA = loginA.body.accessToken;

    mfgB = await prisma.manufacturer.create({ data: { name: `P4 Beta Mfg ${Date.now()}` } });
    const userB = await prisma.user.create({
      data: {
        name: 'P4 Beta Admin',
        email: `p4-beta-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgB.id
      }
    });
    const loginB = await request(app).post('/api/auth/login').send({ email: userB.email, password: 'Phase4TestPass15!' });
    tokenB = loginB.body.accessToken;
  });

  afterAll(async () => {
    const mfgIds = [mfgA?.id, mfgB?.id].filter(Boolean);
    if (mfgIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.externalRecordMapping.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.integrationSyncLog.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.integrationConnector.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.costChangeHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.clientPriceHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.clientProductPrice.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.rawMaterialPriceHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.product.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.componentDependency.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.component.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.client.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.userSession.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.user.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.manufacturer.deleteMany({ where: { id: { in: mfgIds } } });
    }
    await prisma.$disconnect();
  });

  test('1. Recursive Multi-Level BOM: Exact Costing, Propagation & Cycle Detection', async () => {
    const [steel, plastic, copper] = await Promise.all([
      prisma.rawMaterial.create({ data: { manufacturerId: mfgA.id, name: 'P4 Steel', category: 'Metal', unit: 'kg', currentPrice: 100 } }),
      prisma.rawMaterial.create({ data: { manufacturerId: mfgA.id, name: 'P4 Plastic', category: 'Polymer', unit: 'kg', currentPrice: 50 } }),
      prisma.rawMaterial.create({ data: { manufacturerId: mfgA.id, name: 'P4 Copper', category: 'Metal', unit: 'kg', currentPrice: 200 } })
    ]);

    // Subcomponent A: 2 kg steel + 20 = 220
    const compA = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Subcomponent A', additionalCost: 20, materials: [{ rawMaterialId: steel.id, quantity: 2, unit: 'kg' }] });
    expect(compA.status).toBe(201);
    expect(Number(compA.body.currentCost)).toBe(220);

    // Subcomponent B: 3 kg plastic + 30 = 180
    const compB = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Subcomponent B', additionalCost: 30, materials: [{ rawMaterialId: plastic.id, quantity: 3, unit: 'kg' }] });
    expect(compB.status).toBe(201);
    expect(Number(compB.body.currentCost)).toBe(180);

    // Assembly C: 2 * A + 1 * B + 50 = 670
    const compC = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Assembly C',
        additionalCost: 50,
        subComponents: [
          { childComponentId: compA.body.id, quantity: 2, unit: 'unit' },
          { childComponentId: compB.body.id, quantity: 1, unit: 'unit' }
        ]
      });
    expect(compC.status).toBe(201);
    expect(Number(compC.body.currentCost)).toBe(670);

    // Finished Product D: 1 * C + 0.5 kg copper + 80 additional = 850
    const prodD = await request(app).post('/api/products').set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Finished Product D',
        sku: `P4-PROD-D-${Date.now()}`,
        components: [{ componentId: compC.body.id, quantity: 1 }],
        directMaterials: [{ rawMaterialId: copper.id, quantity: 0.5, unit: 'kg' }],
        labourCost: 80,
        profitType: 'markup',
        profitPercentage: 20
      });
    expect(prodD.status).toBe(201);
    expect(Number(prodD.body.manufacturingCost)).toBe(850);

    // Propagate Steel 100 -> 150
    const prop = await request(app).put(`/api/raw-materials/${steel.id}/price`).set('Authorization', `Bearer ${tokenA}`)
      .send({ newPrice: 150, reason: 'Steel hike test' });
    expect(prop.status).toBe(200);

    const [aAfter, bAfter, cAfter, dAfter] = await Promise.all([
      prisma.component.findUnique({ where: { id: compA.body.id } }),
      prisma.component.findUnique({ where: { id: compB.body.id } }),
      prisma.component.findUnique({ where: { id: compC.body.id } }),
      prisma.product.findUnique({ where: { id: prodD.body.id } })
    ]);
    expect(Number(aAfter.currentCost)).toBe(320);
    expect(Number(bAfter.currentCost)).toBe(180);
    expect(Number(cAfter.currentCost)).toBe(870);
    expect(Number(dAfter.manufacturingCost)).toBe(1050);

    // Cycle detection: A -> A and A -> C -> A must fail
    const selfCycle = await request(app).put(`/api/components/${compA.body.id}`).set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Subcomponent A',
        additionalCost: 20,
        materials: [{ rawMaterialId: steel.id, quantity: 2, unit: 'kg' }],
        subComponents: [{ childComponentId: compA.body.id, quantity: 1 }]
      });
    expect(selfCycle.status).toBe(400);

    const transCycle = await request(app).put(`/api/components/${compA.body.id}`).set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Subcomponent A',
        additionalCost: 20,
        materials: [{ rawMaterialId: steel.id, quantity: 2, unit: 'kg' }],
        subComponents: [{ childComponentId: compC.body.id, quantity: 1 }]
      });
    expect(transCycle.status).toBe(400);

    // BOM Tree & Rollup verification
    const treeRes = await request(app).get(`/api/components/${compC.body.id}/bom-tree`).set('Authorization', `Bearer ${tokenA}`);
    expect(treeRes.status).toBe(200);
    expect(treeRes.body.whereUsed.products.length).toBe(1);
    const steelReq = treeRes.body.materialRequirements.find((m) => m.rawMaterialId === steel.id);
    expect(steelReq.totalQuantity).toBe(4); // 2 * 2 kg
  });

  test('2. Intelligent Pricing Recommendations & Contractual Price Preservation', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'P4 PriceMat', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    const comp = await prisma.component.create({
      data: { manufacturerId: mfgA.id, name: 'P4 PriceComp', currentCost: 600, materials: { create: [{ rawMaterialId: rm.id, quantity: 6, unit: 'kg', cost: 600 }] } }
    });
    const prod = await prisma.product.create({
      data: {
        manufacturerId: mfgA.id,
        name: 'P4 Priced Prod',
        sku: `P4-PR-${Date.now()}`,
        materialCost: 600,
        labourCost: 40,
        manufacturingCost: 640,
        recommendedSellingPrice: 800,
        components: { create: [{ componentId: comp.id, quantity: 1, cost: 600 }] }
      }
    });
    const client = await prisma.client.create({
      data: { manufacturerId: mfgA.id, name: 'P4 Client', code: `P4-CL-${Date.now()}` }
    });
    await prisma.clientProductPrice.create({
      data: { manufacturerId: mfgA.id, clientId: client.id, productId: prod.id, sellingPrice: 750, profit: 110, markup: 17.19, profitMargin: 14.67 }
    });

    const res = await request(app)
      .get(`/api/intelligence/pricing-recommendations/${prod.id}?minMarginPct=15&targetMarginPct=25&clientId=${client.id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(200);
    const cRec = res.body.clientRecommendations[0];
    expect(cRec.breakEvenPrice).toBe(640);
    expect(cRec.minimumAcceptablePrice).toBe(752.95); // ceil to guarantee >= 15% margin
    expect(cRec.recommendedSellingPrice).toBe(853.34); // ceil to guarantee >= 25% target margin
    expect(cRec.recommendedSellingPriceRoundedEstimate).toBe(853.33);
    expect(cRec.currentProfit).toBe(110);
    expect(cRec.currentMarginPct).toBe(14.67);
    expect(cRec.isBelowMinimumMargin).toBe(true);
    expect(cRec.contractualPricePreserved).toBe(true);
  });

  test('3. Forecasting (Material, Insufficient Data, Profitability) & Read-Only Integrity', async () => {
    const rmFew = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'P4 SparseMat', category: 'Metal', unit: 'kg', currentPrice: 120 }
    });
    const sparseRes = await request(app)
      .get(`/api/intelligence/forecast/material/${rmFew.id}?horizonDays=30`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(sparseRes.status).toBe(200);
    expect(sparseRes.body.insufficientData).toBe(true);
    expect(sparseRes.body.selectedMethod).toBe('naive_last');

    const rmSeries = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'P4 SeriesMat', category: 'Metal', unit: 'kg', currentPrice: 150 }
    });
    const prices = [100, 110, 120, 130, 140, 150];
    for (let i = 0; i < prices.length; i++) {
      await prisma.rawMaterialPriceHistory.create({
        data: {
          manufacturerId: mfgA.id,
          rawMaterialId: rmSeries.id,
          previousPrice: i === 0 ? 100 : prices[i - 1],
          newPrice: prices[i],
          difference: i === 0 ? 0 : 10,
          changePct: i === 0 ? 0 : 10,
          changedAt: new Date(Date.now() - (prices.length - i) * 7 * 86400000)
        }
      });
    }
    const seriesRes = await request(app)
      .get(`/api/intelligence/forecast/material/${rmSeries.id}?horizonDays=30`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(seriesRes.status).toBe(200);
    expect(seriesRes.body.insufficientData).toBe(false);
    expect(seriesRes.body.isEstimate).toBe(true);
    expect(seriesRes.body.backtest.candidateModels.length).toBeGreaterThanOrEqual(4);
    expect(seriesRes.body.intervals.length).toBe(4);

    // Profitability mandatory example: 1000 * 500 = 500,000; cost 350 -> 150,000 (30%); cost 400 -> 100,000 (20%)
    const prof1 = await request(app).post('/api/intelligence/forecast/profitability').set('Authorization', `Bearer ${tokenA}`)
      .send({ expectedSalesQty: 1000, sellingPrice: 500, assumedManufacturingCost: 350 });
    expect(prof1.status).toBe(200);
    expect(prof1.body.scenarios.base.projectedRevenue).toBe(500000);
    expect(prof1.body.scenarios.base.projectedManufacturingCost).toBe(350000);
    expect(prof1.body.scenarios.base.projectedProductProfit).toBe(150000);
    expect(prof1.body.scenarios.base.profitMarginPct).toBe(30);

    const prof2 = await request(app).post('/api/intelligence/forecast/profitability').set('Authorization', `Bearer ${tokenA}`)
      .send({ expectedSalesQty: 1000, sellingPrice: 500, assumedManufacturingCost: 400 });
    expect(prof2.body.scenarios.base.projectedProductProfit).toBe(100000);
    expect(prof2.body.scenarios.base.profitMarginPct).toBe(20);
  });

  test('4. ERP Integration Security, SSRF Guard, Idempotency & Tenant Isolation', async () => {
    // SSRF block
    const ssrfRes = await request(app).post('/api/integrations/connectors').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Bad SSRF', provider: 'webhook', baseUrl: 'http://169.254.169.254/latest/meta-data' });
    expect(ssrfRes.status).toBe(400);

    const connRes = await request(app).post('/api/integrations/connectors').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Neutral JSON Feed', provider: 'generic_rest', webhookSecret: 'super-secret-value-123' });
    expect(connRes.status).toBe(201);
    expect(connRes.body.hasSecret).toBe(true);
    expect(connRes.body.webhookSecret).toBeUndefined();

    // Sync once + duplicate idempotency check
    const idempKey = `sync-${Date.now()}`;
    const s1 = await request(app).post(`/api/integrations/connectors/${connRes.body.id}/sync`).set('Authorization', `Bearer ${tokenA}`)
      .send({ entityType: 'products', idempotencyKey: idempKey });
    expect(s1.status).toBe(200);
    expect(s1.body.duplicateSkipped).toBe(false);

    const s2 = await request(app).post(`/api/integrations/connectors/${connRes.body.id}/sync`).set('Authorization', `Bearer ${tokenA}`)
      .send({ entityType: 'products', idempotencyKey: idempKey });
    expect(s2.status).toBe(200);
    expect(s2.body.duplicateSkipped).toBe(true);

    // Cross-tenant isolation
    const crossSync = await request(app).post(`/api/integrations/connectors/${connRes.body.id}/sync`).set('Authorization', `Bearer ${tokenB}`)
      .send({ entityType: 'products', idempotencyKey: 'cross-1' });
    expect(crossSync.status).toBe(404);

    // Webhook HMAC verification + replay protection
    const ts = Date.now();
    const body = JSON.stringify({ event: 'sync' });
    const sig = crypto.createHmac('sha256', 'super-secret-value-123').update(`${ts}.${body}`).digest('hex');
    expect(ErpIntegrationService.verifyWebhookSignature({ secret: 'super-secret-value-123', timestampHeader: ts, signatureHeader: sig, rawBody: body })).toBe(true);
    expect(() => ErpIntegrationService.verifyWebhookSignature({ secret: 'super-secret-value-123', timestampHeader: ts - 600000, signatureHeader: sig, rawBody: body })).toThrow();
  });

  test('5. Health Endpoints, Metrics, Pre-Decompression ZIP Guard & Portable Gujarati PDF', async () => {
    const [live, ready, metrics] = await Promise.all([
      request(app).get('/api/health/live'),
      request(app).get('/api/health/ready'),
      request(app).get('/api/metrics')
    ]);
    expect(live.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(ready.body.database).toBe('connected');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('http_requests_total');

    // Fake PK\x03\x04 archive without valid Central Directory must fail pre-decompression check
    const badZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    await expect(ImportExportService.parseUploadedRows(badZip, 'bomb.xlsx')).rejects.toThrow();

    // Portable Gujarati PDF generation (NotoSansGujarati.ttf)
    const pdfBuf = await QuotationTaxAndTierService.generateQuotationPdfBuffer({
      quotationNumber: 'QT-2026-P4-GUJ',
      revision: 1,
      quotationDate: new Date(),
      validUntil: new Date(Date.now() + 7 * 86400000),
      status: 'issued',
      placeOfSupply: 'Gujarat',
      subtotal: 1000,
      discountTotal: 0,
      taxableAmount: 1000,
      cgstAmount: 90,
      sgstAmount: 90,
      igstAmount: 0,
      utgstAmount: 0,
      totalTax: 180,
      grandTotal: 1180,
      manufacturer: { name: 'એપેક્સ મેન્યુફેક્ચરિંગ', state: 'Gujarat', stateCode: '24' },
      client: { name: 'પટેલ ઇન્ડસ્ટ્રીઝ' },
      items: [{ productName: 'સ્ટીલ એસેમ્બલી', sku: 'SKU-GUJ', quantity: 10, unit: 'નંગ', unitPrice: 100, discountPct: 0, taxableAmount: 1000, taxRate: 18, taxAmount: 180, lineTotal: 1180 }]
    });
    expect(pdfBuf.slice(0, 4).toString()).toBe('%PDF');
    expect(pdfBuf.length).toBeGreaterThan(5000);
  });

  test('6. Concurrent Cycle Creation Prevention & Recursive Duplication', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: `P4ConcMat-${Date.now()}`, category: 'Metal', unit: 'kg', currentPrice: 50 }
    });
    const c1 = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: `ConcC1-${Date.now()}`, materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }] });
    const c2 = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: `ConcC2-${Date.now()}`, materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }] });

    // Overlapping concurrent updates attempting c1->c2 and c2->c1 simultaneously
    const [r1, r2] = await Promise.all([
      request(app).put(`/api/components/${c1.body.id}`).set('Authorization', `Bearer ${tokenA}`).send({
        name: c1.body.name,
        materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }],
        subComponents: [{ childComponentId: c2.body.id, quantity: 1 }]
      }),
      request(app).put(`/api/components/${c2.body.id}`).set('Authorization', `Bearer ${tokenA}`).send({
        name: c2.body.name,
        materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }],
        subComponents: [{ childComponentId: c1.body.id, quantity: 1 }]
      })
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 400]);

    // Recursive duplication preserves subComponents
    const winnerId = r1.status === 200 ? c1.body.id : c2.body.id;
    const dup = await request(app).post(`/api/components/${winnerId}/duplicate`).set('Authorization', `Bearer ${tokenA}`);
    expect(dup.status).toBe(201);
    expect(dup.body.subComponents.length).toBe(1);
  });

  test('7. IPv6/Localhost SSRF Rejection & Malformed ZIP Central/Local Header Check', async () => {
    for (const badUrl of ['http://[::1]:5000/hook', 'http://[fe80::1]/hook', 'http://localhost:8080/hook']) {
      const r = await request(app).post('/api/integrations/connectors').set('Authorization', `Bearer ${tokenA}`)
        .send({ name: `Bad-${Date.now()}-${Math.random()}`, provider: 'webhook', baseUrl: badUrl });
      expect(r.status).toBe(400);
    }

    // Crafted buffer with valid PK\x03\x04 start, Central Directory PK\x01\x02 pointing to bad local header offset, and EOCD PK\x05\x06
    const buf = Buffer.alloc(120, 0);
    buf.writeUInt32LE(0x04034b50, 0); // start magic
    // Corrupt local header at offset 10
    const cdOffset = 40;
    buf.writeUInt32LE(0x02014b50, cdOffset); // Central dir signature
    buf.writeUInt16LE(4, cdOffset + 28); // nameLen = 4
    buf.writeUInt32LE(10, cdOffset + 42); // localHeaderOffset = 10 (invalid signature!)
    buf.write('test', cdOffset + 46, 'utf8');
    const eocdOffset = 98;
    buf.writeUInt32LE(0x06054b50, eocdOffset);
    buf.writeUInt16LE(1, eocdOffset + 10); // totalEntries = 1
    buf.writeUInt32LE(50, eocdOffset + 12); // cdSize
    buf.writeUInt32LE(cdOffset, eocdOffset + 16); // cdOffset
    await expect(ImportExportService.parseUploadedRows(buf, 'badheader.xlsx')).rejects.toThrow(/inconsistent central directory/i);
  });
});
