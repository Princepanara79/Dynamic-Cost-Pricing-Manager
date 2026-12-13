const request = require('supertest');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');
const CostCalculationService = require('../src/lib/CostCalculationService');
const { add } = require('../src/utils/decimalUtils');
const { calculateMaterialCost } = require('../src/utils/unitConversion');
const { parseDecimalInput, parseValidDate, ValidationError } = require('../src/utils/validation');

describe('Financial Validation & Decimal Precision', () => {
  const runId = Date.now();
  let token;
  let manufacturerId;

  beforeAll(async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Validation Mfg ${runId}`,
        name: 'Validation Admin',
        email: `val_${runId}@test.com`,
        password: 'ValidationPassword15!'
      });
    token = reg.body.token;
    manufacturerId = reg.body.user.manufacturerId;
  });

  afterAll(async () => {
    if (manufacturerId) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId } });
      await prisma.user.deleteMany({ where: { manufacturerId } });
      await prisma.manufacturer.delete({ where: { id: manufacturerId } });
    }
    await prisma.$disconnect();
  });

  describe('Mandatory Financial Precision Scenarios', () => {
    test('₹100 manufacturing cost with 20% markup = ₹120', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 100,
        profitType: 'markup',
        profitPercentage: 20
      });
      expect(res.sellingPrice.toNumber()).toBe(120);
      expect(res.profit.toNumber()).toBe(20);
    });

    test('₹100 manufacturing cost with 20% target margin = ₹125', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 100,
        profitType: 'margin',
        profitPercentage: 20
      });
      expect(res.sellingPrice.toNumber()).toBe(125);
      expect(res.profit.toNumber()).toBe(25);
    });

    test('₹100 cost and ₹80 selling price = ₹20 loss and negative actual margin remains valid', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 100,
        profitType: 'given',
        givenSellingPrice: 80
      });
      expect(res.sellingPrice.toNumber()).toBe(80);
      expect(res.profit.toNumber()).toBe(-20);
      expect(res.profitMarginPercentage).toBe(-25);
      expect(res.markupPercentage).toBe(-20);
    });

    test('100% target margin is rejected with ValidationError', () => {
      expect(() =>
        CostCalculationService.calculatePricing({
          cost: 100,
          profitType: 'margin',
          profitPercentage: 100
        })
      ).toThrow(ValidationError);
    });

    test('Zero selling prices are handled safely without division by zero', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 100,
        profitType: 'given',
        givenSellingPrice: 0
      });
      expect(res.sellingPrice.toNumber()).toBe(0);
      expect(res.profit.toNumber()).toBe(-100);
      expect(res.profitMarginPercentage).toBe(0);
    });

    test('0.1 + 0.2 produces exact 0.3 without binary float drift', () => {
      expect(add(0.1, 0.2).toNumber()).toBe(0.3);
    });

    test('High-precision unit conversion (333.3333 mg at ₹3000/kg)', () => {
      const cost = calculateMaterialCost('333.3333', 'mg', '3000', 'kg');
      // 333.3333 / 1,000,000 * 3000 = 0.9999999
      expect(cost.toNumber()).toBeCloseTo(0.9999999, 7);
    });
  });

  describe('Input Validation Completeness', () => {
    test('Rejects NaN, Infinity, malformed strings, booleans, negative, and out-of-range values', () => {
      expect(() => parseDecimalInput(NaN, 'price')).toThrow(ValidationError);
      expect(() => parseDecimalInput(Infinity, 'price')).toThrow(ValidationError);
      expect(() => parseDecimalInput('abc', 'price')).toThrow(ValidationError);
      expect(() => parseDecimalInput(true, 'price')).toThrow(ValidationError);
      expect(() => parseDecimalInput(-1, 'price', { min: 0 })).toThrow(ValidationError);
      expect(() => parseDecimalInput('9999999999999.99', 'price')).toThrow(ValidationError);
      expect(() => parseDecimalInput(0, 'qty', { allowZero: false })).toThrow(ValidationError);
      expect(() => parseValidDate('not-a-date', 'date')).toThrow(ValidationError);
    });

    test('Distinguishes zero from missing when required=true', () => {
      expect(parseDecimalInput(0, 'price', { required: true, min: 0 }).toNumber()).toBe(0);
      expect(() => parseDecimalInput(undefined, 'price', { required: true })).toThrow(ValidationError);
      expect(() => parseDecimalInput('', 'price', { required: true })).toThrow(ValidationError);
    });

    test('API rejects malformed raw material price and invalid IDs with 400', async () => {
      const badPrice = await request(app)
        .post('/api/raw-materials')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Bad RM', category: 'Metal', unit: 'kg', currentPrice: 'not-a-number' });
      expect(badPrice.status).toBe(400);

      const badId = await request(app)
        .get('/api/raw-materials/invalid-id')
        .set('Authorization', `Bearer ${token}`);
      expect(badId.status).toBe(400);
    });
  });
});
