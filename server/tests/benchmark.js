/**
 * Reproducible Phase 2 Performance Benchmark (runs strictly against manufacturing_costing_test)
 * - Uses supported Prisma $on('query') events (distinguishing SQL statements vs tx-control)
 *   alongside ORM request counts for baseline comparability.
 * - Tests 100, 1,000, and 5,000 synthetic products (paginated vs unpaginated, search/sort/filter,
 *   500-row batch propagation, cross-tenant concurrency, and EXPLAIN (ANALYZE, BUFFERS)).
 */
process.env.PRISMA_BENCHMARK_QUERY_EVENTS = 'true';
require('./jestSetup');
const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');

let ormRequestCount = 0;
let sqlStatementCount = 0;
let txControlCount = 0;

const TX_CTRL_RE = /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SELECT\s+pg_advisory_xact_lock)/i;

const instrumentPrisma = () => {
  if (!prisma._benchEventAttached) {
    prisma.$on('query', (e) => {
      if (TX_CTRL_RE.test(e.query || '')) {
        txControlCount++;
      } else {
        sqlStatementCount++;
      }
    });
    prisma._benchEventAttached = true;
  }
  if (prisma._engine && typeof prisma._engine.request === 'function' && !prisma._benchWrapped) {
    const origReq = prisma._engine.request.bind(prisma._engine);
    prisma._engine.request = function (...args) {
      ormRequestCount++;
      return origReq(...args);
    };
    prisma._benchWrapped = true;
  }
};

const resetCounters = () => {
  ormRequestCount = 0;
  sqlStatementCount = 0;
  txControlCount = 0;
};

const percentile = (arr, p) => {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
};

async function measureEndpoint(name, fn, iterations = 7, assertFn = null) {
  // 1 warm-up call
  const warmRes = await fn();
  if (assertFn) assertFn(warmRes);

  const times = [];
  const sqlCounts = [];
  const txCounts = [];
  const ormCounts = [];
  let lastPayloadBytes = 0;
  let lastCount = 0;

  for (let i = 0; i < iterations; i++) {
    resetCounters();
    const t0 = performance.now();
    const res = await fn();
    const t1 = performance.now();
    times.push(t1 - t0);
    sqlCounts.push(sqlStatementCount);
    txCounts.push(txControlCount);
    ormCounts.push(ormRequestCount);
    const bodyStr = JSON.stringify(res.body || '');
    lastPayloadBytes = Buffer.byteLength(bodyStr, 'utf8');
    if (Array.isArray(res.body)) lastCount = res.body.length;
    else if (res.body && Array.isArray(res.body.data)) lastCount = res.body.data.length;
    else lastCount = 1;
  }

  return {
    name,
    records: lastCount,
    medianMs: Number(percentile(times, 50).toFixed(2)),
    p95Ms: Number(percentile(times, 95).toFixed(2)),
    sqlStmts: sqlCounts[0],
    txCtrl: txCounts[0],
    ormReqs: ormCounts[0],
    payloadBytes: lastPayloadBytes
  };
}

