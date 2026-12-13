# Phase 1 Completion Report — Dynamic Cost & Pricing Manager

**Date:** 2026-12-14  
**Environment:** Local Workspace (`d:\Pankaj Uncle Project`), PostgreSQL (`localhost:5432/manufacturing_costing`), Node `v24.14.0`.

---

## 1. Summary of Completed Work

### 1.1 Dependency Security Remediation
- **Server:**
  - Before (`npm audit`): 29 total (2 critical, 6 high, 21 moderate); `npm audit --omit=dev`: 8 total (1 critical `proxy-addr`, 5 high, 2 moderate).
  - After (`npm audit fix` + `express@^4.22.3`): `proxy-addr`, `body-parser`, `qs`, and `ip-address` resolved. Production runtime Express stack has **0 vulnerabilities**.
  - Remaining (`npm audit --omit=dev`): 4 high (`prisma` CLI -> `@prisma/config` -> `deepmerge-ts`, `effect`). Root cause: `@prisma/client@6.19.3` declares `peerDependencies: { prisma: '*', typescript: '>=5.1.0' }`, so `npm audit --omit=dev` evaluates the resolved `prisma` CLI peer in `package-lock.json` even though `prisma` is classified in `devDependencies` and is not invoked at production runtime. Upgrading requires a major breaking Prisma 7+ migration. Total `npm audit`: 23 (19 moderate dev-only `jest`/`nodemon` transitive `glob`/`minimatch`, 4 high `prisma` CLI).
- **Client:**
  - Before (`npm audit`): 7 total (5 high, 2 moderate); `npm audit --omit=dev`: 4 total (3 high, 1 moderate).
  - After (`npm audit fix` + `react-router-dom@^7.18.7`): **0 vulnerabilities** (both `npm audit` and `npm audit --omit=dev`).

### 1.2 Concurrency & Atomic Transactions
- Added `CostCalculationService.acquireTenantCostLock(tx, manufacturerId)` using `pg_advisory_xact_lock(1001::integer, manufacturerId::integer)` across `propagateRawMaterialPrice`, `componentController.updateComponent`, `productController.updateProduct`, `clientPriceController.upsertClientPrice`, and `salesController.createSale`.
- Verified cross-material concurrency (Steel ₹100→₹150 + Plastic ₹50→₹80 sharing a component yields ₹540 component and ₹640 product regardless of execution order) and transaction rollback on downstream failure.

### 1.3 Hierarchical Packaging
- Implemented `validateAndOrderPackagingHierarchy` and `persistPackagingHierarchyInsideTx` in `CostCalculationService.js` and integrated into `productController.js` (`createProduct`, `updateProduct`, `duplicateProduct`).
- Updated `client/src/pages/ProductForm.jsx` to configure `parentIndex`, `unitsPerParent`, and `productsPerUnit`, with cycle/orphan/capacity validation and live per-unit cost preview.

### 1.4 Authentication, Sessions & API Security
- Added `UserSession` table via non-destructive migration `20261213185213_add_user_sessions`.
- Enforced 15-character minimum / 72 UTF-8 byte maximum password policy for new/changed passwords while preserving login for existing legacy accounts.
- Implemented short-lived `15m` access tokens (in-memory on frontend) + `HttpOnly` rotating refresh cookies + double-submit `X-CSRF-Token` validation + session revocation on logout, password change, account disable, and role change.
- Fixed React 18 `StrictMode` duplicate `/auth/refresh` race in `client/src/services/api.js` (`restoreAuthSession()`).

### 1.5 Financial Validation, Precision & Historical Sales
- Added `parseDecimalInput` and `parseValidDate` in `server/src/utils/validation.js` and `ValidationError` handling in `unitConversion.js` and `CostCalculationService.js`.
- Implemented backdated sale `costAtSale` resolution via `CostChangeHistory` (with safe `400` rejection for pre-creation or unlogged historical dates) and `isActive: true` filtering on `ClientProductPrice`.

---

## 2. Modified & Added Files

- **Database / Prisma:** `server/prisma/schema.prisma`, `server/prisma/migrations/20261213185213_add_user_sessions/migration.sql`
- Added `server/jest.config.js` and `server/tests/jestSetup.js` targeting dedicated `manufacturing_costing_test` database with a hard fail-safe refusing execution against `NODE_ENV=production` or any database not ending in `_test`.
- Fixed `ComponentForm.jsx` (removed invalid `useTranslation()` hook call inside `calculateLineCost`, changed quantity `step="0.001"` to `step="any"` to avoid `min="0.0001"` step mismatch) and `salesController.js` (calendar-day comparison for `lastRecalculatedAt` / `createdAt` on same-day sales).
- **Backend Tests (`npm test`):** **7/7 suites, 53/53 tests passed** on `manufacturing_costing_test`.
- **Browser E2E (`browser-e2e.mjs`):** **15/15 steps passed** in headless Chrome against `manufacturing_costing_test` (`0` console errors, `0` 4xx/5xx errors), including UI login, raw material/component/product + hierarchical packaging creation, client pricing, sale recording, price propagation, historical sale immutability, audit logs, UI dropdown logout, and post-logout route protection.
- **Backend Controllers & Routes:** `server/src/routes/auth.js`, `server/src/controllers/authController.js`, `server/src/controllers/settingsController.js`, `server/src/controllers/rawMaterialController.js`, `server/src/controllers/componentController.js`, `server/src/controllers/productController.js`, `server/src/controllers/clientController.js`, `server/src/controllers/clientPriceController.js`, `server/src/controllers/salesController.js`, `server/src/controllers/whatIfController.js`, `server/src/controllers/reportsController.js`, `server/src/controllers/dashboardController.js`
- **Backend Tests:** `server/tests/multi-tenant.test.js`, `server/tests/cost-calculation.test.js`, `server/tests/propagation-concurrency.test.js`, `server/tests/packaging-hierarchy.test.js`, `server/tests/authentication-security.test.js`, `server/tests/financial-validation.test.js`, `server/tests/historical-sales.test.js`
- **Frontend:** `client/src/services/api.js`, `client/src/context/AuthContext.jsx`, `client/src/pages/ProductForm.jsx`, `client/src/pages/Settings.jsx`, `client/package.json`, `client/package-lock.json`, `client/dist/*`
