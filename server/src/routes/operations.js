const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const ctrl = require('../controllers/operationsController');

router.use(authenticate);

// Inventory
router.get('/inventory/stock', ctrl.getInventoryStock);
router.get('/inventory/movements', ctrl.getInventoryMovements);
router.post('/inventory/receipts', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.recordPurchaseReceipt);
router.post('/inventory/adjustments', authorize(['manufacturer_admin', 'super_admin']), ctrl.recordStockAdjustment);

// Production Batches
router.get('/production-batches', ctrl.getProductionBatches);
router.post('/production-batches', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.createProductionBatch);
router.post('/production-batches/:id/issue', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.issueMaterialToBatch);
router.post('/production-batches/:id/return', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.returnMaterialFromBatch);
router.post('/production-batches/:id/complete', authorize(['manufacturer_admin', 'super_admin']), ctrl.completeProductionBatch);

module.exports = router;
