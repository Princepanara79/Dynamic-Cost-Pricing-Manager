const fs = require('fs');
const path = require('path');
const writeXlsxFile = require('write-excel-file/universal');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');
const SupplierService = require('../src/services/SupplierService');
const QuotationTaxAndTierService = require('../src/services/QuotationTaxAndTierService');

describe('Phase 3 — Commercial Features & Business Expansion', () => {
  let tokenA;
  let mfgA;
  let userA;
  let tokenB;
  let mfgB;

  beforeAll(async () => {
    const hash = await bcrypt.hash('Phase3TestPass15!', 10);
    mfgA = await prisma.manufacturer.create({
      data: {
        name: `P3 Alpha Mfg ${Date.now()}`,
        state: 'Gujarat',
        stateCode: '24',
        gstRegistered: true,
        gstin: '24AAAAA0000A1Z5',
        defaultTaxRate: 18,
        defaultMinMarginPct: 20,
        allowSelfApproval: true
      }
    });
    userA = await prisma.user.create({
      data: {
        name: 'P3 Alpha Admin',
        email: `p3-alpha-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgA.id
      }
    });
    const loginA = await request(app)
      .post('/api/auth/login')
      .send({ email: userA.email, password: 'Phase3TestPass15!' });
    tokenA = loginA.body.accessToken;

    mfgB = await prisma.manufacturer.create({
      data: { name: `P3 Beta Mfg ${Date.now()}` }
    });
    const userB = await prisma.user.create({
      data: {
        name: 'P3 Beta Admin',
        email: `p3-beta-${Date.now()}@test.com`,
        password: hash,
        role: 'manufacturer_admin',
        manufacturerId: mfgB.id
      }
    });
    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ email: userB.email, password: 'Phase3TestPass15!' });
    tokenB = loginB.body.accessToken;
  });

  afterAll(async () => {
    const mfgIds = [mfgA?.id, mfgB?.id].filter(Boolean);
    if (mfgIds.length > 0) {
      await prisma.inventoryTransaction.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.batchMaterialConsumption.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.productionBatch.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.quotationItem.deleteMany({ where: { quotation: { manufacturerId: { in: mfgIds } } } });
      await prisma.quotation.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.pricingTier.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.supplierPriceHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.supplierMaterial.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.supplier.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.priceChangeRequest.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.approvalPolicy.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.costVersion.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.businessAlert.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.profitMarginRule.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.importJob.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.sale.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.clientProductPrice.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.client.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.costChangeHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.productComponent.deleteMany({ where: { product: { manufacturerId: { in: mfgIds } } } });
      await prisma.product.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.componentMaterial.deleteMany({ where: { component: { manufacturerId: { in: mfgIds } } } });
      await prisma.component.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.rawMaterialPriceHistory.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.auditLog.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.userSession.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.user.deleteMany({ where: { manufacturerId: { in: mfgIds } } });
      await prisma.manufacturer.deleteMany({ where: { id: { in: mfgIds } } });
    }
  });

  test('1. Supplier Management & Effective Procurement Cost (Mandatory 100kg Example + Tenant Isolation)', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'P3 Steel', category: 'Metal', unit: 'kg', currentPrice: 120 }
    });

    const supA = await request(app).post('/api/suppliers').set('Authorization', `Bearer ${tokenA}`)
      .send({ code: 'SUP-A', name: 'Supplier A', leadTimeDays: 3 });
    const supB = await request(app).post('/api/suppliers').set('Authorization', `Bearer ${tokenA}`)
      .send({ code: 'SUP-B', name: 'Supplier B', leadTimeDays: 5 });
    const supC = await request(app).post('/api/suppliers').set('Authorization', `Bearer ${tokenA}`)
      .send({ code: 'SUP-C', name: 'Supplier C', leadTimeDays: 7 });
    expect(supA.status).toBe(201);

    await request(app).post(`/api/suppliers/${supA.body.id}/materials`).set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quotedPrice: 120, unit: 'kg', moq: 50, transportCost: 500 });
    await request(app).post(`/api/suppliers/${supB.body.id}/materials`).set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quotedPrice: 115, unit: 'kg', moq: 100, transportCost: 1200 });
    await request(app).post(`/api/suppliers/${supC.body.id}/materials`).set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quotedPrice: 110, unit: 'kg', moq: 500, transportCost: 800 });

    // Authoritative raw material price remains 120
    const rmCheck = await prisma.rawMaterial.findUnique({ where: { id: rm.id } });
    expect(Number(rmCheck.currentPrice)).toBe(120);

    const cmp = await request(app)
      .get(`/api/suppliers/compare?rawMaterialId=${rm.id}&quantity=100`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cmp.status).toBe(200);
    const byName = Object.fromEntries(cmp.body.suppliers.map((s) => [s.supplierName, s]));
    expect(byName['Supplier A'].totalProcurementCost).toBe(12500);
    expect(byName['Supplier A'].effectiveUnitCost).toBe(125);
    expect(byName['Supplier B'].totalProcurementCost).toBe(12700);
    expect(byName['Supplier B'].effectiveUnitCost).toBe(127);
    expect(byName['Supplier C'].actualPurchaseQtyInMaterialUnit).toBe(500);
    expect(byName['Supplier C'].totalProcurementCost).toBe(55800);
    expect(byName['Supplier C'].effectiveUnitCost).toBe(111.6);
    expect(byName['Supplier C'].excessQty).toBe(400);

    // Tenant B cannot access Tenant A supplier
    const cross = await request(app).get(`/api/suppliers/${supA.body.id}`).set('Authorization', `Bearer ${tokenB}`);
    expect(cross.status).toBe(404);
  });

  test('2. Bulk Price Update, Margin Alerts, Cost Versioning & Rollback (Mandatory Numerical Examples)', async () => {
    const steel = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'BulkSteel', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    const plastic = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'BulkPlastic', category: 'Polymer', unit: 'kg', currentPrice: 50 }
    });
    const compRes = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'BulkSharedComp',
        materials: [
          { rawMaterialId: steel.id, quantity: 2, unit: 'kg' },
          { rawMaterialId: plastic.id, quantity: 3, unit: 'kg' }
        ]
      });
    expect(Number(compRes.body.currentCost)).toBe(350);

    const prodRes = await request(app).post('/api/products').set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'BulkSharedProd',
        sku: `BSP-${Date.now()}`,
        components: [{ componentId: compRes.body.id, quantity: 1 }],
        labourCost: 100,
        profitType: 'markup',
        profitPercentage: 20
      });
    expect(Number(prodRes.body.manufacturingCost)).toBe(450);

    // Preview + Apply bulk update: Steel -> 150, Plastic -> 80 => Comp 540, Prod 640
    const updates = [
      { rawMaterialId: steel.id, newPrice: 150 },
      { rawMaterialId: plastic.id, newPrice: 80 }
    ];
    const prevRes = await request(app).post('/api/bulk-pricing/preview').set('Authorization', `Bearer ${tokenA}`).send({ updates });
    expect(prevRes.status).toBe(200);
    expect(prevRes.body.productImpacts[0].newCost).toBe(640);

    const applyRes = await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates, reason: 'Combined spike' });
    expect(applyRes.status).toBe(200);

    const compAfter = await prisma.component.findUnique({ where: { id: compRes.body.id } });
    const prodAfter = await prisma.product.findUnique({ where: { id: prodRes.body.id } });
    expect(Number(compAfter.currentCost)).toBe(540);
    expect(Number(prodAfter.manufacturingCost)).toBe(640);

    // Margin Alert test: Product cost 100, client price 150 (33.33%), cost rises to 135 -> 10% < 20%
    const alertMat = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'AlertMat', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    const alertComp = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'AlertComp', materials: [{ rawMaterialId: alertMat.id, quantity: 1, unit: 'kg' }] });
    const alertProd = await request(app).post('/api/products').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'AlertProd', sku: `AP-${Date.now()}`, components: [{ componentId: alertComp.body.id, quantity: 1 }] });
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'AlertClient', code: `AC-${Date.now()}` });
    await request(app).post('/api/client-prices').set('Authorization', `Bearer ${tokenA}`)
      .send({ clientId: client.body.id, productId: alertProd.body.id, sellingPrice: 150 });

    await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates: [{ rawMaterialId: alertMat.id, newPrice: 135 }], reason: 'Cost hike' });

    const alertsRes = await request(app).get('/api/alerts?status=new').set('Authorization', `Bearer ${tokenA}`);
    const cpAlert = alertsRes.body.find((a) => a.entityType === 'ClientProductPrice' && a.alertType === 'client_below_target_margin');
    expect(cpAlert).toBeTruthy();
    expect(Number(cpAlert.currentValue)).toBeCloseTo(10, 1);

    // Contractual price preserved at 150
    const cpRow = await prisma.clientProductPrice.findFirst({ where: { clientId: client.body.id, productId: alertProd.body.id } });
    expect(Number(cpRow.sellingPrice)).toBe(150);

    // Cost Versioning & Rollback: 100 -> 150 -> 120 -> restore 100
    const verMat = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'VerMat', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates: [{ rawMaterialId: verMat.id, newPrice: 100 }], reason: 'v1 baseline' });
    await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates: [{ rawMaterialId: verMat.id, newPrice: 150 }], reason: 'v2 spike' });
    await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates: [{ rawMaterialId: verMat.id, newPrice: 120 }], reason: 'v3 partial' });

    const vers = await request(app).get(`/api/cost-versions?entityType=raw_material&entityId=${verMat.id}`).set('Authorization', `Bearer ${tokenA}`);
    const v1 = vers.body.find((v) => Number(v.newCost) === 100);
    const restoreRes = await request(app).post(`/api/cost-versions/${v1.id}/restore`).set('Authorization', `Bearer ${tokenA}`).send({ reason: 'Restore 100' });
    expect(restoreRes.status).toBe(200);

    const versAfter = await request(app).get(`/api/cost-versions?entityType=raw_material&entityId=${verMat.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(versAfter.body.length).toBe(4);
    expect(Number(versAfter.body[0].newCost)).toBe(100);
  });

  test('3. Price Approval Workflow, Stale Protection & CSV Import/Export Formula Guard', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'ApprMat', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'material_price', requiresApproval: true });

    // Direct update blocked when policy requires approval
    const blocked = await request(app).put(`/api/raw-materials/${rm.id}/price`).set('Authorization', `Bearer ${tokenA}`)
      .send({ newPrice: 110 });
    expect(blocked.status).toBe(409);

    // Submit approval request
    const reqRes = await request(app).post('/api/approvals/requests').set('Authorization', `Bearer ${tokenA}`)
      .send({ requestType: 'material_price', updates: [{ rawMaterialId: rm.id, newPrice: 120 }], reason: 'Needs review' });
    expect(reqRes.status).toBe(201);

    const appRes = await request(app).post(`/api/approvals/requests/${reqRes.body.id}/approve`).set('Authorization', `Bearer ${tokenA}`).send({});
    expect(appRes.status).toBe(200);

    // Duplicate approve rejected
    const dupApp = await request(app).post(`/api/approvals/requests/${reqRes.body.id}/approve`).set('Authorization', `Bearer ${tokenA}`).send({});
    expect(dupApp.status).toBe(409);

    // Disable policy for remaining tests
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'material_price', requiresApproval: false });

    // CSV Import Preview + Confirm + Formula-safe Export
    const csvContent = 'name,code,category,unit,currentPrice,minStockLevel,reorderLevel,description\n=SUM(A1) ImpMat,RM-IMP-1,Metal,kg,95.5,10,20,Imported row';
    const prevImp = await request(app)
      .post('/api/import-export/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'raw_materials')
      .attach('file', Buffer.from(csvContent, 'utf8'), 'test_materials.csv');
    expect(prevImp.status).toBe(200);
    expect(prevImp.body.validRows).toBe(1);

    const confImp = await request(app).post(`/api/import-export/confirm/${prevImp.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(confImp.status).toBe(200);
    expect(confImp.body.createdCount).toBe(1);

    // Duplicate confirm rejected
    const dupConf = await request(app).post(`/api/import-export/confirm/${prevImp.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(dupConf.status).toBe(400);

    // Export escapes '=SUM(A1) ImpMat' with leading quote
    const expRes = await request(app).get('/api/import-export/export?module=raw_materials&format=csv').set('Authorization', `Bearer ${tokenA}`);
    expect(expRes.status).toBe(200);
    expect(expRes.text).toContain("'=SUM(A1) ImpMat");
  });

  test('4. Quantity Pricing Tiers, GST Calculations, Quotations, A4 PDF & Sale Conversion', async () => {
    // GST unit checks (18% examples)
    const ex = QuotationTaxAndTierService.calculateLineTax({ quantity: 1, unitPrice: 1000, taxRate: 18, manufacturerState: 'Gujarat', placeOfSupply: 'Gujarat' });
    expect(ex.taxableAmount).toBe(1000);
    expect(ex.cgstAmount).toBe(90);
    expect(ex.sgstAmount).toBe(90);
    expect(ex.lineTotal).toBe(1180);

    const inter = QuotationTaxAndTierService.calculateLineTax({ quantity: 1, unitPrice: 1000, taxRate: 18, manufacturerState: 'Gujarat', placeOfSupply: 'Maharashtra' });
    expect(inter.igstAmount).toBe(180);
    expect(inter.lineTotal).toBe(1180);

    const inc = QuotationTaxAndTierService.calculateLineTax({ quantity: 1, unitPrice: 1180, taxRate: 18, isTaxInclusive: true, manufacturerState: 'Gujarat', placeOfSupply: 'Gujarat' });
    expect(inc.taxableAmount).toBe(1000);
    expect(inc.taxAmount).toBe(180);

    const disc = QuotationTaxAndTierService.calculateLineTax({ quantity: 1, unitPrice: 1000, discountPct: 10, taxRate: 18, manufacturerState: 'Gujarat', placeOfSupply: 'Gujarat' });
    expect(disc.discountAmount).toBe(100);
    expect(disc.taxableAmount).toBe(900);
    expect(disc.taxAmount).toBe(162);
    expect(disc.lineTotal).toBe(1062);

    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'QtMat', category: 'Metal', unit: 'kg', currentPrice: 70 }
    });
    const comp = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'QtComp', materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }] });
    const prod = await request(app).post('/api/products').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'QtProd', sku: `QTP-${Date.now()}`, components: [{ componentId: comp.body.id, quantity: 1 }], taxRate: 18, hsnCode: '7326' });
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'QtClient', code: `QTC-${Date.now()}`, billingState: 'Gujarat' });

    // Tier: 100+ -> ₹140
    const tier = await request(app).post('/api/pricing-tiers').set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prod.body.id, minQuantity: 100, unitPrice: 140 });
    expect(tier.status).toBe(201);

    // Overlapping tier rejected
    const overlap = await request(app).post('/api/pricing-tiers').set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prod.body.id, minQuantity: 150, unitPrice: 130 });
    expect(overlap.status).toBe(400);

    // Quotation for 150 units -> resolves ₹140/unit -> ₹21,000 taxable + 18% GST (₹3,780) = ₹24,780
    const qtRes = await request(app).post('/api/quotations').set('Authorization', `Bearer ${tokenA}`)
      .send({ clientId: client.body.id, items: [{ productId: prod.body.id, quantity: 150 }] });
    expect(qtRes.status).toBe(201);
    expect(Number(qtRes.body.taxableTotal)).toBe(21000);
    expect(Number(qtRes.body.taxTotal)).toBe(3780);
    expect(Number(qtRes.body.grandTotal)).toBe(24780);

    // Issue + Generate A4 PDF + Verify sample PDF
    await request(app).patch(`/api/quotations/${qtRes.body.id}/status`).set('Authorization', `Bearer ${tokenA}`).send({ status: 'issued' });
    const pdfRes = await request(app).get(`/api/quotations/${qtRes.body.id}/pdf`).set('Authorization', `Bearer ${tokenA}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.body.slice(0, 4).toString()).toBe('%PDF');
    fs.writeFileSync(path.resolve(__dirname, '../../PHASE_3_SAMPLE_QUOTATION.pdf'), pdfRes.body);

    // Accept & Convert to Sale (and prevent duplicate conversion)
    await request(app).patch(`/api/quotations/${qtRes.body.id}/status`).set('Authorization', `Bearer ${tokenA}`).send({ status: 'accepted' });
    const conv = await request(app).post(`/api/quotations/${qtRes.body.id}/convert-to-sale`).set('Authorization', `Bearer ${tokenA}`).send({});
    expect(conv.status).toBe(201);
    expect(Number(conv.body.sales[0].revenue)).toBe(21000); // Excludes GST!

    const dupConv = await request(app).post(`/api/quotations/${qtRes.body.id}/convert-to-sale`).set('Authorization', `Bearer ${tokenA}`).send({});
    expect(dupConv.status).toBe(409);
  });

  test('5. Inventory Weighted Average, Negative Stock Guard, Production Batch Costing & Break-Even', async () => {
    const rm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'InvSteel', category: 'Metal', unit: 'kg', currentPrice: 100, minStockLevel: 20, reorderLevel: 50 }
    });
    // Opening 100 kg @ 100 = 10,000
    await request(app).post('/api/inventory/receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quantity: 100, actualUnitPrice: 100 });
    // Receipt 50 kg @ 130 = 6,500 -> 150 kg, 16,500 value, avg 110
    const r2 = await request(app).post('/api/inventory/receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quantity: 50, actualUnitPrice: 130 });
    expect(r2.status).toBe(201);
    expect(Number(r2.body.balanceAfterQty)).toBe(150);
    expect(Number(r2.body.avgCostAfter)).toBe(110);

    const comp = await request(app).post('/api/components').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'InvComp', materials: [{ rawMaterialId: rm.id, quantity: 1, unit: 'kg' }] });
    const prod = await request(app).post('/api/products').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'InvProd', sku: `INVP-${Date.now()}`, components: [{ componentId: comp.body.id, quantity: 1 }] });

    // Set expected cost to 45 for exact variance test
    await prisma.product.update({ where: { id: prod.body.id }, data: { manufacturingCost: 45 } });
    const batch = await request(app).post('/api/production-batches').set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prod.body.id, plannedQty: 1000 });
    expect(batch.status).toBe(201);

    // Issue 20 kg -> 2,200 value, 130 kg remaining
    const issue = await request(app).post(`/api/production-batches/${batch.body.id}/issue`).set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quantity: 20 });
    expect(issue.status).toBe(200);
    expect(Number(issue.body.transaction.totalValue)).toBe(2200);
    expect(Number(issue.body.transaction.balanceAfterQty)).toBe(130);

    // Oversell (>130 kg) rejected
    const overIssue = await request(app).post(`/api/production-batches/${batch.body.id}/issue`).set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: rm.id, quantity: 200 });
    expect(overIssue.status).toBe(409);

    // Complete batch: 960 good, 40 rejected, total 48,000 -> 50/good unit, variance 4,800
    const compBatch = await request(app).post(`/api/production-batches/${batch.body.id}/complete`).set('Authorization', `Bearer ${tokenA}`)
      .send({
        actualGoodQty: 960,
        rejectedQty: 40,
        actualMaterialCost: 30000,
        actualLabourCost: 8000,
        actualMachineryCost: 5000,
        actualPackagingCost: 3000,
        actualOverheadCost: 2000
      });
    expect(compBatch.status).toBe(200);
    expect(Number(compBatch.body.actualTotalCost)).toBe(48000);
    expect(Number(compBatch.body.actualUnitCost)).toBe(50);
    expect(Number(compBatch.body.costVariance)).toBe(4800);

    // Duplicate completion rejected
    const dupComp = await request(app).post(`/api/production-batches/${batch.body.id}/complete`).set('Authorization', `Bearer ${tokenA}`)
      .send({ actualGoodQty: 960 });
    expect(dupComp.status).toBe(409);

    // Break-Even Mandatory Example: Fixed 100,000, Price 250, Var 150 -> BEQ 1000, Rev 250,000, Target 50k -> 1500
    const beRes = await request(app).post('/api/break-even/analyze').set('Authorization', `Bearer ${tokenA}`)
      .send({ sellingPrice: 250, variableCostPerUnit: 150, fixedCosts: 100000, targetProfit: 50000 });
    expect(beRes.status).toBe(200);
    expect(beRes.body.breakEvenQuantity).toBe(1000);
    expect(beRes.body.breakEvenRevenue).toBe(250000);
    expect(beRes.body.targetProfitQuantity).toBe(1500);

    // Negative contribution safely handled
    const negBe = await request(app).post('/api/break-even/analyze').set('Authorization', `Bearer ${tokenA}`)
      .send({ sellingPrice: 100, variableCostPerUnit: 150, fixedCosts: 100000 });
    expect(negBe.status).toBe(200);
    expect(negBe.body.hasFiniteBreakEven).toBe(false);
    expect(negBe.body.breakEvenQuantity).toBeNull();

    // Commercial Dashboard
    const dash = await request(app).get('/api/dashboard/commercial').set('Authorization', `Bearer ${tokenA}`);
    expect(dash.status).toBe(200);
    expect(dash.body.procurement.activeSuppliers).toBeGreaterThanOrEqual(3);
  });

  test('6. Complete CSV & XLSX Import/Export (BOM, Packaging, Supplier Materials) & Upload Security', async () => {
    // 1. Download XLSX template & verify valid XLSX binary
    const tplRes = await request(app).get('/api/import-export/template?module=components_bom&format=xlsx').set('Authorization', `Bearer ${tokenA}`).buffer(true).parse((res, cb) => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(tplRes.status).toBe(200);
    expect(tplRes.body.slice(0, 2).toString()).toBe('PK');

    // 2. Reject malformed XLSX & unsupported file type
    const badXlsx = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'raw_materials').attach('file', Buffer.from('not-a-zip'), 'bad.xlsx');
    expect(badXlsx.status).toBe(400);

    const badExt = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'raw_materials').attach('file', Buffer.from('a,b\n1,2'), 'bad.txt');
    expect(badExt.status).toBe(400);

    // 3. Seed base material + supplier for BOM & packaging XLSX/CSV imports
    await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'ImpBOMSteel', code: 'RM-IBS', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    await prisma.supplier.create({
      data: { manufacturerId: mfgA.id, code: 'SUP-IMP', name: 'Imp Supplier' }
    });

    // 3a. XLSX import for supplier_materials
    const smRows = [
      [{ value: 'supplierCode' }, { value: 'materialNameOrCode' }, { value: 'unit' }, { value: 'quotedPrice' }, { value: 'moq' }, { value: 'orderIncrement' }, { value: 'transportCost' }, { value: 'discountPct' }, { value: 'leadTimeDays' }, { value: 'isPreferred' }],
      [{ value: 'SUP-IMP' }, { value: 'RM-IBS' }, { value: 'kg' }, { value: '98' }, { value: '50' }, { value: '10' }, { value: '200' }, { value: '0' }, { value: '4' }, { value: 'true' }]
    ];
    const smXlsxBuf = Buffer.from(await writeXlsxFile(smRows).toArrayBuffer());
    const smPrev = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'supplier_materials').attach('file', smXlsxBuf, 'sup_mats.xlsx');
    expect(smPrev.status).toBe(200);
    expect(smPrev.body.validRows).toBe(1);
    const smConf = await request(app).post(`/api/import-export/confirm/${smPrev.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(smConf.status).toBe(200);
    expect(smConf.body.createdCount).toBe(1);

    // 3b. Cross-tenant ImportJob confirmation rejected
    const crossJob = await request(app).post(`/api/import-export/confirm/${smPrev.body.importJobId}`).set('Authorization', `Bearer ${tokenB}`);
    expect(crossJob.status).toBe(400);

    // 3c. CSV import for components_bom
    const compCsv = 'componentName,materialNameOrCode,quantity,unit,additionalCost,description\nImpBOMFrame,RM-IBS,2,kg,10,Imported BOM frame';
    const cPrev = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'components_bom').attach('file', Buffer.from(compCsv), 'comps.csv');
    expect(cPrev.status).toBe(200);
    const cConf = await request(app).post(`/api/import-export/confirm/${cPrev.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(cConf.status).toBe(200);
    expect(cConf.body.createdCount).toBe(1);

    // 3d. CSV import for products_bom
    const prodCsv = 'sku,name,category,componentName,componentQuantity,labourCost,machineCost,overheadCost,wastagePct,profitType,profitPercentage,hsnCode,taxRate\nSKU-IMP-P1,Imported Product,Industrial,ImpBOMFrame,1,40,0,0,0,markup,25,7326,18';
    const pPrev = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'products_bom').attach('file', Buffer.from(prodCsv), 'prods.csv');
    expect(pPrev.status).toBe(200);
    const pConf = await request(app).post(`/api/import-export/confirm/${pPrev.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(pConf.status).toBe(200);
    expect(pConf.body.createdCount).toBe(1);

    // 3e. CSV import for packaging_hierarchy (2 levels -> 100/50 + 20/10 = 4.00/product)
    const pkgCsv = 'productSku,name,parentName,level,unitCost,unitsPerParent,productsPerUnit\nSKU-IMP-P1,Outer Carton,,0,100,1,50\nSKU-IMP-P1,Inner Box,Outer Carton,1,20,5,10';
    const pkPrev = await request(app).post('/api/import-export/preview').set('Authorization', `Bearer ${tokenA}`)
      .field('module', 'packaging_hierarchy').attach('file', Buffer.from(pkgCsv), 'pkg.csv');
    expect(pkPrev.status).toBe(200);
    const pkConf = await request(app).post(`/api/import-export/confirm/${pkPrev.body.importJobId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(pkConf.status).toBe(200);
    expect(pkConf.body.updatedCount).toBe(1);

    const impProd = await prisma.product.findFirst({ where: { manufacturerId: mfgA.id, sku: 'SKU-IMP-P1' } });
    // Component = 2*100+10 = 210 + labour 40 + pkg 4 = 254
    expect(Number(impProd.packagingCost)).toBe(4);
    expect(Number(impProd.manufacturingCost)).toBe(254);

    // 4. Full XLSX export
    const expXlsx = await request(app).get('/api/import-export/export?module=products&format=xlsx').set('Authorization', `Bearer ${tokenA}`).buffer(true).parse((res, cb) => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(expXlsx.status).toBe(200);
    expect(expXlsx.body.slice(0, 2).toString()).toBe('PK');
  });

  test('7. Approval Bypass, Self-Approval, UTGST, Concurrent Inventory & Full Tenant Isolation', async () => {
    // 1. UTGST intra-state calculation (Chandigarh)
    const utCalc = QuotationTaxAndTierService.calculateLineTax({
      quantity: 1, unitPrice: 1000, taxRate: 18, manufacturerState: 'Chandigarh', placeOfSupply: 'Chandigarh'
    });
    expect(utCalc.cgstAmount).toBe(90);
    expect(utCalc.utgstAmount).toBe(90);
    expect(utCalc.sgstAmount).toBe(0);

    // 2. Concurrent inventory issues against limited stock (50 kg available, two concurrent 40 kg issues)
    const concRm = await prisma.rawMaterial.create({
      data: { manufacturerId: mfgA.id, name: 'ConcInvMat', category: 'Metal', unit: 'kg', currentPrice: 100 }
    });
    await request(app).post('/api/inventory/receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: concRm.id, quantity: 50, actualUnitPrice: 100 });

    const [adj1, adj2] = await Promise.all([
      request(app).post('/api/inventory/adjustments').set('Authorization', `Bearer ${tokenA}`)
        .send({ rawMaterialId: concRm.id, movementType: 'wastage', direction: 'OUT', quantity: 40 }),
      request(app).post('/api/inventory/adjustments').set('Authorization', `Bearer ${tokenA}`)
        .send({ rawMaterialId: concRm.id, movementType: 'wastage', direction: 'OUT', quantity: 40 })
    ]);
    const statuses = [adj1.status, adj2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const rmBal = await prisma.rawMaterial.findUnique({ where: { id: concRm.id } });
    expect(Number(rmBal.onHandQty)).toBe(10);

    // Backdated movement rejected
    const backdated = await request(app).post('/api/inventory/receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({ rawMaterialId: concRm.id, quantity: 10, actualUnitPrice: 100, effectiveDate: '2020-01-01T00:00:00Z' });
    expect(backdated.status).toBe(400);

    // 3. Approval policy enforcement: disable self-approval, enable bulk_material_price & cost_restoration
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'bulk_material_price', requiresApproval: true, allowSelfApproval: false });
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'cost_restoration', requiresApproval: true });

    const bulkQueued = await request(app).post('/api/bulk-pricing/apply').set('Authorization', `Bearer ${tokenA}`)
      .send({ updates: [{ rawMaterialId: concRm.id, newPrice: 140 }] });
    expect(bulkQueued.status).toBe(202);
    expect(bulkQueued.body.requiresApproval).toBe(true);

    // Self-approval blocked when allowSelfApproval = false
    const selfApp = await request(app).post(`/api/approvals/requests/${bulkQueued.body.priceChangeRequest.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`).send({});
    expect(selfApp.status).toBe(403);

    // Tenant B cannot approve Tenant A's request
    const crossApp = await request(app).post(`/api/approvals/requests/${bulkQueued.body.priceChangeRequest.id}/approve`)
      .set('Authorization', `Bearer ${tokenB}`).send({});
    expect(crossApp.status).toBe(404);

    // Reset self-approval for clean state
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'bulk_material_price', requiresApproval: false, allowSelfApproval: true });
    await request(app).put('/api/approvals/policies').set('Authorization', `Bearer ${tokenA}`)
      .send({ operationType: 'cost_restoration', requiresApproval: false });
  });
});
