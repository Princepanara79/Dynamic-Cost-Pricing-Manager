const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');

describe('Historical Sales, Backdated Cost Resolution & Client Pricing Protection', () => {
  const runId = Date.now();
  let token;
  let manufacturerId;
  let rmId;
  let compId;
  let prodId;
  let clientId;

  beforeAll(async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Historical Mfg ${runId}`,
        name: 'Hist Admin',
        email: `hist_${runId}@test.com`,
        password: 'HistoricalPassword15!'
      });
    token = reg.body.token;
    manufacturerId = reg.body.user.manufacturerId;

    const rm = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Hist Steel ${runId}`, category: 'Metal', unit: 'kg', currentPrice: 100 });
    rmId = rm.body.id;

    const comp = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Hist Comp ${runId}`,
        materials: [{ rawMaterialId: rmId, quantity: 1, unit: 'kg' }]
      });
    compId = comp.body.id;

    const prod = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Hist Prod ${runId}`,
        sku: `HIST-${runId}`,
        components: [{ componentId: compId, quantity: 1 }],
        profitType: 'markup',
        profitPercentage: 20
      });
    prodId = prod.body.id;

    // Backdate product createdAt to Nov 25, 2026
    await prisma.product.update({
      where: { id: prodId },
      data: {
        createdAt: new Date('2026-11-25T00:00:00.000Z'),
        lastRecalculatedAt: new Date('2026-11-25T00:00:00.000Z')
      }
    });

    const cli = await request(app)
      .post('/api/clients')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Hist Client ${runId}`, code: `HC-${runId}` });
    clientId = cli.body.id;
  });

  afterAll(async () => {
    if (manufacturerId) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId } });
      await prisma.sale.deleteMany({ where: { manufacturerId } });
      await prisma.costChangeHistory.deleteMany({ where: { manufacturerId } });
      await prisma.clientPriceHistory.deleteMany({ where: { manufacturerId } });
      await prisma.clientProductPrice.deleteMany({ where: { manufacturerId } });
      await prisma.product.deleteMany({ where: { manufacturerId } });
      await prisma.component.deleteMany({ where: { manufacturerId } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId } });
      await prisma.client.deleteMany({ where: { manufacturerId } });
      await prisma.user.deleteMany({ where: { manufacturerId } });
      await prisma.manufacturer.delete({ where: { id: manufacturerId } });
    }
    await prisma.$disconnect();
  });

  test('Backdated sale on Dec 1 resolves historical cost (₹100) after Dec 10 increase to ₹150', async () => {
    // Increase raw material price 100 -> 150
    const priceRes = await request(app)
      .put(`/api/raw-materials/${rmId}/price`)
      .set('Authorization', `Bearer ${token}`)
      .send({ newPrice: 150, reason: 'Dec 10 hike' });
    expect(priceRes.status).toBe(200);

    // Set the CostChangeHistory timestamp to Dec 10, 2026
    await prisma.costChangeHistory.updateMany({
      where: { productId: prodId, manufacturerId },
      data: { changedAt: new Date('2026-12-10T10:00:00.000Z') }
    });

    // Record a sale dated Dec 1, 2026 (before Dec 10 hike)
    const saleRes = await request(app)
      .post('/api/sales')
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientId,
        productId: prodId,
        quantity: 4,
        sellingPrice: 200,
        date: '2026-12-01T10:00:00.000Z'
      });

    expect(saleRes.status).toBe(201);
    expect(saleRes.body.costAtSale).toBe(100);
    expect(saleRes.body.totalCost).toBe(400);
    expect(saleRes.body.profit).toBe(400);
  });

  test('Rejects backdated sale prior to product creation date', async () => {
    const res = await request(app)
      .post('/api/sales')
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientId,
        productId: prodId,
        quantity: 1,
        sellingPrice: 200,
        date: '2026-11-01T00:00:00.000Z'
      });
    expect(res.status).toBe(400);
  });

  test('Inactive client pricing is not applied to new sales, and agreed prices remain intact on cost changes', async () => {
    const cpRes = await request(app)
      .post('/api/client-prices')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, productId: prodId, sellingPrice: 220 });
    expect([200, 201]).toContain(cpRes.status);

    // Update raw material price to 180 -> product cost 180, agreed client sellingPrice stays 220
    await request(app)
      .put(`/api/raw-materials/${rmId}/price`)
      .set('Authorization', `Bearer ${token}`)
      .send({ newPrice: 180, reason: 'Further hike' });

    const pricesAfter = await request(app)
      .get(`/api/client-prices?clientId=${clientId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(pricesAfter.body[0].sellingPrice).toBe(220);
    expect(pricesAfter.body[0].profit).toBe(40); // 220 - 180 = 40

    // Deactivate client price
    await prisma.clientProductPrice.update({
      where: { id: cpRes.body.id },
      data: { isActive: false }
    });

    // New sale without explicit sellingPrice should use product's recommendedSellingPrice (180 * 1.2 = 216), NOT inactive 220
    const saleRes = await request(app)
      .post('/api/sales')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, productId: prodId, quantity: 1 });
    expect(saleRes.status).toBe(201);
    expect(saleRes.body.sellingPrice).toBe(216);
  });

  test('Deleting product or client with historical sales archives instead of destroying records', async () => {
    const delProd = await request(app)
      .delete(`/api/products/${prodId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delProd.status).toBe(200);
    expect(delProd.body.archived).toBe(true);

    const delClient = await request(app)
      .delete(`/api/clients/${clientId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delClient.status).toBe(200);
    expect(delClient.body.archived).toBe(true);
  });
});
