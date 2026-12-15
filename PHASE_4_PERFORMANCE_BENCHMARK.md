# Phase 4 Performance & Concurrency Benchmark Report

**Environment:** Windows local workstation, Node.js `v24.14.0`, PostgreSQL `18`, isolated `manufacturing_costing_test` database.

## 1. Phase 4 Recursive BOM & Forecasting Benchmarks
| Workload | Median Latency | P95 Latency | Notes |
|---|---:|---:|---|
| 5-Level Recursive BOM Price Propagation | **39.61 ms** | **50.27 ms** | Iterative topological DAG recalculation (`L1 -> L2 -> L3 -> L4 -> L5 -> Product`) |
| Material Cost Forecast (10 observations, rolling backtest) | **8.63 ms** | **14.06 ms** | Evaluates Naive, MA, WMA, Exp. Smoothing, Linear Trend |

---

## 2. Concurrent User Load Tests (5 to 50 Simulated Users)

| Endpoint | Concurrency | Median (ms) | P95 (ms) | P99 (ms) | Throughput (req/s) | Errors |
|---|---:|---:|---:|---:|---:|---:|
| `GET /api/products?page=1&limit=25` | 5 | 99.55 | 113.03 | 113.03 | 43.5 | 0 |
| `GET /api/intelligence/pricing-recommendations` | 5 | 63.97 | 64.89 | 64.89 | 74.6 | 0 |
| `GET /api/products?page=1&limit=25` | 10 | 39.01 | 46.11 | 46.11 | 214.0 | 0 |
| `GET /api/intelligence/pricing-recommendations` | 10 | 49.18 | 49.64 | 49.64 | 189.8 | 0 |
| `GET /api/products?page=1&limit=25` | 25 | 60.31 | 61.68 | 67.95 | 353.4 | 0 |
| `GET /api/intelligence/pricing-recommendations` | 25 | 107.37 | 108.61 | 109.22 | 211.4 | 0 |
| `GET /api/products?page=1&limit=25` | 50 | 106.87 | 109.03 | 109.40 | 392.1 | 0 |
| `GET /api/intelligence/pricing-recommendations` | 50 | 222.75 | 226.37 | 226.61 | 203.6 | 0 |

Process RSS at completion: **148.7 MB**.

---

## 3. Mixed-Workload Multi-Tenant Concurrency Test
- **Workload (`phase4-mixed-load.js`):** `100` mixed operations across `20` concurrent workers and `2` isolated tenants (`GET /products`, `GET /components/:id/bom-tree`, `GET /dashboard`, `GET /intelligence/pricing-recommendations`, `POST /quotations`, and competing `PUT /raw-materials/:id/price` updates).
- **Results:** Duration `878 ms`, Throughput **`113.9 req/s`**, Median **`121.43 ms`**, P95 **`360.69 ms`**, P99 **`489.50 ms`**, Unexpected errors **`0`**, RSS **`124.5 MB`**. Post-test recursive BOM cost verified exact for both tenants.

---

## 4. Financial Integrity Under Concurrency
- **Concurrent Quotation Numbering (10 parallel `POST /api/quotations`):** `10/10` created with **10 unique** sequential `QT-YYYY-XXXX` numbers.
- **Concurrent Stock Issues (`10 × 20 kg` against `100 kg` stock):** `5` succeeded, `5` cleanly rejected (`409 Insufficient available stock`), final `onHandQty = 0 kg` (**zero negative stock**).

---

## 4. Phase 3 Baseline Preservation
Flat BOM propagation (`196.55 ms` for 500 affected products; `536.03 ms` for 2,500 affected products) bypasses recursive edge traversal when `component_dependencies` count is `0`, preserving Phase 2/3 performance.
