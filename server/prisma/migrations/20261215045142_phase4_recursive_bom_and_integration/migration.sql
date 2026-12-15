-- AlterTable
ALTER TABLE "components" ADD COLUMN     "labourCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "machineryCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "overheadCost" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "wastagePct" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "component_dependencies" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "parentComponentId" INTEGER NOT NULL,
    "childComponentId" INTEGER NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'unit',
    "wastagePct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "component_dependencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_materials" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "rawMaterialId" INTEGER NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "unit" TEXT NOT NULL,
    "cost" DECIMAL(65,30) NOT NULL DEFAULT 0,

    CONSTRAINT "product_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_connectors" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'unconfigured',
    "baseUrl" TEXT,
    "webhookSecret" TEXT,
    "fieldMappingJson" JSONB,
    "configJson" JSONB,
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_sync_logs" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "connectorId" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "externalId" TEXT,
    "status" TEXT NOT NULL,
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "errorMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_sync_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_record_mappings" (
    "id" SERIAL NOT NULL,
    "manufacturerId" INTEGER NOT NULL,
    "connectorId" INTEGER NOT NULL,
    "entityType" TEXT NOT NULL,
    "internalId" INTEGER NOT NULL,
    "externalId" TEXT NOT NULL,
    "externalUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_record_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "component_dependencies_manufacturerId_parentComponentId_idx" ON "component_dependencies"("manufacturerId", "parentComponentId");

-- CreateIndex
CREATE INDEX "component_dependencies_manufacturerId_childComponentId_idx" ON "component_dependencies"("manufacturerId", "childComponentId");

-- CreateIndex
CREATE UNIQUE INDEX "component_dependencies_parentComponentId_childComponentId_key" ON "component_dependencies"("parentComponentId", "childComponentId");

-- CreateIndex
CREATE INDEX "product_materials_productId_idx" ON "product_materials"("productId");

-- CreateIndex
CREATE INDEX "product_materials_rawMaterialId_idx" ON "product_materials"("rawMaterialId");

-- CreateIndex
CREATE INDEX "integration_connectors_manufacturerId_provider_idx" ON "integration_connectors"("manufacturerId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connectors_manufacturerId_name_key" ON "integration_connectors"("manufacturerId", "name");

-- CreateIndex
CREATE INDEX "integration_sync_logs_manufacturerId_createdAt_idx" ON "integration_sync_logs"("manufacturerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "integration_sync_logs_manufacturerId_connectorId_idempotenc_key" ON "integration_sync_logs"("manufacturerId", "connectorId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "external_record_mappings_manufacturerId_entityType_internal_idx" ON "external_record_mappings"("manufacturerId", "entityType", "internalId");

-- CreateIndex
CREATE UNIQUE INDEX "external_record_mappings_connectorId_entityType_externalId_key" ON "external_record_mappings"("connectorId", "entityType", "externalId");

-- AddForeignKey
ALTER TABLE "component_dependencies" ADD CONSTRAINT "component_dependencies_parentComponentId_fkey" FOREIGN KEY ("parentComponentId") REFERENCES "components"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "component_dependencies" ADD CONSTRAINT "component_dependencies_childComponentId_fkey" FOREIGN KEY ("childComponentId") REFERENCES "components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_materials" ADD CONSTRAINT "product_materials_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_materials" ADD CONSTRAINT "product_materials_rawMaterialId_fkey" FOREIGN KEY ("rawMaterialId") REFERENCES "raw_materials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_sync_logs" ADD CONSTRAINT "integration_sync_logs_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "integration_connectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_record_mappings" ADD CONSTRAINT "external_record_mappings_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "integration_connectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
