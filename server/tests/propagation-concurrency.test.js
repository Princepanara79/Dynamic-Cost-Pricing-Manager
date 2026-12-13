const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');

describe('Cross-Material & Dependent-Resource Concurrency', () => {
  const runId = Date.now();
  let token;
  let manufacturerId;
  let steelId;
  let plasticId;
  let componentId;
  let productId;
  let clientId;

  beforeAll(async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Concurrency Mfg ${runId}`,
        name: 'Concurrency Admin',
        email: `conc_${runId}@test.com`,
        password: 'StrongPassword12345!'
      });
    expect(reg.status).toBe(201);
    token = reg.body.token;
    manufacturerId = reg.body.user.manufacturerId;

    const rmSteel = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Steel ${runId}`, category: 'Metal', unit: 'kg', currentPrice: 100 });
    expect(rmSteel.status).toBe(201);
    steelId = rmSteel.body.id;

    const rmPlastic = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Plastic ${runId}`, category: 'Plastic', unit: 'kg', currentPrice: 50 });
    expect(rmPlastic.status).toBe(201);
    plasticId = rmPlastic.body.id;

    // Shared component: 2kg Steel (2*100=200) + 3kg Plastic (3*50=150) = 350
    const comp = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Shared Comp ${runId}`,
        materials: [
          { rawMaterialId: steelId, quantity: 2, unit: 'kg' },
          { rawMaterialId: plasticId, quantity: 3, unit: 'kg' }
        ]
      });
    expect(comp.status).toBe(201);
    expect(Number(comp.body.currentCost)).toBe(350);
    componentId = comp.body.id;

    // Product: 1x Shared Comp (350) + ₹100 labourCost = ₹450
    const prod = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Shared Prod ${runId}`,
        sku: `CONC-${runId}`,
        components: [{ componentId, quantity: 1 }],
        labourCost: 100,
        profitType: 'markup',
        profitPercentage: 20
      });
    expect(prod.status).toBe(201);
    expect(Number(prod.body.manufacturingCost)).toBe(450);
    productId = prod.body.id;

    const cli = await request(app)
      .post('/api/clients')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Conc Client ${runId}`, code: `CC-${runId}` });
    expect(cli.status).toBe(201);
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

  test('Mandatory Scenario: Concurrent Steel (100->150) and Plastic (50->80) updates yield ₹540 component and ₹640 product', async () => {
    const [resSteel, resPlastic] = await Promise.all([
      request(app)
        .put(`/api/raw-materials/${steelId}/price`)
        .set('Authorization', `Bearer ${token}`)
        .send({ newPrice: 150, reason: 'Steel hike' }),
      request(app)
        .put(`/api/raw-materials/${plasticId}/price`)
        .set('Authorization', `Bearer ${token}`)
        .send({ newPrice: 80, reason: 'Plastic hike' })
    ]);

    expect(resSteel.status).toBe(200);
    expect(resPlastic.status).toBe(200);

    const compAfter = await request(app)
      .get(`/api/components/${componentId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(compAfter.status).toBe(200);
    // 2 * 150 + 3 * 80 = 300 + 240 = 540
    expect(compAfter.body.currentCost).toBe(540);

    const prodAfter = await request(app)
      .get(`/api/products/${productId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(prodAfter.status).toBe(200);
    // 540 + 100 = 640
    expect(prodAfter.body.manufacturingCost).toBe(640);
    // 640 * 1.2 = 768
    expect(prodAfter.body.recommendedSellingPrice).toBe(768);
  });

  test('Concurrent component update, client pricing, and sale creation remain transactionally consistent', async () => {
    // Run Steel price update (150 -> 200), client price upsert (1000), and sale creation concurrently
    const [priceRes, cpRes, saleRes] = await Promise.all([
      request(app)
        .put(`/api/raw-materials/${steelId}/price`)
        .set('Authorization', `Bearer ${token}`)
        .send({ newPrice: 200, reason: 'Steel further hike' }),
      request(app)
        .post('/api/client-prices')
        .set('Authorization', `Bearer ${token}`)
        .send({ clientId, productId, sellingPrice: 1000 }),
      request(app)
        .post('/api/sales')
        .set('Authorization', `Bearer ${token}`)
        .send({ clientId, productId, quantity: 2, sellingPrice: 1000 })
    ]);

    expect(priceRes.status).toBe(200);
    expect([200, 201]).toContain(cpRes.status);
    expect(saleRes.status).toBe(201);

    // Final product cost: 2*200 + 3*80 + 100 = 400 + 240 + 100 = 740
    const prodAfter = await request(app)
      .get(`/api/products/${productId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(prodAfter.body.manufacturingCost).toBe(740);

    // Sale costAtSale must be either 640 (if ran before price hike) or 740 (if ran after),
    // and its profit must strictly equal revenue - (quantity * costAtSale)
    expect([640, 740]).toContain(saleRes.body.costAtSale);
    expect(saleRes.body.profit).toBe(2000 - 2 * saleRes.body.costAtSale);
  });
});