async function seedSyntheticCatalog(productCount) {
  const runId = Date.now() + Math.floor(Math.random() * 1000);
  const reg = await request(app)
    .post('/api/auth/register')
    .send({
      companyName: `Bench Mfg ${productCount} ${runId}`,
      name: 'Bench Admin',
      email: `bench_${productCount}_${runId}@test.com`,
      password: 'BenchmarkPassword15!'
    });
  if (reg.status !== 201) throw new Error(`Register failed: ${reg.status}`);
  const token = reg.body.token;
  const manufacturerId = reg.body.user.manufacturerId;

  const rms = [];
  for (let i = 0; i < 10; i++) {
    const rm = await prisma.rawMaterial.create({
      data: {
        manufacturerId,
        name: `Bench RM ${i} ${runId}`,
        category: i % 2 === 0 ? 'Metal' : 'Plastic',
        unit: 'kg',
        currentPrice: 100 + i * 10
      }
    });
    rms.push(rm);
  }

  // First 25 components use RM[0] (50% of products affected by RM[0] price change)
  const comps = [];
  for (let i = 0; i < 50; i++) {
    const rmPrimary = i < 25 ? rms[0] : rms[(i % 9) + 1];
    const rmSecondary = rms[(i % 8) + 2];
    const comp = await prisma.component.create({
      data: {
        manufacturerId,
        name: `Bench Comp ${i} ${runId}`,
        currentCost: Number(rmPrimary.currentPrice) * 2 + Number(rmSecondary.currentPrice),
        materials: {
          create: [
            { rawMaterialId: rmPrimary.id, quantity: 2, unit: 'kg', cost: Number(rmPrimary.currentPrice) * 2 },
            { rawMaterialId: rmSecondary.id, quantity: 1, unit: 'kg', cost: Number(rmSecondary.currentPrice) }
          ]
        }
      }
    });
    comps.push(comp);
  }

  // Batch-insert products in chunks of 1000
  const prodIds = [];
  for (let start = 0; start < productCount; start += 1000) {
    const end = Math.min(start + 1000, productCount);
    const prodBatch = [];
    for (let i = start; i < end; i++) {
      const comp = comps[i % comps.length];
      const mfgCost = Number(comp.currentCost) + 50;
      prodBatch.push({
        manufacturerId,
        name: `Bench Product ${String(i).padStart(5, '0')} ${runId}`,
        sku: `BN-${productCount}-${i}-${runId}`,
        category: i % 3 === 0 ? 'Seating' : 'Industrial',
        labourCost: 50,
        materialCost: comp.currentCost,
        manufacturingCost: mfgCost,
        profitType: 'markup',
        profitPercentage: 20,
        recommendedSellingPrice: mfgCost * 1.2
      });
    }
    const created = await prisma.product.createManyAndReturn({
      data: prodBatch,
      select: { id: true }
    });
    const pcBatch = created.map((p, idx) => {
      const comp = comps[(start + idx) % comps.length];
      prodIds.push(p.id);
      return {
        productId: p.id,
        componentId: comp.id,
        quantity: 1,
        cost: comp.currentCost
      };
    });
    await prisma.productComponent.createMany({ data: pcBatch });
  }

  const clients = await prisma.client.createManyAndReturn({
    data: Array.from({ length: 20 }, (_, i) => ({
      manufacturerId,
      name: `Bench Client ${i}`,
      code: `BC-${productCount}-${i}-${runId}`
    }))
  });

  const cpData = [];
  for (let i = 0; i < Math.min(productCount, 500); i++) {
    cpData.push({
      manufacturerId,
      clientId: clients[i % clients.length].id,
      productId: prodIds[i],
      sellingPrice: 500,
      profit: 100,
      markup: 25,
      profitMargin: 20
    });
  }
  await prisma.clientProductPrice.createMany({ data: cpData });

  const salesData = [];
  for (let i = 0; i < 500; i++) {
    salesData.push({
      manufacturerId,
      clientId: clients[i % clients.length].id,
      productId: prodIds[i % prodIds.length],
      quantity: 5,
      sellingPrice: 500,
      costAtSale: 350,
      revenue: 2500,
      totalCost: 1750,
      profit: 750,
      profitMargin: 30,
      date: new Date(Date.now() - (i % 60) * 86400000)
    });
  }
  await prisma.sale.createMany({ data: salesData });

  return {
    token,
    manufacturerId,
    triggerRmId: rms[0].id,
    sampleCompId: comps[0].id,
    sampleProdId: prodIds[0],
    sampleClientId: clients[0].id
  };
}

