# Phase 1 Implementation Plan — Dynamic Cost & Pricing Manager

**Status:** Completed (Local Workspace Baseline)  
**Scope:** PostgreSQL migration, multi-tenant isolation, RBAC & session security, atomic costing & concurrency, hierarchical packaging, financial validation, and Phase 1 test coverage.

---

## 1. Phase 1 Objectives

1. **Database & Multi-Tenant Architecture**
   - Migrate Prisma datasource from SQLite to PostgreSQL (`20260831122823_init`).
   - Scope all tenant-owned models (`RawMaterial`, `Component`, `Product`, `Client`, `ClientProductPrice`, `ClientPriceHistory`, `CostChangeHistory`, `Sale`, `WhatIfScenario`, `AuditLog`) by `manufacturerId`.
   - Add `UserSession` (`20261213185213_add_user_sessions`) for server-side session tracking, refresh-token rotation, and revocation.
2. **Authentication, RBAC & API Security**
   - Enforce `HS256` JWT verification, startup `JWT_SECRET` validation, email normalization, and 15-character minimum password policy (with 72-byte bcrypt limit check).
   - Replace `localStorage` JWTs with short-lived in-memory access tokens (`15m`) + `HttpOnly` rotating refresh cookies + double-submit `X-CSRF-Token` protection.
   - Enforce strict CORS allowlist, `helmet`, `1mb` JSON body limit, and rate limiting.
3. **Atomic Costing & Concurrency**
   - Wrap raw material price propagation, component updates, product updates, client pricing, and sales recording in `prisma.$transaction`.
   - Serialize concurrent cross-material and dependent-resource updates per tenant using PostgreSQL transaction-scoped advisory locks (`pg_advisory_xact_lock`).
4. **Packaging Hierarchy & Financial Precision**
   - Persist and validate multi-level `PackagingConfig.parentId` hierarchies (preventing cycles, self-references, orphans, and invalid capacities).
   - Use `Decimal.js` consistently and validate all monetary/quantity/date inputs before database writes.
5. **Historical Sales & Client Pricing**
   - Lock `costAtSale` on every sale, resolve backdated sales from `CostChangeHistory` (or safely reject unsupported dates), and exclude inactive client prices.
6. **Dependency Remediation & Verification**
   - Remediate production and client dependency vulnerabilities via safe upgrades.
   - Verify with Jest integration/unit tests, `vite build`, Prisma validation, and headless Chrome E2E workflows.
