const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');
const CostCalculationService = require('../src/lib/CostCalculationService');
const { ValidationError } = require('../src/utils/validation');

describe('Packaging Hierarchy Persistence & Numerical Accuracy', () => {
  const runId = Date.now();
  let token;
  let manufacturerId;
  let componentId;

  beforeAll(async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Packaging Mfg ${runId}`,
        name: 'Packaging Admin',
        email: `pkg_${runId}@test.com`,
        password: 'StrongPassword12345!'
      });
    expect(reg.status).toBe(201);
    token = reg.body.token;
    manufacturerId = reg.body.user.manufacturerId;

    const rm = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Cardboard ${runId}`, category: 'Packaging', unit: 'kg', currentPrice: 50 });
    const comp = await request(app)
      .post('/api/components')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Base Unit ${runId}`,
        materials: [{ rawMaterialId: rm.body.id, quantity: 2, unit: 'kg' }]
      });
    componentId = comp.body.id; // 100
  });

  afterAll(async () => {
    if (manufacturerId) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId } });
      await prisma.costChangeHistory.deleteMany({ where: { manufacturerId } });
      await prisma.product.deleteMany({ where: { manufacturerId } });
      await prisma.component.deleteMany({ where: { manufacturerId } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId } });
      await prisma.user.deleteMany({ where: { manufacturerId } });
      await prisma.manufacturer.delete({ where: { id: manufacturerId } });
    }
    await prisma.$disconnect();
  });

  test('Mandatory Test Case 1: 240-product hierarchy yields 215/240 = ₹0.8958 per finished product', () => {
    const perProduct = CostCalculationService.calculatePackagingCostPerProduct([
      { name: 'Outer Carton', parentIndex: null, unitCost: 120, unitsPerParent: 1, productsPerUnit: 240 },
      { name: 'Inner Box', parentIndex: 0, unitCost: 10, unitsPerParent: 8, productsPerUnit: 30 },
      { name: 'Carton Tape & Liner', parentIndex: 0, unitCost: 15, unitsPerParent: 1, productsPerUnit: 240 }
    ]);
    // 120/240 + 10/30 + 15/240 = 0.5 + 0.333333... + 0.0625 = 0.8958333... -> 0.8958
    expect(perProduct.toNumber()).toBeCloseTo(0.8958, 4);
  });

  test('Mandatory Test Case 2: 50-product hierarchy yields 350/50 = ₹7 per finished product', () => {
    const perProduct = CostCalculationService.calculatePackagingCostPerProduct([
      { name: 'Outer Carton', parentIndex: null, unitCost: 100, unitsPerParent: 1, productsPerUnit: 50 },
      { name: 'Inner Box', parentIndex: 0, unitCost: 30, unitsPerParent: 5, productsPerUnit: 10 },
      { name: 'Individual Wrapper', parentIndex: 1, unitCost: 2, unitsPerParent: 1, productsPerUnit: 1 }
    ]);
    // 100/50 + 30/10 + 2/1 = 2 + 3 + 2 = 7
    expect(perProduct.toNumber()).toBe(7);
  });

  test('Rejects circular, self-referencing, orphan, zero-capacity, and negative-cost packaging', () => {
    // Circular: 0 -> 1 -> 0
    expect(() =>
      CostCalculationService.validateAndOrderPackagingHierarchy([
        { name: 'A', parentIndex: 1, unitCost: 10, unitsPerParent: 1, productsPerUnit: 1 },
        { name: 'B', parentIndex: 0, unitCost: 10, unitsPerParent: 1, productsPerUnit: 1 }
      ])
    ).toThrow(ValidationError);

    // Self-reference
    expect(() =>
      CostCalculationService.validateAndOrderPackagingHierarchy([
        { name: 'Self', parentIndex: 0, unitCost: 10, unitsPerParent: 1, productsPerUnit: 1 }
      ])
    ).toThrow(ValidationError);

    // Orphan parentId
    expect(() =>
      CostCalculationService.validateAndOrderPackagingHierarchy([
        { name: 'Orphan', parentId: 999999, unitCost: 10, unitsPerParent: 1, productsPerUnit: 1 }
      ])
    ).toThrow(ValidationError);

    // Zero / negative capacity
    expect(() =>
      CostCalculationService.calculatePackagingCostPerProduct([
        { name: 'ZeroCap', unitCost: 10, unitsPerParent: 0, productsPerUnit: 1 }
      ])
    ).toThrow(ValidationError);

    // Negative unitCost
    expect(() =>
      CostCalculationService.calculatePackagingCostPerProduct([
        { name: 'NegCost', unitCost: -5, unitsPerParent: 1, productsPerUnit: 1 }
      ])
    ).toThrow(ValidationError);

    // Parent-child capacity inconsistency (4 * 10 = 40 != 50)
    expect(() =>
      CostCalculationService.validateAndOrderPackagingHierarchy([
        { name: 'Outer', parentIndex: null, unitCost: 100, unitsPerParent: 1, productsPerUnit: 50 },
        { name: 'Inner', parentIndex: 0, unitCost: 30, unitsPerParent: 4, productsPerUnit: 10 }
      ])
    ).toThrow(ValidationError);

    // Child capacity exceeding parent (6 * 10 = 60 > 50)
    expect(() =>
      CostCalculationService.validateAndOrderPackagingHierarchy([
        { name: 'Outer', parentIndex: null, unitCost: 100, unitsPerParent: 1, productsPerUnit: 50 },
        { name: 'Inner', parentIndex: 0, unitCost: 30, unitsPerParent: 6, productsPerUnit: 10 }
      ])
    ).toThrow(ValidationError);
  });

  test('Persists, updates, and duplicates parentId hierarchy through Product API', async () => {
    // Create product with 3-level hierarchy
    const createRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Packaged Prod ${runId}`,
        sku: `PKG-${runId}`,
        components: [{ componentId, quantity: 1 }], // 100
        packagingConfigs: [
          { name: 'Outer Carton', parentIndex: null, unitCost: 100, unitsPerParent: 1, productsPerUnit: 50 },
          { name: 'Inner Box', parentIndex: 0, unitCost: 30, unitsPerParent: 5, productsPerUnit: 10 },
          { name: 'Wrapper', parentIndex: 1, unitCost: 2, unitsPerParent: 1, productsPerUnit: 1 }
        ],
        profitType: 'markup',
        profitPercentage: 0
      });

    expect(createRes.status).toBe(201);
    const prodId = createRes.body.id;
    expect(Number(createRes.body.packagingCost)).toBe(7);
    expect(Number(createRes.body.manufacturingCost)).toBe(107);

    const configs = createRes.body.packagingConfig;
    const outer = configs.find(c => c.name === 'Outer Carton');
    const inner = configs.find(c => c.name === 'Inner Box');
    const wrapper = configs.find(c => c.name === 'Wrapper');
    expect(outer.parentId).toBeNull();
    expect(outer.level).toBe(0);
    expect(inner.parentId).toBe(outer.id);
    expect(inner.level).toBe(1);
    expect(wrapper.parentId).toBe(inner.id);
    expect(wrapper.level).toBe(2);

    // Duplicate product and verify parentId hierarchy is cloned with new IDs
    const dupRes = await request(app)
      .post(`/api/products/${prodId}/duplicate`)
      .set('Authorization', `Bearer ${token}`);
    expect(dupRes.status).toBe(201);
    const dupOuter = dupRes.body.packagingConfig.find(c => c.name === 'Outer Carton');
    const dupInner = dupRes.body.packagingConfig.find(c => c.name === 'Inner Box');
    expect(dupOuter.id).not.toBe(outer.id);
    expect(dupInner.parentId).toBe(dupOuter.id);

    // Update product packaging (remove Wrapper, change Outer Carton)
    const updRes = await request(app)
      .put(`/api/products/${prodId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Packaged Prod ${runId}`,
        sku: `PKG-${runId}`,
        components: [{ componentId, quantity: 1 }],
        packagingConfigs: [
          { name: 'Outer Carton', parentIndex: null, unitCost: 100, unitsPerParent: 1, productsPerUnit: 50 },
          { name: 'Inner Box', parentIndex: 0, unitCost: 30, unitsPerParent: 5, productsPerUnit: 10 }
        ],
        profitType: 'markup',
        profitPercentage: 0
      });
    expect(updRes.status).toBe(200);
    expect(Number(updRes.body.packagingCost)).toBe(5);
    expect(Number(updRes.body.manufacturingCost)).toBe(105);
  });
});
