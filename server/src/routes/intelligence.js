const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const ctrl = require('../controllers/intelligenceController');

router.use(authenticate);

router.post('/break-even/analyze', ctrl.analyzeBreakEven);
router.get('/dashboard/commercial', ctrl.getCommercialDashboard);

module.exports = router;
