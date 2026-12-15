const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const {
  getSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  archiveSupplier,
  upsertSupplierMaterial,
  compareSuppliersForMaterial,
  proposeMaterialPriceFromSupplier
} = require('../controllers/supplierController');

router.use(authenticate);

router.get('/compare', compareSuppliersForMaterial);
router.post('/propose-price', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), proposeMaterialPriceFromSupplier);

router.get('/', getSuppliers);
router.get('/:id', getSupplierById);
router.post('/', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), createSupplier);
router.put('/:id', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), updateSupplier);
router.delete('/:id', authorize(['manufacturer_admin', 'super_admin']), archiveSupplier);
router.post('/:id/materials', authorize(['manufacturer_admin', 'manufacturer', 'super_admin']), upsertSupplierMaterial);

module.exports = router;
