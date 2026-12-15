# Phase 4 Business Workflow Verification Report

All numerical and UI workflows below were verified against the isolated `manufacturing_costing_test` database via `server/tests/phase4-advanced.test.js` and `browser-e2e.mjs`.

## 1. Recursive Multi-Level BOM (Mandatory Numerical Example)
- **Setup:** Steel `₹100/kg`, Plastic `₹50/kg`, Copper `₹200/kg`; Subcomponent A (`2 kg` Steel + `₹20`) = `₹220`; Subcomponent B (`3 kg` Plastic + `₹30`) = `₹180`; Assembly C (`2×A + 1×B + ₹50`) = `₹670`; Product D (`1×C + 0.5 kg Copper + ₹80`) = `₹850`.
- **Propagation (Steel `₹100 -> ₹150`):** A = `₹320`, B = `₹180` (unchanged), C = `₹870`, D = `₹1,050`.
- **Cycle Rejection:** `A -> A` and `A -> C -> A` rejected with `400 ValidationError`.
- **Status:** **PASS**

## 2. Intelligent Pricing Recommendations (Mandatory Numerical Example)
- **Input:** Cost `₹640`, Min Margin `15%`, Target Margin `25%`, Existing Client Price `₹750`.
- **Expected & Observed:** Break-even `₹640.00`, Minimum Price `₹752.95` (rounded up from `752.9411...`), Guaranteed Target Price `₹853.34` (rounded up from `853.3333...`; nearest-paise estimate `₹853.33`), Current Profit `₹110.00`, Current Margin `14.67%`, `isBelowMinimumMargin = true`, contractual `₹750` preserved.
- **Status:** **PASS**

## 3. Material, Demand & Profitability Forecasting (Mandatory Numerical Example)
- **Sparse History (< 4 points):** Returns `insufficientData = true`, naive baseline, and explicit warning.
- **Backtest (6 points):** Rolling-origin split with zero future-data leakage, MAE/RMSE/WAPE metrics, and `isEstimate = true`.
- **Profitability (`1,000` units @ `₹500`):** At `₹350` cost -> Revenue `₹5,00,000`, Cost `₹3,50,000`, Profit `₹1,50,000` (`30%`); at `₹400` cost -> Profit `₹1,00,000` (`20%`).
- **Status:** **PASS**

## 4. ERP Integration & Security
- SSRF URL (`169.254.169.254`) rejected (`400`), `webhookSecret` redacted from API responses, neutral JSON export deduplicated via `idempotencyKey`, HMAC-SHA256 signature & replay protection verified, cross-tenant sync blocked (`404`).
- **Status:** **PASS**

## 5. Browser E2E Verification (`browser-e2e.mjs`)
- **Phase 4 Workflow A (Recursive BOM UI):** Created parent assembly via `/components/add` — **PASS**
- **Phase 4 Workflows B–E (`/intelligence`):** Pricing Recommendations, Forecasting (`Estimate Only`), Profitability Scenarios (`₹5,00,000`), BI Insights, ERP Connector + Neutral JSON Export — **PASS**
- **Phase 4 Workflow F (Responsive & Compatibility):** Mobile viewport (`390x844`), all 21 prior Phase 1–3 steps, account switching, English/Gujarati i18n, zero console/HTTP errors — **PASS**
- **Containerized Stack (`pm-staging`):** Health/metrics auth, Nginx SPA fallback, recursive BOM propagation (`500 -> 700`), and Linux container Gujarati PDF [PHASE_4_CONTAINER_GUJARATI.pdf](file:///d:/Pankaj%20Uncle%20Project/PHASE_4_CONTAINER_GUJARATI.pdf) — **PASS**
