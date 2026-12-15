const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const ctrl = require('../controllers/intelligenceController');

router.use(authenticate);

router.post('/break-even/analyze', ctrl.analyzeBreakEven);
router.get('/dashboard/commercial', ctrl.getCommercialDashboard);
router.get('/intelligence/pricing-recommendations/:productId', ctrl.getPricingRecommendations);
router.get('/intelligence/forecast/material/:rawMaterialId', ctrl.forecastMaterialCost);
router.get('/intelligence/forecast/demand/:productId', ctrl.forecastProductDemand);
router.post('/intelligence/forecast/profitability', ctrl.forecastProfitability);
router.post('/intelligence/sensitivity', ctrl.computeSensitivity);
router.get('/intelligence/bi-insights', ctrl.getBusinessIntelligenceInsights);

module.exports = router;
