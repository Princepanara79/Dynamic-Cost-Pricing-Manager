# Phase 4 Production Readiness Report

## 1. Verification Status Matrix

| Capability | Status | Evidence |
|---|---|---|
| Core Costing, Recursive BOM, Pricing, Forecasting, BI, ERP Foundation | **Locally Verified & Container Verified** | 72/72 backend tests (10/10 suites), browser E2E (`Console errors: []`), and `pm-staging` Docker stack. |
| Additive Database Schema & 5 Migrations | **Locally Verified & Container Verified** | `npx prisma validate` valid; 5 migrations applied on `manufacturing_costing`, `manufacturing_costing_test`, and `pm-staging` PostgreSQL 16 container. |
| Dockerfiles, Nginx Proxy & Isolated Compose (`pm-staging`) | **Container Verified** | Built `pm-staging-backend` (`node:22-alpine`, `uid=100 appuser`, Prisma CLI stripped) and `pm-staging-frontend` (`nginx:1.27-alpine`), verified SPA fallback, `/api/` proxy, health/metrics auth, recursive BOM propagation, and container Gujarati PDF. *(Note: during restart test, PostgreSQL was still starting after 6s when probed; wait-for-healthy should be >=10s in scripts).* |
| Portable Gujarati PDF Rendering | **Container Verified** | Bundled SIL OFL `NotoSansGujarati.ttf` & `NotoSans.ttf` with `OFL-LICENSE.txt`; visually verified [PHASE_4_CONTAINER_GUJARATI.pdf](file:///d:/Pankaj%20Uncle%20Project/PHASE_4_CONTAINER_GUJARATI.pdf). |
| Backup & Isolated Restore (`pg_dump` / `pg_restore`) | **Locally Verified** | Restored `manufacturing_costing_test` -> `manufacturing_costing_restore_test` in `1,943 ms` (`[5,2,5]` exact match). Linux script [backup-restore.sh](file:///d:/Pankaj%20Uncle%20Project/scripts/backup-restore.sh) implemented. |
| GitHub Actions CI/CD (`.github/workflows/ci.yml`) | **Implemented (Remote Unexecuted)** | Local equivalents verified; remote GitHub Actions execution not run. |
| Public Cloud / Live Production Deployment | **Not Applicable / Not Executed** | No public deployment or infrastructure provisioning performed without authorization. |

---

## 2. Dependency Security & Remaining Risk Exceptions
- **Frontend (`client`):** `npm audit --omit=dev` reports **0 vulnerabilities**.
- **Backend (`server`):** `npm audit --omit=dev` reports **8 vulnerabilities (4 high, 4 moderate)**:
  1. **Prisma CLI (`GHSA-ggr8-5vv4-36mx` `deepmerge-ts`, `GHSA-7589-6fvf-x4pw` `effect` via `@prisma/config`):** `prisma@6.19.3` is a `devDependency` pulled into `peerOptional` of `@prisma/client@6.19.3`. **Mitigation:** `server/Dockerfile` isolates migrations into a `migrate` stage and strips `prisma`, `@prisma/config`, `effect`, and `deepmerge-ts` from the `runner` stage (`NO_PRISMA_CLI_IN_RUNTIME` verified). Upgrading to Prisma 7/8 is deferred to avoid breaking changes.
  2. **`write-excel-file@4.1.17` (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` `minimatch` / `readdir-glob` via `archiver-node`):** Only affects `write-excel-file/node` file-stream archiving; runtime uses `write-excel-file/universal` (`fflate` in-memory buffer). **Remaining risk:** Low (unused code path), documented as a release exception.

---

## 3. Production Security & Operations Summary
- **Proxy & Metrics:** `TRUST_PROXY` is explicitly configured via env (default `false`; `1` behind Nginx). `/api/metrics` returns `403` in production unless `Authorization: Bearer <METRICS_TOKEN>` is supplied.
- **Startup Validation:** Refuses startup without `JWT_SECRET` or `DATABASE_URL`.
- **Backup & Rollback:** Proposed RPO `24h` / RTO `< 30m` (measured local restore: `1.94 s`). All 5 migrations are additive, supporting non-destructive application image rollback.

---

## 4. Release Status Determination
**Release Status: `READY FOR CONTROLLED PILOT`** (subject to TLS reverse-proxy termination, strong production `JWT_SECRET`/`METRICS_TOKEN`/`POSTGRES_PASSWORD`, scheduled off-site encrypted backups via `scripts/backup-restore.sh`, and operator sign-off on the documented `prisma`/`write-excel-file` audit exceptions). **NOT READY FOR UNATTENDED PUBLIC PRODUCTION** until those operational prerequisites are provisioned.
