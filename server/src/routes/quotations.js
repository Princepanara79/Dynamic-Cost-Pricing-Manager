const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const ctrl = require('../controllers/quotationController');

router.use(authenticate);

// Pricing Tiers
router.get('/pricing-tiers', ctrl.getPricingTiers);
router.post('/pricing-tiers', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.createPricingTier);
router.delete('/pricing-tiers/:id', authorize(['manufacturer_admin', 'super_admin']), ctrl.deletePricingTier);
router.get('/pricing-tiers/resolve', ctrl.resolvePricePreview);

// Tax Config
router.get('/tax-config', ctrl.getTaxConfig);
router.put('/tax-config', authorize(['manufacturer_admin', 'super_admin']), ctrl.updateTaxConfig);

// Quotations
router.get('/quotations', ctrl.getQuotations);
router.get('/quotations/:id', ctrl.getQuotationById);
router.post('/quotations', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.createQuotation);
router.patch('/quotations/:id/status', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.updateQuotationStatus);
router.get('/quotations/:id/pdf', ctrl.downloadQuotationPdf);
router.post('/quotations/:id/convert-to-sale', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), ctrl.convertQuotationToSales);

module.exports = router;
