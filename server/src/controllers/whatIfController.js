const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal, calculatePercentageChange } = require('../utils/decimalUtils');
const { getTenantContext } = require('../middleware/auth');
const { parsePositiveInt, parseDecimalInput } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

const parseJsonField = (val) => {
  if (val === null || val === undefined) return {};
  if (typeof val === 'string') {
    try { return JSON.parse(val); } catch { return {}; }
  }
  return val;
};

// POST /api/what-if/simulate
const simulateCost = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const parsedProductId = parsePositiveInt(req.body.productId, 'productId');

    const product = await prisma.product.findFirst({
      where: { id: parsedProductId, manufacturerId },
      include: {
        components: {
          include: {
            component: {
              include: {
                materials: {
                  include: { rawMaterial: true }
                }
              }
            }
          }
        },
        packagingConfig: true
      }
    });

    if (!product) {
      return res.status(404).json({ error: 'Product not found or access denied' });
    }

    const simulation = CostCalculationService.simulateProductCost(product, req.body);
    res.json(simulation);
  } catch (error) {
    next(error);
  }
};

// GET /api/what-if/scenarios
const getScenarios = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { search } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const where = { manufacturerId };
    if (search && String(search).trim()) {
      where.name = { contains: String(search).trim(), mode: 'insensitive' };
    }

    const [scenarios, totalRecords] = await Promise.all([
      prisma.whatIfScenario.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(isPaginated ? { skip, take } : {})
      }),
      isPaginated ? prisma.whatIfScenario.count({ where }) : Promise.resolve(0)
    ]);

    const formatted = scenarios.map(s => ({
      ...s,
      parameters: parseJsonField(s.parameters),
      results: parseJsonField(s.results)
    }));

    if (isPaginated) {
      return res.json(buildPaginatedResponse(formatted, totalRecords, page, limit));
    }

    res.json(formatted);
  } catch (error) {
    next(error);
  }
};

// POST /api/what-if/scenarios
const saveScenario = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const { name, description, parameters, results } = req.body;
    if (!name) {
      return res.status(400).json({ error: 'Scenario name is required' });
    }

    const scenario = await prisma.whatIfScenario.create({
      data: {
        manufacturerId,
        name,
        description,
        parameters: parameters || {},
        results: results || {}
      }
    });

    res.status(201).json({
      ...scenario,
      parameters: parseJsonField(scenario.parameters),
      results: parseJsonField(scenario.results)
    });
  } catch (error) {
    next(error);
  }
};

// DELETE /api/what-if/scenarios/:id
const deleteScenario = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const id = parsePositiveInt(req.params.id, 'scenarioId');
    
    const existing = await prisma.whatIfScenario.findFirst({
      where: { id, manufacturerId }
    });
    
    if (!existing) {
      return res.status(404).json({ error: 'Scenario not found or access denied' });
    }
    
    await prisma.whatIfScenario.delete({ where: { id } });
    res.json({ message: 'Scenario deleted successfully' });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  simulateCost,
  getScenarios,
  saveScenario,
  deleteScenario
};