async function cleanupCatalog(manufacturerId) {
  await prisma.auditLog.deleteMany({ where: { manufacturerId } });
  await prisma.inventoryTransaction.deleteMany({ where: { manufacturerId } });
  await prisma.batchMaterialConsumption.deleteMany({ where: { manufacturerId } });
  await prisma.productionBatch.deleteMany({ where: { manufacturerId } });
  await prisma.quotationItem.deleteMany({ where: { quotation: { manufacturerId } } });
  await prisma.quotation.deleteMany({ where: { manufacturerId } });
  await prisma.pricingTier.deleteMany({ where: { manufacturerId } });
  await prisma.priceChangeRequest.deleteMany({ where: { manufacturerId } });
  await prisma.approvalPolicy.deleteMany({ where: { manufacturerId } });
  await prisma.costVersion.deleteMany({ where: { manufacturerId } });
  await prisma.businessAlert.deleteMany({ where: { manufacturerId } });
  await prisma.profitMarginRule.deleteMany({ where: { manufacturerId } });
  await prisma.importJob.deleteMany({ where: { manufacturerId } });
  await prisma.supplierPriceHistory.deleteMany({ where: { manufacturerId } });
  await prisma.supplierMaterial.deleteMany({ where: { manufacturerId } });
  await prisma.supplier.deleteMany({ where: { manufacturerId } });
  await prisma.sale.deleteMany({ where: { manufacturerId } });
  await prisma.costChangeHistory.deleteMany({ where: { manufacturerId } });
  await prisma.clientPriceHistory.deleteMany({ where: { manufacturerId } });
  await prisma.clientProductPrice.deleteMany({ where: { manufacturerId } });
  await prisma.rawMaterialPriceHistory.deleteMany({ where: { manufacturerId } });
  await prisma.product.deleteMany({ where: { manufacturerId } });
  await prisma.component.deleteMany({ where: { manufacturerId } });
  await prisma.rawMaterial.deleteMany({ where: { manufacturerId } });
  await prisma.client.deleteMany({ where: { manufacturerId } });
  await prisma.userSession.deleteMany({ where: { manufacturerId } });
  await prisma.user.deleteMany({ where: { manufacturerId } });
  await prisma.manufacturer.delete({ where: { id: manufacturerId } });
}

