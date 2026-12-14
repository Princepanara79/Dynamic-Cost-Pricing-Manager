const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');
const CostCalculationService = require('../src/lib/CostCalculationService');

describe('Phase 2 — Pagination, Aggregations, Packaging & Same-Day Historical Sales', () => {
  let tokenA;
  let mfgA;
  let tokenB;
  let mfgB;

  beforeAll(async () => {
    const hash = await bcrypt.hash('TestPass123456789!', 10);

    mfgA = await prisma.manufacturer.create({
      data: { name: `P2 Alpha Mfg ${Date.now()}` }
    });
    const userA = await prisma.user.create({
      data: {
        name: 'Alpha Admin',
        email: `p2-alpha-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgA.id
      }
    });

    mfgB = await prisma.manufacturer.create({
      data: { name: `P2 Beta Mfg ${Date.now()}` }
    });
    const userB = await prisma.user.create({
      data: {
        name: 'Beta Admin',
        email: `p2-beta-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgB.id
      }
    });

    const loginA = await request(app)
      .post('/api/auth/login')
      .send({ email: userA.email, password: 'TestPass123456789!' });
    tokenA = loginA.body.accessToken;

    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ email: userB.email, password: 'TestPass123456789!' });
    tokenB = loginB.body.accessToken;

    // Seed 12 raw materials for Tenant A, 3 for Tenant B
    for (let i = 1; i <= 12; i++) {
      await prisma.rawMaterial.create({
        data: {
          manufacturerId: mfgA.id,
          name: `P2 Steel Grade ${String(i).padStart(2, '0')}`,
          category: i % 2 === 0 ? 'Metal' : 'Polymer',
          unit: 'kg',
          currentPrice: 100 + i * 10
        }
      });
    }
    for (let i = 1; i <= 3; i++) {
      await prisma.rawMaterial.create({
        data: {
          manufacturerId: mfgB.id,
          name: `Beta Alloy ${i}`,
          category: 'Metal',
          unit: 'kg',
          currentPrice: 200
        }
      });
    }
  });

  afterAll(async () => {
    const mfgIds = [mfgA?.id, mfgB?.id].filter(Boolean);
    if (mfgIds.length > 0) {
      await prisma.sale.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.clientProductPrice.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.client.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.costChangeHistory.deleteMany({ where: { product: { manufacturerId: { in: mfgIds } } } });
      await prisma.packagingConfig.deleteMany({ where: { product: { manufacturerId: { in: mfgIds } } } });
      await prisma.productComponent.deleteMany({ where: { product: { manufacturerId: { in: mfgIds } } } });
      await prisma.product.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.componentMaterial.deleteMany({ where: { component: { manufacturerId: { in: mfgIds } } } });
      await prisma.component.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.rawMaterialPriceHistory.deleteMany({ where: { rawMaterial: { manufacturerId: { in: mfgIds } } } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.auditLog.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.userSession.deleteMany({ where: { user: { manufacturerId: { in: mfgIds } } } });
      await prisma.user.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.manufacturer.deleteMany({ where: { id: { in: mfgIds } } });
    }
  });

  test('Pagination metadata, boundaries, max limit enforcement, search & tenant-scoped counts', async () => {
    // Legacy array response when page/limit omitted
    const legacyRes = await request(app)
      .get('/api/raw-materials')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(legacyRes.status).toBe(200);
    expect(Array.isArray(legacyRes.body)).toBe(true);
    expect(legacyRes.body.length).toBe(12);

    // Page 1, limit 5
    const p1 = await request(app)
      .get('/api/raw-materials?page=1&limit=5&sortBy=name&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(p1.status).toBe(200);
    expect(p1.body.data.length).toBe(5);
    expect(p1.body.pagination).toEqual({
      page: 1,
      limit: 5,
      totalRecords: 12,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false
    });

    // Page 3 (partial last page: 2 items)
    const p3 = await request(app)
      .get('/api/raw-materials?page=3&limit=5&sortBy=name&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(p3.status).toBe(200);
    expect(p3.body.data.length).toBe(2);
    expect(p3.body.pagination.hasNextPage).toBe(false);
    expect(p3.body.pagination.hasPreviousPage).toBe(true);

    // Beyond last page returns empty data with accurate totalRecords
    const p4 = await request(app)
      .get('/api/raw-materials?page=4&limit=5')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(p4.status).toBe(200);
    expect(p4.body.data.length).toBe(0);
    expect(p4.body.pagination.totalRecords).toBe(12);

    // Max page size enforcement (limit=500 capped at 100)
    const maxRes = await request(app)
      .get('/api/raw-materials?page=1&limit=500')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(maxRes.status).toBe(200);
    expect(maxRes.body.pagination.limit).toBe(100);

    // Invalid page/limit rejected with 400
    const badPage = await request(app)
      .get('/api/raw-materials?page=0&limit=5')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(badPage.status).toBe(400);

    // Case-insensitive search + invalid sortBy safely falls back
    const searchRes = await request(app)
      .get('/api/raw-materials?page=1&limit=10&search=grade%2005&sortBy=__proto__')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.length).toBe(1);
    expect(searchRes.body.data[0].name).toBe('P2 Steel Grade 05');

    // Tenant B sees only its 3 materials
    const bRes = await request(app)
      .get('/api/raw-materials?page=1&limit=10')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(bRes.status).toBe(200);
    expect(bRes.body.pagination.totalRecords).toBe(3);
  });

  test('Packaging hierarchy: updating unitsPerParent recalculates cost & duplicate preserves hierarchy', async () => {
    const rmRes = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Pack Base Material', category: 'Metal', unit: 'kg', currentPrice: 10 });
    const compRes = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Pack Base Comp',
        materials: [{ rawMaterialId: rmRes.body.id, quantity: 1, unit: 'kg' }]
      });

    // Create product with 2-level packaging: Outer Carton (100) -> 5 Inner Boxes (20 each, 10 products/box)
    // Total products = 50; Total packaging = 100 + 5*20 = 200; Per product = 4.00
    // Component = 10 -> manufacturingCost = 14.00
    const createRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Pack Hierarchy Test',
        sku: `PKG-P2-${Date.now()}`,
        components: [{ componentId: compRes.body.id, quantity: 1 }],
        packagingConfigs: [
          {
            packagingType: 'OUTER_CARTON',
            name: 'Master Carton',
            parentIndex: null,
            unitCost: 100,
            unitsPerParent: 1,
            productsPerUnit: 50
          },
          {
            parentIndex: 0,
            packagingType: 'INNER_BOX',
            name: 'Inner Box',
            unitCost: 20,
            unitsPerParent: 5,
            productsPerUnit: 10
          }
        ]
      });
    expect(createRes.status).toBe(201);
    expect(Number(createRes.body.packagingCost)).toBeCloseTo(4, 4);
    expect(Number(createRes.body.manufacturingCost)).toBeCloseTo(14, 4);

    const carton = createRes.body.packagingConfig.find(p => p.name === 'Master Carton');
    const inner = createRes.body.packagingConfig.find(p => p.name === 'Inner Box');
    expect(inner.parentId).toBe(carton.id);

    // Update unitsPerParent from 5 to 10 (10 inner boxes * 10 products = 100 products; carton 100 + 10*20 = 300; 300/100 = 3.00)
    const updateRes = await request(app)
      .put(`/api/products/${createRes.body.id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Pack Hierarchy Test',
        sku: createRes.body.sku,
        components: [{ componentId: compRes.body.id, quantity: 1 }],
        packagingConfigs: [
          {
            packagingType: 'OUTER_CARTON',
            name: 'Master Carton',
            parentIndex: null,
            unitCost: 100,
            unitsPerParent: 1,
            productsPerUnit: 100
          },
          {
            parentIndex: 0,
            packagingType: 'INNER_BOX',
            name: 'Inner Box',
            unitCost: 20,
            unitsPerParent: 10,
            productsPerUnit: 10
          }
        ]
      });
    expect(updateRes.status).toBe(200);
    expect(Number(updateRes.body.packagingCost)).toBeCloseTo(3, 4);
    expect(Number(updateRes.body.manufacturingCost)).toBeCloseTo(13, 4);

    // Duplicate product and verify parentId hierarchy is preserved (remapped to new IDs)
    const dupRes = await request(app)
      .post(`/api/products/${createRes.body.id}/duplicate`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(dupRes.status).toBe(201);
    const dupCarton = dupRes.body.packagingConfig.find(p => p.name === 'Master Carton');
    const dupInner = dupRes.body.packagingConfig.find(p => p.name === 'Inner Box');
    expect(dupCarton.id).not.toBe(carton.id);
    expect(dupInner.parentId).toBe(dupCarton.id);
    expect(Number(dupRes.body.packagingCost)).toBeCloseTo(3, 4);
  });

  test('Same-day historical sales resolve exact timestamp cost & dashboard/analytics stay accurate across pagination', async () => {
    const rmRes = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'SameDay Copper', category: 'Metal', unit: 'kg', currentPrice: 100 });
    const compRes = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'SameDay Coil',
        materials: [{ rawMaterialId: rmRes.body.id, quantity: 1, unit: 'kg' }]
      });
    const prodRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'SameDay Motor',
        sku: `SD-MTR-${Date.now()}`,
        components: [{ componentId: compRes.body.id, quantity: 1 }],
        markupPercent: 20
      });
    expect(prodRes.status).toBe(201);

    // Backdate product & initial cost history to 09:00 AM today
    const today = new Date();
    const t09 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 9, 0, 0);
    const t11 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 11, 0, 0);
    const t14 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 0, 0);
    const t15 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 0, 0);

    await prisma.product.update({
      where: { id: prodRes.body.id },
      data: { createdAt: t09 }
    });

    // Update material price to 150 at 14:00 today
    const priceRes = await request(app)
      .put(`/api/raw-materials/${rmRes.body.id}/price`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ newPrice: 150, reason: 'Afternoon spike' });
    expect(priceRes.status).toBe(200);

    // Adjust the latest CostChangeHistory changedAt to 14:00 today so 11:00 AM precedes it
    const latestHist = await prisma.costChangeHistory.findFirst({
      where: { productId: prodRes.body.id },
      orderBy: { id: 'desc' }
    });
    await prisma.costChangeHistory.update({
      where: { id: latestHist.id },
      data: { changedAt: t14 }
    });

    const clientRes = await request(app)
      .post('/api/clients')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'SameDay Client', code: `SDC-${Date.now()}` });

    // Record sale for 11:00 AM today (before 14:00 hike) -> costAtSale must be 100
    const morningSale = await request(app)
      .post('/api/sales')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        clientId: clientRes.body.id,
        productId: prodRes.body.id,
        quantity: 2,
        sellingPrice: 140,
        date: t11.toISOString()
      });
    expect(morningSale.status).toBe(201);
    expect(Number(morningSale.body.costAtSale)).toBe(100);

    // Record sale for 15:00 PM today (after 14:00 hike) -> costAtSale must be 150
    const afternoonSale = await request(app)
      .post('/api/sales')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        clientId: clientRes.body.id,
        productId: prodRes.body.id,
        quantity: 3,
        sellingPrice: 200,
        date: t15.toISOString()
      });
    expect(afternoonSale.status).toBe(201);
    expect(Number(afternoonSale.body.costAtSale)).toBe(150);

    // Paginated sales list with limit=1 returns 1 row, but analytics & dashboard return full totals
    const pagedSales = await request(app)
      .get('/api/sales?page=1&limit=1')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(pagedSales.status).toBe(200);
    expect(pagedSales.body.data.length).toBe(1);
    expect(pagedSales.body.pagination.totalRecords).toBe(2);

    const analyticsRes = await request(app)
      .get('/api/sales/analytics')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(analyticsRes.status).toBe(200);
    // Revenue = 2*140 + 3*200 = 880; Cost = 2*100 + 3*150 = 650; Profit = 230
    expect(analyticsRes.body.summary.totalRevenue).toBeCloseTo(880, 2);
    expect(analyticsRes.body.summary.totalCost).toBeCloseTo(650, 2);
    expect(analyticsRes.body.summary.totalProfit).toBeCloseTo(230, 2);
    expect(analyticsRes.body.summary.totalUnits).toBe(5);
  });

  test('Deterministic sorting tie-breaker when multiple records share equal sort values', async () => {
    const tiePrices = [250, 250, 250, 250, 250];
    const createdIds = [];
    for (let i = 0; i < tiePrices.length; i++) {
      const rm = await prisma.rawMaterial.create({
        data: {
          manufacturerId: mfgA.id,
          name: `TieMat ${i}`,
          category: 'TieCat',
          unit: 'kg',
          currentPrice: tiePrices[i]
        }
      });
      createdIds.push(rm.id);
    }

    const p1 = await request(app)
      .get('/api/raw-materials?page=1&limit=2&category=TieCat&sortBy=currentPrice&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);
    const p2 = await request(app)
      .get('/api/raw-materials?page=2&limit=2&category=TieCat&sortBy=currentPrice&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);
    const p3 = await request(app)
      .get('/api/raw-materials?page=3&limit=2&category=TieCat&sortBy=currentPrice&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);

    const seenIds = [
      ...p1.body.data.map(r => r.id),
      ...p2.body.data.map(r => r.id),
      ...p3.body.data.map(r => r.id)
    ];
    expect(seenIds.length).toBe(5);
    expect(new Set(seenIds).size).toBe(5);
    expect(seenIds).toEqual(createdIds);
  });

  test('Multi-chunk (>500) batch price propagation updates all chunks & rolls back atomically on chunk failure', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'BatchRM', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    const comp = await prisma.component.create({
      data: {
        manufacturerId: mfgA.id,
        name: 'BatchComp',
        currentCost: 100,
        materials: { create: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg', cost: 100 }] }
      }
    });

    // Seed 505 products (> 500 chunk boundary)
    const prods = await prisma.product.createManyAndReturn({
      data: Array.from({ length: 505 }, (_, i) => ({
        manufacturerId: mfgA.id,
        name: `BatchProd ${i}`,
        sku: `BP-${Date.now()}-${i}`,
        materialCost: 100,
        manufacturingCost: 100,
        profitType: 'markup',
        profitPercentage: 20,
        recommendedSellingPrice: 120
      })),
      select: { id: true }
    });
    await prisma.productComponent.createMany({
      data: prods.map(p => ({ productId: p.id, componentId: comp.id, quantity: 1, cost: 100 }))
    });

    const client = await prisma.client.create({
      data: { manufacturerId: mfgA.id, name: 'BatchClient', code: `BC-${Date.now()}` }
    });
    await prisma.clientProductPrice.create({
      data: {
        manufacturerId: mfgA.id,
        clientId: client.id,
        productId: prods[504].id,
        sellingPrice: 150,
        profit: 50,
        markup: 50,
        profitMargin: 33.33
      }
    });

    // 1. Multi-chunk success (100 -> 125)
    const okRes = await request(app)
      .put(`/api/raw-materials/${rm.id}/price`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ newPrice: 125, reason: 'Multi-chunk test' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.result.affectedProducts.length).toBe(505);

    const sampleLast = await prisma.product.findUnique({ where: { id: prods[504].id } });
    expect(Number(sampleLast.manufacturingCost)).toBe(125);
    const cpAfter = await prisma.clientProductPrice.findFirst({ where: { productId: prods[504].id, clientId: client.id } });
    expect(Number(cpAfter.sellingPrice)).toBe(150); // Contractual price preserved
    expect(Number(cpAfter.profit)).toBe(25); // 150 - 125

    const histCountBeforeFail = await prisma.costChangeHistory.count({ where: { manufacturerId: mfgA.id } });

    // 2. Inject failure on 2nd batch chunk (simulated DB error after 1st 500-row chunk)
    const origBatch = CostCalculationService.batchExecuteChunks;
    let callNum = 0;
    const spy = jest.spyOn(CostCalculationService, 'batchExecuteChunks').mockImplementation(async (items, chunkSize, fn) => {
      callNum++;
      // Fail on the 2nd chunk of the product UPDATE (items.length === 505)
      if (items.length === 505 && callNum >= 2) {
        let chunkIdx = 0;
        for (let i = 0; i < items.length; i += chunkSize) {
          if (chunkIdx === 1) {
            throw new Error('Simulated chunk 2 failure');
          }
          await fn(items.slice(i, i + chunkSize));
          chunkIdx++;
        }
        return;
      }
      return origBatch.call(CostCalculationService, items, chunkSize, fn);
    });

    try {
      const failRes = await request(app)
        .put(`/api/raw-materials/${rm.id}/price`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ newPrice: 200, reason: 'Should rollback' });
      expect(failRes.status).toBe(500);

      // Verify full atomic rollback (RM price, chunk 1 product[0], chunk 2 product[504], and history)
      const rmAfterFail = await prisma.rawMaterial.findUnique({ where: { id: rm.id } });
      expect(Number(rmAfterFail.currentPrice)).toBe(125);
      const p0AfterFail = await prisma.product.findUnique({ where: { id: prods[0].id } });
      expect(Number(p0AfterFail.manufacturingCost)).toBe(125);
      const p504AfterFail = await prisma.product.findUnique({ where: { id: prods[504].id } });
      expect(Number(p504AfterFail.manufacturingCost)).toBe(125);
      const histCountAfterFail = await prisma.costChangeHistory.count({ where: { manufacturerId: mfgA.id } });
      expect(histCountAfterFail).toBe(histCountBeforeFail);
    } finally {
      spy.mockRestore();
    }
  });
});
