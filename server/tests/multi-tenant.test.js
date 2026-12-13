const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');

describe('Multi-Tenant Security, Isolation & End-to-End API', () => {
  const runId = Date.now();
  let tokenA;
  let tokenB;
  let manufacturerAId;
  let manufacturerBId;
  let manufacturerAData = {};

  beforeAll(async () => {
    // Register Manufacturer A (isolated test tenant)
    const resA = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Test Manufacturer A ${runId}`,
        name: 'Admin A',
        email: `mfg_a_${runId}@test.com`,
        password: 'TestPassword123!'
      });
    expect(resA.status).toBe(201);
    tokenA = resA.body.token;
    manufacturerAId = resA.body.user.manufacturerId;

    // Seed Manufacturer A with a raw material, component, product, and client
    const rmA = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: `Steel A ${runId}`, category: 'Metal', currentPrice: 100, unit: 'kg' });
    expect(rmA.status).toBe(201);
    manufacturerAData.rawMaterialId = rmA.body.id;

    const compA = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: `Frame A ${runId}`,
        materials: [{ rawMaterialId: rmA.body.id, quantity: 2, unit: 'kg' }]
      });
    expect(compA.status).toBe(201);
    manufacturerAData.componentId = compA.body.id;

    const prodA = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: `Chair A ${runId}`,
        sku: `CHAIR-A-${runId}`,
        components: [{ componentId: compA.body.id, quantity: 1 }],
        labourCost: 50,
        profitType: 'markup',
        profitPercentage: 20
      });
    expect(prodA.status).toBe(201);
    manufacturerAData.productId = prodA.body.id;

    const clientA = await request(app)
      .post('/api/clients')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: `Client A ${runId}`, code: `CA-${runId}` });
    expect(clientA.status).toBe(201);
    manufacturerAData.clientId = clientA.body.id;

    // Register Manufacturer B (isolated test tenant)
    const resB = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Test Manufacturer B ${runId}`,
        name: 'Admin B',
        email: `mfg_b_${runId}@test.com`,
        password: 'TestPassword123!'
      });
    expect(resB.status).toBe(201);
    tokenB = resB.body.token;
    manufacturerBId = resB.body.user.manufacturerId;
  });

  afterAll(async () => {
    // Clean up test tenants in dependency order
    const tenantIds = [manufacturerAId, manufacturerBId].filter(Boolean);
    if (tenantIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.sale.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.costChangeHistory.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.clientPriceHistory.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.clientProductPrice.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.product.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.component.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.client.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.whatIfScenario.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.systemSetting.deleteMany({
        where: {
          OR: tenantIds.map(id => ({ key: { startsWith: `tenant:${id}:` } }))
        }
      });
      await prisma.user.deleteMany({ where: { manufacturerId: { in: tenantIds } } });
      await prisma.manufacturer.deleteMany({ where: { id: { in: tenantIds } } });
    }
    await prisma.$disconnect();
  });

  test('Manufacturer B dashboard should be empty initially', async () => {
    const res = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(200);
    expect(res.body.kpis.totalRawMaterials).toBe(0);
    expect(res.body.kpis.totalProducts).toBe(0);
    expect(res.body.kpis.totalComponents).toBe(0);
    expect(res.body.kpis.totalClients).toBe(0);
  });

  describe('Direct API Security Tests (Cross-Tenant)', () => {
    test('Unauthenticated requests are rejected with 401', async () => {
      const res = await request(app).get('/api/raw-materials');
      expect(res.status).toBe(401);
    });

    test('Manufacturer B cannot read Manufacturer A Raw Material', async () => {
      const res = await request(app)
        .get(`/api/raw-materials/${manufacturerAData.rawMaterialId}`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(res.status).toBe(404);
    });

    test('Manufacturer B cannot update Manufacturer A Component', async () => {
      const res = await request(app)
        .put(`/api/components/${manufacturerAData.componentId}`)
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ name: 'Hacked Component' });
      expect(res.status).toBe(404);
    });

    test('Manufacturer B cannot delete Manufacturer A Product', async () => {
      const res = await request(app)
        .delete(`/api/products/${manufacturerAData.productId}`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(res.status).toBe(404);
    });
  });

  describe('Cross-Tenant Relationship Tests', () => {
    test('Manufacturer B cannot create Component using Manufacturer A Raw Material', async () => {
      const res = await request(app)
        .post('/api/components')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          name: 'Comp B',
          materials: [{ rawMaterialId: manufacturerAData.rawMaterialId, quantity: 1, unit: 'kg' }]
        });
      expect(res.status).toBe(403);
    });

    test('Manufacturer B cannot create Client Price using Manufacturer A Product', async () => {
      const res = await request(app)
        .post('/api/client-prices')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          clientId: manufacturerAData.clientId,
          productId: manufacturerAData.productId,
          sellingPrice: 1000
        });
      expect(res.status).toBe(404);
    });

    test('Manufacturer B cannot record Sale using Manufacturer A Client/Product', async () => {
      const res = await request(app)
        .post('/api/sales')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          clientId: manufacturerAData.clientId,
          productId: manufacturerAData.productId,
          quantity: 5
        });
      expect(res.status).toBe(404);
    });
  });

  describe('Settings, Users, Audit Logs & Privilege Escalation Prevention', () => {
    test('Manufacturer B only sees their own users and audit logs', async () => {
      const usersRes = await request(app)
        .get('/api/settings/users')
        .set('Authorization', `Bearer ${tokenB}`);
      expect(usersRes.status).toBe(200);
      expect(usersRes.body.length).toBe(1);
      expect(usersRes.body[0].manufacturerId).toBe(manufacturerBId);

      const logsRes = await request(app)
        .get('/api/settings/audit-logs')
        .set('Authorization', `Bearer ${tokenB}`);
      expect(logsRes.status).toBe(200);
      expect(logsRes.body.every(l => l.manufacturerId === manufacturerBId)).toBe(true);
    });

    test('Manufacturer Admin cannot create super_admin user (Privilege Escalation blocked)', async () => {
      const res = await request(app)
        .post('/api/settings/users')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          name: 'Escalated Admin',
          email: `escalate_${runId}@test.com`,
          password: 'Password123!',
          role: 'super_admin'
        });
      expect(res.status).toBe(400);
    });

    test('Manufacturer regular user cannot delete products or access /api/settings/users', async () => {
      const createRes = await request(app)
        .post('/api/settings/users')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          name: 'Estimator B',
          email: `estimator_b_${runId}@test.com`,
          password: 'EstimatorPass123!',
          role: 'manufacturer'
        });
      expect(createRes.status).toBe(201);
      expect(createRes.body.manufacturerId).toBe(manufacturerBId);

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: `estimator_b_${runId}@test.com`, password: 'EstimatorPass123!' });
      expect(loginRes.status).toBe(200);
      const estimatorToken = loginRes.body.token;

      const usersRes = await request(app)
        .get('/api/settings/users')
        .set('Authorization', `Bearer ${estimatorToken}`);
      expect(usersRes.status).toBe(403);

      const delRes = await request(app)
        .delete(`/api/products/${manufacturerAData.productId}`)
        .set('Authorization', `Bearer ${estimatorToken}`);
      expect(delRes.status).toBe(403);
    });

    test('Tenant settings update does not leak to another tenant', async () => {
      const putRes = await request(app)
        .put('/api/settings')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ company_name: 'Tenant B Only Corp' });
      expect(putRes.status).toBe(200);

      const getARes = await request(app)
        .get('/api/settings')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(getARes.status).toBe(200);
      expect(getARes.body.company_name).not.toBe('Tenant B Only Corp');
    });
  });

  describe('Client Pricing Upsert & Security', () => {
    test('Manufacturer A can create and update a client price override', async () => {
      const createRes = await request(app)
        .post('/api/client-prices')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          clientId: manufacturerAData.clientId,
          productId: manufacturerAData.productId,
          sellingPrice: 350
        });
      expect(createRes.status).toBe(201);
      expect(createRes.body.sellingPrice).toBe(350);

      const updateRes = await request(app)
        .post('/api/client-prices')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          clientId: manufacturerAData.clientId,
          productId: manufacturerAData.productId,
          sellingPrice: 380
        });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.sellingPrice).toBe(380);
    });

    test('Manufacturer B cannot retrieve A\'s client prices', async () => {
      const res = await request(app)
        .get(`/api/client-prices?clientId=${manufacturerAData.clientId}`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(200);
      expect(res.body.length).toBe(0);
    });
  });

  describe('Price Propagation, Concurrency & Historical Sales Protection', () => {
    test('Historical sales lock costAtSale and remain immutable after raw material price change', async () => {
      // Record a sale for Manufacturer A before price change (Chair A mfg cost = 2*100 + 50 = 250)
      const saleRes = await request(app)
        .post('/api/sales')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          clientId: manufacturerAData.clientId,
          productId: manufacturerAData.productId,
          quantity: 10,
          sellingPrice: 400
        });
      expect(saleRes.status).toBe(201);
      expect(saleRes.body.costAtSale).toBe(250);
      expect(saleRes.body.profit).toBe(1500);

      // Update Steel A price from 100 -> 150
      const priceRes = await request(app)
        .put(`/api/raw-materials/${manufacturerAData.rawMaterialId}/price`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ newPrice: 150, reason: 'Steel hike' });
      expect(priceRes.status).toBe(200);

      // Verify product cost updated to 2*150 + 50 = 350
      const prodAfter = await request(app)
        .get(`/api/products/${manufacturerAData.productId}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(prodAfter.body.manufacturingCost).toBe(350);

      // Verify historical sale still has costAtSale = 250 and profit = 1500
      const salesAfter = await request(app)
        .get('/api/sales')
        .set('Authorization', `Bearer ${tokenA}`);
      const recordedSale = salesAfter.body.find(s => s.id === saleRes.body.id);
      expect(recordedSale.costAtSale).toBe(250);
      expect(recordedSale.profit).toBe(1500);
    });

    test('Concurrent raw material price updates serialize cleanly without lost updates', async () => {
      const rmB = await request(app)
        .post('/api/raw-materials')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ name: `Copper B ${runId}`, category: 'Metal', currentPrice: 100, unit: 'kg' });
      const rmId = rmB.body.id;

      // Fire two concurrent price updates
      const [r1, r2] = await Promise.all([
        request(app)
          .put(`/api/raw-materials/${rmId}/price`)
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ newPrice: 120, reason: 'Update 1' }),
        request(app)
          .put(`/api/raw-materials/${rmId}/price`)
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ newPrice: 140, reason: 'Update 2' })
      ]);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);

      const historyRes = await request(app)
        .get(`/api/raw-materials/${rmId}/history`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(historyRes.status).toBe(200);
      // Initial + 2 updates = 3 history entries, and the final entry's previousPrice equals the 2nd entry's newPrice
      expect(historyRes.body.length).toBe(3);
      expect(historyRes.body[2].previousPrice).toBe(historyRes.body[1].newPrice);
    });
  });
});