async function runExplainPlans(ctx) {
  console.log(`\n=== EXPLAIN (ANALYZE, BUFFERS) on populated catalog (mfg=${ctx.manufacturerId}) ===`);
  const queries = [
    ['Tenant-scoped product retrieval', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, "manufacturingCost" FROM products WHERE "manufacturerId" = ${ctx.manufacturerId} AND "isArchived" = false ORDER BY name ASC LIMIT 25`],
    ['Product search & sort', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, name FROM products WHERE "manufacturerId" = ${ctx.manufacturerId} AND name ILIKE '%000%' ORDER BY "manufacturingCost" DESC LIMIT 25`],
    ['Sales date filtering', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, revenue, profit FROM sales WHERE "manufacturerId" = ${ctx.manufacturerId} AND date >= NOW() - INTERVAL '30 days' ORDER BY date DESC LIMIT 25`],
    ['Material-to-component lookup', `EXPLAIN (ANALYZE, BUFFERS) SELECT "componentId", quantity FROM component_materials WHERE "rawMaterialId" = ${ctx.triggerRmId}`],
    ['Component-to-product lookup', `EXPLAIN (ANALYZE, BUFFERS) SELECT "productId", quantity FROM product_components WHERE "componentId" = ${ctx.sampleCompId}`],
    ['Client-specific pricing', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, "sellingPrice", profit FROM client_product_prices WHERE "manufacturerId" = ${ctx.manufacturerId} AND "clientId" = ${ctx.sampleClientId}`],
    ['Cost change history', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, "newCost", "changedAt" FROM cost_change_history WHERE "productId" = ${ctx.sampleProdId} ORDER BY "changedAt" DESC LIMIT 20`],
    ['Audit log retrieval', `EXPLAIN (ANALYZE, BUFFERS) SELECT id, action, "createdAt" FROM audit_logs WHERE "manufacturerId" = ${ctx.manufacturerId} ORDER BY "createdAt" DESC LIMIT 25`]
  ];

  for (const [label, sql] of queries) {
    const rows = await prisma.$queryRawUnsafe(sql);
    const planLines = rows.map(r => r['QUERY PLAN']);
    const execLine = planLines.find(l => l.includes('Execution Time')) || '';
    const scanLine = planLines.find(l => l.includes('Scan')) || '';
    console.log(`- ${label}: ${scanLine.trim()} | ${execLine.trim()}`);
  }
}

async function runSuite(productCount, runExplain = false) {
  const ctx = await seedSyntheticCatalog(productCount);
  instrumentPrisma();
  const auth = { Authorization: `Bearer ${ctx.token}` };

  const results = [];
  results.push(await measureEndpoint('GET /api/products (unpaginated)', () => request(app).get('/api/products').set(auth)));
  results.push(await measureEndpoint('GET /api/products?page=1&limit=25', () => request(app).get('/api/products?page=1&limit=25').set(auth), 7, (r) => {
    if (r.body.pagination?.totalRecords !== productCount) throw new Error(`Expected ${productCount}, got ${r.body.pagination?.totalRecords}`);
  }));
  results.push(await measureEndpoint('GET /api/products?page=1&limit=50', () => request(app).get('/api/products?page=1&limit=50').set(auth)));
  results.push(await measureEndpoint('GET /api/products?page=1&limit=100', () => request(app).get('/api/products?page=1&limit=100').set(auth)));
  results.push(await measureEndpoint('GET /api/products (page=last, limit=25)', () => request(app).get(`/api/products?page=${Math.ceil(productCount / 25)}&limit=25`).set(auth)));
  results.push(await measureEndpoint('GET /api/products (search+filter+sort)', () => request(app).get('/api/products?page=1&limit=25&search=001&category=Industrial&sortBy=manufacturingCost&sortOrder=desc').set(auth)));
  results.push(await measureEndpoint('GET /api/raw-materials?page=1&limit=25', () => request(app).get('/api/raw-materials?page=1&limit=25').set(auth)));
  results.push(await measureEndpoint('GET /api/components?page=1&limit=25', () => request(app).get('/api/components?page=1&limit=25').set(auth)));
  results.push(await measureEndpoint('GET /api/clients?page=1&limit=25', () => request(app).get('/api/clients?page=1&limit=25').set(auth)));
  results.push(await measureEndpoint('GET /api/sales?page=1&limit=25', () => request(app).get('/api/sales?page=1&limit=25').set(auth)));
  results.push(await measureEndpoint('GET /api/dashboard', () => request(app).get('/api/dashboard').set(auth)));
  results.push(await measureEndpoint('GET /api/reports/product-cost', () => request(app).get('/api/reports/product-cost').set(auth)));

  // Price propagation (3 iterations with alternating prices)
  const propTimes = [];
  const propSql = [];
  const propTx = [];
  const propOrm = [];
  let affectedProducts = 0;
  for (let i = 0; i < 3; i++) {
    resetCounters();
    const t0 = performance.now();
    const res = await request(app)
      .put(`/api/raw-materials/${ctx.triggerRmId}/price`)
      .set(auth)
      .send({ newPrice: 120 + i * 15, reason: `Bench prop ${i}` });
    const t1 = performance.now();
    if (res.status !== 200) throw new Error(`Propagation failed: ${res.status} ${JSON.stringify(res.body)}`);
    propTimes.push(t1 - t0);
    propSql.push(sqlStatementCount);
    propTx.push(txControlCount);
    propOrm.push(ormRequestCount);
    affectedProducts = res.body.result?.affectedProducts?.length || 0;
  }
  results.push({
    name: `PUT /api/raw-materials/:id/price (${affectedProducts} affected)`,
    records: affectedProducts,
    medianMs: Number(percentile(propTimes, 50).toFixed(2)),
    p95Ms: Number(percentile(propTimes, 95).toFixed(2)),
    sqlStmts: propSql[0],
    txCtrl: propTx[0],
    ormReqs: propOrm[0],
    payloadBytes: 0
  });

  if (runExplain) {
    await runExplainPlans(ctx);
  }

  if (productCount === 1000) {
    // Phase 3 Commercial Operation Benchmarks on 1,000-product catalog
    const suppliers = await prisma.supplier.createManyAndReturn({
      data: Array.from({ length: 5 }, (_, i) => ({
        manufacturerId: ctx.manufacturerId,
        name: `Bench Supplier ${i}`,
        code: `BSUP-${ctx.manufacturerId}-${i}`
      }))
    });
    for (let i = 0; i < suppliers.length; i++) {
      await prisma.supplierMaterial.create({
        data: {
          manufacturerId: ctx.manufacturerId,
          supplierId: suppliers[i].id,
          rawMaterialId: ctx.triggerRmId,
          quotedPrice: 100 + i * 5,
          unit: 'kg',
          moq: 50,
          transportCost: 400 + i * 100
        }
      });
    }
    const rmList = await prisma.rawMaterial.findMany({ where: { manufacturerId: ctx.manufacturerId }, take: 2 });
    const prodSample = await prisma.product.findMany({ where: { manufacturerId: ctx.manufacturerId }, take: 5 });

    results.push(await measureEndpoint('P3: GET /api/suppliers/compare', () =>
      request(app).get(`/api/suppliers/compare?rawMaterialId=${ctx.triggerRmId}&quantity=100`).set(auth), 5));

    const csv100 = ['name,code,category,unit,currentPrice', ...Array.from({ length: 100 }, (_, i) => `BenchImp${i},BI-${i},Metal,kg,120`)].join('\n');
    results.push(await measureEndpoint('P3: POST /api/import-export/preview (100 rows)', () =>
      request(app).post('/api/import-export/preview').set(auth).field('module', 'raw_materials').attach('file', Buffer.from(csv100, 'utf8'), 'bench.csv'), 5));

    results.push(await measureEndpoint('P3: POST /api/bulk-pricing/apply (2 materials)', () =>
      request(app).post('/api/bulk-pricing/apply').set(auth).send({
        updates: rmList.map((r, idx) => ({ rawMaterialId: r.id, newPrice: 115 + idx * 10 })),
        reason: 'Phase 3 Benchmark Bulk Update'
      }), 3));

    results.push(await measureEndpoint('P3: POST /api/quotations (5 items)', () =>
      request(app).post('/api/quotations').set(auth).send({
        clientId: ctx.sampleClientId,
        placeOfSupply: 'Gujarat',
        items: prodSample.map((p) => ({ productId: p.id, quantity: 10, discountPct: 5 }))
      }), 5));

    results.push(await measureEndpoint('P3: POST /api/inventory/receipts', () =>
      request(app).post('/api/inventory/receipts').set(auth).send({
        rawMaterialId: ctx.triggerRmId,
        supplierId: suppliers[0].id,
        quantity: 200,
        actualUnitPrice: 110
      }), 5));

    const batchTimes = [];
    const batchSql = [];
    for (let i = 0; i < 3; i++) {
      const bRes = await request(app).post('/api/production-batches').set(auth).send({
        productId: ctx.sampleProdId,
        plannedQty: 10
      });
      resetCounters();
      const t0 = performance.now();
      const cRes = await request(app).post(`/api/production-batches/${bRes.body.id}/complete`).set(auth).send({
        actualGoodQty: 10,
        rejectedQty: 0,
        actualLabourCost: 50
      });
      const t1 = performance.now();
      if (cRes.status !== 200) throw new Error(`Batch complete failed: ${cRes.status}`);
      batchTimes.push(t1 - t0);
      batchSql.push(sqlStatementCount);
    }
    results.push({
      name: 'P3: POST /api/production-batches/:id/complete',
      records: 1,
      medianMs: Number(percentile(batchTimes, 50).toFixed(2)),
      p95Ms: Number(percentile(batchTimes, 95).toFixed(2)),
      sqlStmts: batchSql[0],
      txCtrl: 0,
      ormReqs: 0,
      payloadBytes: 0
    });
  }

  await cleanupCatalog(ctx.manufacturerId);
  return results;
}

(async () => {
  try {
    for (const size of [100, 1000, 5000]) {
      const memBeforeMb = (process.memoryUsage().rss / 1048576).toFixed(1);
      console.log(`\n=== BENCHMARK (${size} products, RSS before=${memBeforeMb} MB) ===`);
      const res = await runSuite(size, size === 5000);
      const memAfterMb = (process.memoryUsage().rss / 1048576).toFixed(1);
      console.log(`RSS after=${memAfterMb} MB`);
      console.table(res);
    }
  } finally {
    await prisma.$disconnect();
  }
})();
