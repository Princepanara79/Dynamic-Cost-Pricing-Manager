-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "billingState" TEXT,
ADD COLUMN     "gstin" TEXT,
ADD COLUMN     "isTaxRegistered" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "placeOfSupply" TEXT,
ADD COLUMN     "shippingState" TEXT;

-- AlterTable
ALTER TABLE "manufacturers" ADD COLUMN     "allowSelfApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "defaultMinMarginPct" DECIMAL(65,30) NOT NULL DEFAULT 15,
ADD COLUMN     "defaultTaxRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "gstRegistered" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "gstin" TEXT,
ADD COLUMN     "logoUrl" TEXT,
ADD COLUMN     "quotationPrefix" TEXT NOT NULL DEFAULT 'QT',
ADD COLUMN     "quotationSeq" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "state" TEXT,
ADD COLUMN     "stateCode" TEXT,
ADD COLUMN     "taxInclusive" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "hsnCode" TEXT,
ADD COLUMN     "isTaxExempt" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "minMarginPct" DECIMAL(65,30),
ADD COLUMN     "taxCategory" TEXT,
ADD COLUMN     "taxRate" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "raw_materials" ADD COLUMN     "code" TEXT,
ADD COLUMN     "minStockLevel" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "onHandQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "reorderLevel" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "reservedQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "weightedAvgCost" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "appliedTierId" INTEGER,
ADD COLUMN     "cgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "grandTotal" DECIMAL(65,30),
ADD COLUMN     "igstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "quotationId" INTEGER,
ADD COLUMN     "sgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "taxRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "taxableAmount" DECIMAL(65,30),
ADD COLUMN     "totalTaxAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "utgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "companyName" TEXT,
    "contactPerson" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT DEFAULT 'India',
    "postalCode" TEXT,
    "gstin" TEXT,
    "paymentTerms" TEXT,
    "leadTimeDays" INTEGER DEFAULT 0,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_materials" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "supplierId" INTEGER NOT NULL,
    "rawMaterialId" INTEGER NOT NULL,
    "supplierMaterialCode" TEXT,
    "unit" TEXT NOT NULL,
    "quotedPrice" DECIMAL(65,30) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "moq" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "orderIncrement" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 0,
    "transportCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "discountPct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "nonRecoverableTaxPct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "additionalCharges" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "paymentTerms" TEXT,
    "effectiveDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiryDate" TIMESTAMP(3),
    "isPreferred" BOOLEAN NOT NULL DEFAULT false,
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_price_history" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "supplierId" INTEGER NOT NULL,
    "rawMaterialId" INTEGER NOT NULL,
    "supplierMaterialId" INTEGER NOT NULL,
    "previousPrice" DECIMAL(65,30) NOT NULL,
    "newPrice" DECIMAL(65,30) NOT NULL,
    "effectiveDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changedByUserId" INTEGER,
    "reason" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "module" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'create_or_update',
    "status" TEXT NOT NULL DEFAULT 'previewed',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "validRows" INTEGER NOT NULL DEFAULT 0,
    "invalidRows" INTEGER NOT NULL DEFAULT 0,
    "createdCount" INTEGER NOT NULL DEFAULT 0,
    "updatedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "payloadJson" JSONB NOT NULL,
    "errorsJson" JSONB,
    "createdByUserId" INTEGER,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profit_margin_rules" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "category" TEXT,
    "productId" INTEGER,
    "clientId" INTEGER,
    "minMarginPct" DECIMAL(65,30) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profit_margin_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_alerts" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "previousValue" DECIMAL(65,30),
    "currentValue" DECIMAL(65,30),
    "thresholdValue" DECIMAL(65,30),
    "suggestedAction" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "acknowledgedByUserId" INTEGER,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_versions" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "snapshotJson" JSONB NOT NULL,
    "previousCost" DECIMAL(65,30),
    "newCost" DECIMAL(65,30) NOT NULL,
    "recommendedPrice" DECIMAL(65,30),
    "reason" TEXT,
    "approvalRequestId" INTEGER,
    "createdByUserId" INTEGER,
    "effectiveDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_policies" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "operationType" TEXT NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "minChangePct" DECIMAL(65,30),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_change_requests" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "requestType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "payloadJson" JSONB NOT NULL,
    "baselineSnapshotJson" JSONB NOT NULL,
    "impactPreviewJson" JSONB NOT NULL,
    "requestedByUserId" INTEGER NOT NULL,
    "reviewedByUserId" INTEGER,
    "reviewNotes" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_tiers" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "clientId" INTEGER,
    "minQuantity" DECIMAL(65,30) NOT NULL,
    "maxQuantity" DECIMAL(65,30),
    "unitPrice" DECIMAL(65,30),
    "discountPct" DECIMAL(65,30),
    "effectiveDate" TIMESTAMP(3),
    "expiryDate" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotations" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "quotationNumber" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "parentQuotationId" INTEGER,
    "clientId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "quotationDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "deliveryTerms" TEXT,
    "paymentTerms" TEXT,
    "notes" TEXT,
    "termsAndConditions" TEXT,
    "isTaxInclusive" BOOLEAN NOT NULL DEFAULT false,
    "placeOfSupply" TEXT,
    "subtotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxableTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cgstTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "sgstTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "utgstTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "igstTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "internalCostTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "convertedSaleIds" JSONB,
    "issuedAt" TIMESTAMP(3),
    "createdByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_items" (
    "id" SERIAL NOT NULL,
    "quotationId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "productName" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "hsnCode" TEXT,
    "description" TEXT,
    "unit" TEXT NOT NULL DEFAULT 'unit',
    "quantity" DECIMAL(65,30) NOT NULL,
    "unitPrice" DECIMAL(65,30) NOT NULL,
    "discountPct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxableAmount" DECIMAL(65,30) NOT NULL,
    "taxRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "sgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "utgstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "igstAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(65,30) NOT NULL,
    "internalUnitCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "appliedTierId" INTEGER,

    CONSTRAINT "quotation_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "production_batches" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "batchNumber" TEXT NOT NULL,
    "productId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "plannedQty" DECIMAL(65,30) NOT NULL,
    "actualGoodQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "rejectedQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "expectedUnitCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "expectedTotalCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualMaterialCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualLabourCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualMachineryCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualElectricityCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualPackagingCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualOverheadCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualTotalCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "actualUnitCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "costVariance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "yieldPct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "startDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completionDate" TIMESTAMP(3),
    "notes" TEXT,
    "createdByUserId" INTEGER,
    "completedByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "production_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batch_material_consumptions" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "batchId" INTEGER NOT NULL,
    "rawMaterialId" INTEGER NOT NULL,
    "plannedQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "issuedQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "returnedQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "netQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "unit" TEXT NOT NULL,
    "issueUnitCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "batch_material_consumptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_transactions" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "rawMaterialId" INTEGER NOT NULL,
    "movementType" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "unit" TEXT NOT NULL,
    "unitCost" DECIMAL(65,30) NOT NULL,
    "totalValue" DECIMAL(65,30) NOT NULL,
    "balanceAfterQty" DECIMAL(65,30) NOT NULL,
    "balanceAfterValue" DECIMAL(65,30) NOT NULL,
    "avgCostAfter" DECIMAL(65,30) NOT NULL,
    "supplierId" INTEGER,
    "batchId" INTEGER,
    "referenceNumber" TEXT,
    "idempotencyKey" TEXT,
    "notes" TEXT,
    "effectiveDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "suppliers_manufacturerId_isArchived_name_idx" ON "suppliers"("manufacturerId", "isArchived", "name");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_manufacturerId_code_key" ON "suppliers"("manufacturerId", "code");

-- CreateIndex
CREATE INDEX "supplier_materials_manufacturerId_rawMaterialId_idx" ON "supplier_materials"("manufacturerId", "rawMaterialId");

-- CreateIndex
CREATE INDEX "supplier_materials_manufacturerId_supplierId_idx" ON "supplier_materials"("manufacturerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_materials_supplierId_rawMaterialId_key" ON "supplier_materials"("supplierId", "rawMaterialId");

-- CreateIndex
CREATE INDEX "supplier_price_history_manufacturerId_supplierId_changedAt_idx" ON "supplier_price_history"("manufacturerId", "supplierId", "changedAt");

-- CreateIndex
CREATE INDEX "supplier_price_history_manufacturerId_rawMaterialId_changed_idx" ON "supplier_price_history"("manufacturerId", "rawMaterialId", "changedAt");

-- CreateIndex
CREATE INDEX "import_jobs_manufacturerId_createdAt_idx" ON "import_jobs"("manufacturerId", "createdAt");

-- CreateIndex
CREATE INDEX "profit_margin_rules_manufacturerId_scope_isActive_idx" ON "profit_margin_rules"("manufacturerId", "scope", "isActive");

-- CreateIndex
CREATE INDEX "business_alerts_manufacturerId_status_severity_idx" ON "business_alerts"("manufacturerId", "status", "severity");

-- CreateIndex
CREATE INDEX "business_alerts_manufacturerId_dedupeKey_status_idx" ON "business_alerts"("manufacturerId", "dedupeKey", "status");

-- CreateIndex
CREATE INDEX "cost_versions_manufacturerId_entityType_entityId_createdAt_idx" ON "cost_versions"("manufacturerId", "entityType", "entityId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "cost_versions_manufacturerId_entityType_entityId_versionNum_key" ON "cost_versions"("manufacturerId", "entityType", "entityId", "versionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "approval_policies_manufacturerId_operationType_key" ON "approval_policies"("manufacturerId", "operationType");

-- CreateIndex
CREATE INDEX "price_change_requests_manufacturerId_status_createdAt_idx" ON "price_change_requests"("manufacturerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "pricing_tiers_manufacturerId_productId_clientId_isActive_idx" ON "pricing_tiers"("manufacturerId", "productId", "clientId", "isActive");

-- CreateIndex
CREATE INDEX "quotations_manufacturerId_status_quotationDate_idx" ON "quotations"("manufacturerId", "status", "quotationDate");

-- CreateIndex
CREATE INDEX "quotations_manufacturerId_clientId_idx" ON "quotations"("manufacturerId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "quotations_manufacturerId_quotationNumber_key" ON "quotations"("manufacturerId", "quotationNumber");

-- CreateIndex
CREATE INDEX "quotation_items_quotationId_idx" ON "quotation_items"("quotationId");

-- CreateIndex
CREATE INDEX "production_batches_manufacturerId_status_startDate_idx" ON "production_batches"("manufacturerId", "status", "startDate");

-- CreateIndex
CREATE UNIQUE INDEX "production_batches_manufacturerId_batchNumber_key" ON "production_batches"("manufacturerId", "batchNumber");

-- CreateIndex
CREATE INDEX "batch_material_consumptions_manufacturerId_rawMaterialId_idx" ON "batch_material_consumptions"("manufacturerId", "rawMaterialId");

-- CreateIndex
CREATE UNIQUE INDEX "batch_material_consumptions_batchId_rawMaterialId_key" ON "batch_material_consumptions"("batchId", "rawMaterialId");

-- CreateIndex
CREATE INDEX "inventory_transactions_manufacturerId_rawMaterialId_effecti_idx" ON "inventory_transactions"("manufacturerId", "rawMaterialId", "effectiveDate");

-- CreateIndex
CREATE INDEX "inventory_transactions_manufacturerId_createdAt_idx" ON "inventory_transactions"("manufacturerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_transactions_manufacturerId_idempotencyKey_key" ON "inventory_transactions"("manufacturerId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "manufacturers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_materials" ADD CONSTRAINT "supplier_materials_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_materials" ADD CONSTRAINT "supplier_materials_rawMaterialId_fkey" FOREIGN KEY ("rawMaterialId") REFERENCES "raw_materials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_price_history" ADD CONSTRAINT "supplier_price_history_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_price_history" ADD CONSTRAINT "supplier_price_history_supplierMaterialId_fkey" FOREIGN KEY ("supplierMaterialId") REFERENCES "supplier_materials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pricing_tiers" ADD CONSTRAINT "pricing_tiers_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pricing_tiers" ADD CONSTRAINT "pricing_tiers_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "manufacturers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "manufacturers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch_material_consumptions" ADD CONSTRAINT "batch_material_consumptions_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "production_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch_material_consumptions" ADD CONSTRAINT "batch_material_consumptions_rawMaterialId_fkey" FOREIGN KEY ("rawMaterialId") REFERENCES "raw_materials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_rawMaterialId_fkey" FOREIGN KEY ("rawMaterialId") REFERENCES "raw_materials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
