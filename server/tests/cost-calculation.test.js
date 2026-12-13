const CostCalculationService = require('../src/lib/CostCalculationService');
const { calculateMaterialCost, convertQuantity } = require('../src/utils/unitConversion');
const { ValidationError } = require('../src/utils/validation');
const prisma = require('../src/lib/prisma');

describe('CostCalculationService & Unit Conversion Accuracy', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('Unit Conversion', () => {
    test('Converts grams to kg accurately', () => {
      const cost = calculateMaterialCost(250, 'gram', 200, 'kg');
      expect(cost.toNumber()).toBe(50);
    });

    test('Converts ml to litre accurately', () => {
      const cost = calculateMaterialCost(500, 'ml', 300, 'litre');
      expect(cost.toNumber()).toBe(150);
    });

    test('Converts dozen to piece accurately', () => {
      const qty = convertQuantity(2, 'dozen', 'piece');
      expect(qty.toNumber()).toBe(24);
    });

    test('Rejects incompatible physical unit dimensions', () => {
      expect(() => calculateMaterialCost(100, 'cm', 200, 'kg')).toThrow(ValidationError);
      expect(() => calculateMaterialCost(100, 'ml', 200, 'kg')).toThrow(ValidationError);
    });
  });

  describe('Packaging Hierarchy & Manufacturing Cost', () => {
    test('Calculates multi-level packaging cost per product accurately', () => {
      const perProduct = CostCalculationService.calculatePackagingCostPerProduct([
        { name: 'Master Carton', unitCost: 120, unitsPerParent: 1, productsPerUnit: 8 },
        { name: 'Foam Wrap', unitCost: 10, unitsPerParent: 1, productsPerUnit: 1 }
      ]);
      expect(perProduct.toNumber()).toBe(25); // (120/8) + (10/1) = 15 + 10 = 25
    });

    test('Rejects zero or negative productsPerUnit in packaging config', () => {
      expect(() =>
        CostCalculationService.calculatePackagingCostPerProduct([
          { name: 'Bad Box', unitCost: 50, unitsPerParent: 1, productsPerUnit: 0 }
        ])
      ).toThrow(ValidationError);
    });

    test('Calculates manufacturing cost with wastage on materialCost', () => {
      const mfg = CostCalculationService.calculateManufacturingCost({
        materialCost: 200,
        labourCost: 50,
        machineCost: 20,
        manufacturingOverhead: 30,
        otherCost: 10,
        packagingCost: 15,
        transportationCost: 5,
        wastagePct: 10
      });
      // wastage = 10% of 200 = 20; total = 200 + 50 + 20 + 30 + 10 + 15 + 5 + 20 = 350
      expect(mfg.wastageCost.toNumber()).toBe(20);
      expect(mfg.totalManufacturingCost.toNumber()).toBe(350);
    });
  });

  describe('Pricing Engine', () => {
    test('Markup pricing calculates selling price and margin accurately', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 200,
        profitType: 'markup',
        profitPercentage: 25
      });
      expect(res.sellingPrice.toNumber()).toBe(250);
      expect(res.profit.toNumber()).toBe(50);
      expect(res.profitMarginPercentage).toBe(20);
    });

    test('Margin pricing calculates selling price accurately', () => {
      const res = CostCalculationService.calculatePricing({
        cost: 200,
        profitType: 'margin',
        profitPercentage: 20
      });
      // 200 / (1 - 0.2) = 250
      expect(res.sellingPrice.toNumber()).toBe(250);
      expect(res.markupPercentage).toBe(25);
    });

    test('Margin >= 100% throws ValidationError (400)', () => {
      expect(() =>
        CostCalculationService.calculatePricing({
          cost: 200,
          profitType: 'margin',
          profitPercentage: 100
        })
      ).toThrow(ValidationError);
    });
  });

  describe('Atomic Transaction Rollback', () => {
    test('Rolls back raw material price update if downstream product update fails', async () => {
      const mfg = await prisma.manufacturer.create({
        data: { name: `Rollback Mfg ${Date.now()}` }
      });
      const rm = await prisma.rawMaterial.create({
        data: {
          manufacturerId: mfg.id,
          name: 'Rollback Steel',
          category: 'Metal',
          unit: 'kg',
          currentPrice: 100
        }
      });
      const comp = await prisma.component.create({
        data: {
          manufacturerId: mfg.id,
          name: 'Rollback Comp',
          currentCost: 100,
          materials: {
            create: { rawMaterialId: rm.id, quantity: 1, unit: 'kg', cost: 100 }
          }
        }
      });
      // Create a product with invalid margin 100% to trigger failure during propagation
      await prisma.product.create({
        data: {
          manufacturerId: mfg.id,
          name: 'Rollback Prod',
          sku: `RB-${Date.now()}`,
          profitType: 'margin',
          profitPercentage: 100,
          components: {
            create: { componentId: comp.id, quantity: 1, cost: 100 }
          }
        }
      });

      await expect(
        CostCalculationService.propagateRawMaterialPrice(rm.id, 200, null, 'Should rollback', mfg.id)
      ).rejects.toThrow(ValidationError);

      // Verify raw material price and component cost were NOT modified
      const rmAfter = await prisma.rawMaterial.findUnique({ where: { id: rm.id } });
      const compAfter = await prisma.component.findUnique({ where: { id: comp.id } });
      expect(Number(rmAfter.currentPrice)).toBe(100);
      expect(Number(compAfter.currentCost)).toBe(100);

      // Cleanup
      await prisma.product.deleteMany({ where: { manufacturerId: mfg.id } });
      await prisma.component.deleteMany({ where: { manufacturerId: mfg.id } });
      await prisma.rawMaterial.deleteMany({ where: { manufacturerId: mfg.id } });
      await prisma.manufacturer.delete({ where: { id: mfg.id } });
    });
  });
});
