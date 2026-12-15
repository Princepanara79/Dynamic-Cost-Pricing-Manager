const express = require('express');
const multer = require('multer');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const ctrl = require('../controllers/commercialControlController');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 } // 2 MB max
});

router.use(authenticate);

// Bulk Pricing
router.post('/bulk-pricing/preview', ctrl.previewBulkPricing);
router.post('/bulk-pricing/apply', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.applyBulkPricing);

// Approvals
router.get('/approvals/policies', ctrl.getApprovalPolicies);
router.put('/approvals/policies', authorize(['manufacturer_admin', 'super_admin']), ctrl.upsertApprovalPolicy);
router.get('/approvals/requests', ctrl.listPriceChangeRequests);
router.post('/approvals/requests', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.createPriceChangeRequest);
router.post('/approvals/requests/:id/approve', authorize(['manufacturer_admin', 'super_admin']), ctrl.approveAndApplyRequest);
router.post('/approvals/requests/:id/reject', authorize(['manufacturer_admin', 'super_admin']), ctrl.rejectRequest);

// Cost Versions
router.get('/cost-versions', ctrl.getCostVersions);
router.get('/cost-versions/compare', ctrl.compareCostVersions);
router.post('/cost-versions/:id/preview-restore', ctrl.previewCostRestoration);
router.post('/cost-versions/:id/restore', authorize(['manufacturer_admin', 'super_admin']), ctrl.applyCostRestoration);

// Alerts & Margin Rules
router.get('/alerts', ctrl.getAlerts);
router.post('/alerts/evaluate', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.evaluateAlertsNow);
router.patch('/alerts/:id/status', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.updateAlertStatus);
router.get('/alerts/rules', ctrl.getMarginRules);
router.post('/alerts/rules', authorize(['manufacturer_admin', 'super_admin']), ctrl.upsertMarginRule);
router.delete('/alerts/rules/:id', authorize(['manufacturer_admin', 'super_admin']), ctrl.deleteMarginRule);

// Import / Export
router.get('/import-export/template', ctrl.downloadTemplate);
router.post('/import-export/preview', authorize(['manufacturer_admin', 'super_admin']), upload.single('file'), ctrl.previewImport);
router.post('/import-export/confirm/:id', authorize(['manufacturer_admin', 'super_admin']), ctrl.confirmImport);
router.get('/import-export/jobs', ctrl.getImportJobs);
router.get('/import-export/export', ctrl.exportModuleData);

module.exports = router;
