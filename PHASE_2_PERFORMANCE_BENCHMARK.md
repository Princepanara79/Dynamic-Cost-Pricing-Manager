# Phase 2 Performance Benchmark Report

## 1. Environment & Instrumentation Methodology
- **OS:** Windows (local development workstation)
- **Runtime:** Node.js v24.14.0, PostgreSQL 16 (local instance), Prisma ORM
- **Database:** Dedicated isolated test database `manufacturing_costing_test` (`manufacturing_costing` business database untouched)
- **Instrumentation ([benchmark.js](file:///d:/Pankaj%20Uncle%20Project/server/tests/benchmark.js)):**
  - **Supported Prisma `$on('query')` Events:** Enabled via `PRISMA_BENCHMARK_QUERY_EVENTS=true` in [prisma.js](file:///d:/Pankaj%20Uncle%20Project/server/src/lib/prisma.js). Distinguishes actual SQL statements (`sqlStmts`: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `WITH`) from transaction-control statements (`txCtrl`: `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`, `SELECT pg_advisory_xact_lock(...)`).
  - **ORM Request Counter (`ormReqs`):** Retained alongside `$on('query')` for apples-to-apples comparison with the Phase 1/pre-Phase-2 baseline.
  - **Iterations & Warm-Up:** 1 warm-up call + 7 timed iterations per read endpoint; 3 alternating-price iterations for raw material price propagation.
  - **Catalog Sizes Tested:** 100 products, 1,000 products, and 5,000 products (10,000-product catalog was not executed; 5,000-product catalog exercises 5×500-row batch chunks and reached `399.5 MB` process RSS).

---

## 2. Paginated vs. Unpaginated & Multi-Scale Benchmarks

### A. 100-Product Catalog (RSS: 80.0 MB → 129.8 MB)

| Operation | Records | Median (ms) | P95 (ms) | SQL Stmts | Tx Ctrl | ORM Reqs | Payload |
|---|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/products` (unpaginated) | 100 | 14.23 | 36.62 | 3 | 0 | 3 | 73,315 B |
| `GET /api/products?page=1&limit=25` | 25 | 8.76 | 9.86 | 4 | 0 | 4 | 18,435 B |
| `GET /api/products?page=1&limit=50` | 50 | 10.79 | 12.74 | 4 | 0 | 4 | 36,774 B |
| `GET /api/products?page=1&limit=100` | 100 | 13.33 | 14.79 | 4 | 0 | 4 | 73,438 B |
| `GET /api/products` (last page, `limit=25`) | 25 | 7.82 | 11.16 | 4 | 0 | 4 | 18,458 B |
| `GET /api/products` (search + filter + sort) | 8 | 13.75 | 16.17 | 4 | 0 | 4 | 5,992 B |
| `GET /api/raw-materials?page=1&limit=25` | 10 | 7.37 | 9.93 | 4 | 0 | 4 | 3,918 B |
| `GET /api/components?page=1&limit=25` | 25 | 10.86 | 13.76 | 6 | 0 | 4 | 13,972 B |
| `GET /api/clients?page=1&limit=25` | 20 | 7.87 | 12.03 | 5 | 0 | 5 | 6,342 B |
| `GET /api/sales?page=1&limit=25` | 25 | 6.41 | 7.59 | 6 | 0 | 4 | 10,059 B |
| `GET /api/dashboard` | 1 | 16.86 | 19.23 | 13 | 0 | 11 | 2,737 B |
| `GET /api/reports/product-cost` | 100 | 9.05 | 12.58 | 3 | 0 | 3 | 39,515 B |
| `PUT /api/raw-materials/:id/price` (50 affected) | 50 | 56.12 | 86.52 | 22 | 3 | 18 | — |

### B. 1,000-Product Catalog (RSS: 130.1 MB → 259.0 MB)

| Operation | Records | Median (ms) | P95 (ms) | SQL Stmts | Tx Ctrl | ORM Reqs | Payload |
|---|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/products` (unpaginated) | 1,000 | 124.32 | 145.02 | 3 | 0 | 3 | 735,149 B |
| `GET /api/products?page=1&limit=25` | 25 | 73.05 | 75.78 | 4 | 0 | 4 | 18,462 B |
| `GET /api/products?page=1&limit=50` | 50 | 75.03 | 80.88 | 4 | 0 | 4 | 36,826 B |
| `GET /api/products?page=1&limit=100` | 100 | 78.41 | 80.54 | 4 | 0 | 4 | 73,539 B |
| `GET /api/products` (last page, `limit=25`) | 25 | 72.71 | 73.81 | 4 | 0 | 4 | 18,511 B |
| `GET /api/products` (search + filter + sort) | 25 | 13.19 | 14.16 | 4 | 0 | 4 | 18,538 B |
| `GET /api/raw-materials?page=1&limit=25` | 10 | 4.64 | 6.13 | 4 | 0 | 4 | 3,918 B |
| `GET /api/components?page=1&limit=25` | 25 | 6.95 | 8.84 | 6 | 0 | 4 | 13,997 B |
| `GET /api/clients?page=1&limit=25` | 20 | 6.58 | 7.42 | 5 | 0 | 5 | 6,382 B |
| `GET /api/sales?page=1&limit=25` | 25 | 6.06 | 7.16 | 6 | 0 | 4 | 10,140 B |
| `GET /api/dashboard` | 1 | 18.11 | 27.37 | 13 | 0 | 11 | 2,794 B |
| `GET /api/reports/product-cost` | 1,000 | 47.61 | 57.08 | 3 | 0 | 3 | 397,149 B |
| `PUT /api/raw-materials/:id/price` (500 affected) | 500 | 264.23 | 316.64 | 22 | 3 | 18 | — |

### C. 5,000-Product Catalog (RSS: 259.0 MB → 399.5 MB)

| Operation | Records | Median (ms) | P95 (ms) | SQL Stmts | Tx Ctrl | ORM Reqs | Payload |
|---|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/products` (unpaginated) | 5,000 | 274.93 | 301.48 | 3 | 0 | 3 | 3,680,190 B |
| `GET /api/products?page=1&limit=25` | 25 | **18.44** | 26.29 | 4 | 0 | 4 | **18,463 B** (-99.5%) |
| `GET /api/products?page=1&limit=50` | 50 | 15.94 | 18.21 | 4 | 0 | 4 | 36,827 B |
| `GET /api/products?page=1&limit=100` | 100 | 16.80 | 18.62 | 4 | 0 | 4 | 73,539 B |
| `GET /api/products` (last page `200`, `limit=25`) | 25 | 15.85 | 22.33 | 4 | 0 | 4 | 18,541 B |
| `GET /api/products` (search + filter + sort) | 25 | 14.61 | 19.54 | 4 | 0 | 4 | 18,538 B |
| `GET /api/raw-materials?page=1&limit=25` | 10 | 6.38 | 9.48 | 4 | 0 | 4 | 3,918 B |
| `GET /api/components?page=1&limit=25` | 25 | 10.12 | 15.74 | 6 | 0 | 4 | 14,022 B |
| `GET /api/clients?page=1&limit=25` | 20 | 7.09 | 8.21 | 5 | 0 | 5 | 6,382 B |
| `GET /api/sales?page=1&limit=25` | 25 | 6.59 | 8.53 | 6 | 0 | 4 | 10,140 B |
| `GET /api/dashboard` | 1 | 59.38 | 74.43 | 13 | 0 | 11 | 2,794 B |
| `GET /api/reports/product-cost` | 5,000 | 241.39 | 276.52 | 3 | 0 | 3 | 1,990,190 B |
| `PUT /api/raw-materials/:id/price` (**2,500 affected = 5×500 chunks**) | 2,500 | **888.35** | 1,145.98 | 30 | 3 | 26 | — |

### D. Before vs. After Highlights (1,000-Product Baseline Comparison)
- **Raw material price propagation (500 affected products):** ORM requests **2,686 → 18 (-99.3%)**, median latency **2,370.80 ms → 264.23 ms (~9.0x faster; 200.49 ms prior run)**.
- **Dashboard (`GET /api/dashboard`):** Median latency **64.89 ms → 18.11 ms (-72.1%)**.
- **Paginated vs. Unpaginated Products (5,000 products):** Median latency **274.93 ms → 18.44 ms (14.9x faster)** and payload **3.68 MB → 18.46 KB (-99.5%)**.
- **Note on unpaginated `GET /api/products` (1,000 products):** `120.62 ms` (before) vs `124.32 ms` (after) — essentially parity within run-to-run variance while eliminating unused deep nested `include`s. Unbounded responses remain opt-out only for dropdowns/reports; all UI list tables request `?page=&limit=`.

---

## 3. PostgreSQL Query Plan Verification (`EXPLAIN (ANALYZE, BUFFERS)`)
Executed on the populated 5,000-product synthetic catalog in `manufacturing_costing_test`:

| Query Pattern | Observed Plan Node | Execution Time |
|---|---|---|
| Tenant-scoped product retrieval (`manufacturerId`, `isArchived`, `ORDER BY name LIMIT 25`) | `Index Scan using "products_manufacturerId_isArchived_name_idx" on products` | **0.102 ms** |
| Sales date filtering (`manufacturerId`, `date >= NOW() - 30d`, `ORDER BY date DESC LIMIT 25`) | `Index Scan Backward using "sales_manufacturerId_date_idx" on sales` | **0.088 ms** |
| Component-to-product dependency (`product_components.componentId`) | `Bitmap Heap Scan on product_components` | **0.309 ms** |
| Client-specific pricing (`manufacturerId`, `clientId`) | `Bitmap Heap Scan on client_product_prices` | **0.116 ms** |
| Cost change history (`productId`, `ORDER BY changedAt DESC LIMIT 20`) | `Bitmap Heap Scan on cost_change_history` | **0.077 ms** |
| Product `ILIKE '%000%'` + sort (`104` rows) | `Seq Scan on products` (leading wildcard `%` prevents B-tree prefix use) | 5.470 ms |
| Material-to-component (`25` rows total in table) | `Seq Scan on component_materials` (small-table planner choice) | 0.048 ms |
| Audit log retrieval (`3` rows total in test tenant) | `Seq Scan on audit_logs` (small-table planner choice) | 0.057 ms |

---

## 4. Frontend Production Bundle Comparison (`vite build`)

| Asset | Before (Phase 1) | After (Phase 2) | Change |
|---|---:|---:|---:|
| Initial JS Entry (`dist/assets/index-*.js`) | 1,006.76 kB (`268.25 kB` gzip) | **405.23 kB** (`130.69 kB` gzip) | **-59.7% raw / -51.3% gzip** |
| CSS Bundle (`dist/assets/index-*.css`) | 40.20 kB | 41.18 kB (`7.23 kB` gzip) | +0.98 kB |
| Lazy Chart Chunk (`generateCategoricalChart-*.js`) | Bundled in entry | 382.54 kB (`105.75 kB` gzip) | Deferred until chart route |
| Lazy Route Chunks (17 pages) | Bundled in entry | 5.98 kB – 30.13 kB each | Loaded on navigation |
