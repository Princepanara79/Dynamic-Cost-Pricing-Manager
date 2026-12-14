-- DropIndex
DROP INDEX "audit_logs_manufacturerId_idx";

-- DropIndex
DROP INDEX "client_product_prices_manufacturerId_idx";

-- DropIndex
DROP INDEX "clients_manufacturerId_idx";

-- DropIndex
DROP INDEX "components_manufacturerId_idx";

-- DropIndex
DROP INDEX "products_manufacturerId_idx";

-- DropIndex
DROP INDEX "raw_materials_manufacturerId_idx";

-- DropIndex
DROP INDEX "sales_manufacturerId_idx";

-- DropIndex
DROP INDEX "user_sessions_userId_idx";

-- CreateIndex
CREATE INDEX "audit_logs_manufacturerId_createdAt_idx" ON "audit_logs"("manufacturerId", "createdAt");

-- CreateIndex
CREATE INDEX "client_product_prices_manufacturerId_clientId_idx" ON "client_product_prices"("manufacturerId", "clientId");

-- CreateIndex
CREATE INDEX "client_product_prices_manufacturerId_productId_idx" ON "client_product_prices"("manufacturerId", "productId");

-- CreateIndex
CREATE INDEX "clients_manufacturerId_isArchived_name_idx" ON "clients"("manufacturerId", "isArchived", "name");

-- CreateIndex
CREATE INDEX "component_materials_componentId_idx" ON "component_materials"("componentId");

-- CreateIndex
CREATE INDEX "component_materials_rawMaterialId_idx" ON "component_materials"("rawMaterialId");

-- CreateIndex
CREATE INDEX "components_manufacturerId_isArchived_name_idx" ON "components"("manufacturerId", "isArchived", "name");

-- CreateIndex
CREATE INDEX "cost_change_history_productId_manufacturerId_changedAt_idx" ON "cost_change_history"("productId", "manufacturerId", "changedAt");

-- CreateIndex
CREATE INDEX "packaging_configs_productId_idx" ON "packaging_configs"("productId");

-- CreateIndex
CREATE INDEX "packaging_configs_parentId_idx" ON "packaging_configs"("parentId");

-- CreateIndex
CREATE INDEX "product_components_productId_idx" ON "product_components"("productId");

-- CreateIndex
CREATE INDEX "product_components_componentId_idx" ON "product_components"("componentId");

-- CreateIndex
CREATE INDEX "products_manufacturerId_isArchived_name_idx" ON "products"("manufacturerId", "isArchived", "name");

-- CreateIndex
CREATE INDEX "raw_material_price_history_rawMaterialId_changedAt_idx" ON "raw_material_price_history"("rawMaterialId", "changedAt");

-- CreateIndex
CREATE INDEX "raw_materials_manufacturerId_category_idx" ON "raw_materials"("manufacturerId", "category");

-- CreateIndex
CREATE INDEX "raw_materials_manufacturerId_isArchived_name_idx" ON "raw_materials"("manufacturerId", "isArchived", "name");

-- CreateIndex
CREATE INDEX "sales_manufacturerId_date_idx" ON "sales"("manufacturerId", "date");

-- CreateIndex
CREATE INDEX "sales_manufacturerId_clientId_idx" ON "sales"("manufacturerId", "clientId");

-- CreateIndex
CREATE INDEX "sales_manufacturerId_productId_date_idx" ON "sales"("manufacturerId", "productId", "date");

-- CreateIndex
CREATE INDEX "user_sessions_userId_expiresAt_idx" ON "user_sessions"("userId", "expiresAt");
