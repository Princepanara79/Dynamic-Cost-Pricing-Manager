# Phase 3 Business Workflow Verification Report

All scenarios below were executed against the dedicated `manufacturing_costing_test` database via `server/tests/phase3-commercial.test.js` and `browser-e2e.mjs`.

---

## 1. Supplier Procurement Comparison (100 kg Mandatory Example)
- **Input:** Requested `100 kg`; Supplier A (`₹120/kg`, `₹500` transport, MOQ `50 kg`), Supplier B (`₹115/kg`, `₹1,200` transport, MOQ `100 kg`), Supplier C (`₹110/kg`, `₹800` transport, MOQ `500 kg`).
- **Expected:** Supplier A total `₹12,500` (`₹125/kg`); Supplier B total `₹12,700` (`₹127/kg`); Supplier C required purchase `500 kg`, total `₹55,800`, effective `₹111.60/kg`, excess `400 kg`. Authoritative material price unchanged.
- **Actual:** Matched exactly (`12500 / 125`, `12700 / 127`, `500 kg / 55800 / 111.6 / +400`).
- **Status:** **PASS**

## 2. Bulk Material Price Update (Shared Component & Product)
- **Input:** Steel `₹100 → ₹150`, Plastic `₹50 → ₹80`; Component (`2 kg` Steel + `3 kg` Plastic = `₹350`); Product (`+₹100` labour = `₹450`).
- **Expected:** Impact preview `₹640`; committed component `₹540`, product `₹640`.
- **Actual:** Preview `newCost = 640`, committed `comp = 540`, `prod = 640`.
- **Status:** **PASS**

## 3. Margin Alerts & Contractual Price Protection
- **Input:** Cost `₹100`, Client price `₹150` (`33.33%` margin); Cost rises to `₹135` (`10%` margin) with `20%` minimum margin rule.
- **Expected:** `client_below_target_margin` alert generated (`10% < 20%`); client selling price remains `₹150`.
- **Actual:** Alert generated with `currentValue = 10`, `ClientProductPrice.sellingPrice` preserved at `150`.
- **Status:** **PASS**

## 4. Cost Versioning & Rollback
- **Input:** Price sequence `₹100 → ₹150 → ₹120`, then restore `₹100`.
- **Expected:** 4 immutable versions (`100, 150, 120, 100`) retained; historical sales untouched.
- **Actual:** `4` versions returned in `GET /api/cost-versions`; latest version `newCost = 100`.
- **Status:** **PASS**

## 5. Price Approval Workflow & CSV Import/Export
- **Input:** Enable `ApprovalPolicy` (`material_price`); attempt direct `PUT /api/raw-materials/:id/price`; submit & approve request; upload CSV with `=SUM(A1) ImpMat` formula string.
- **Expected:** Direct update blocked (`409`); approval applies once and rejects duplicate (`409`); CSV import creates 1 row, rejects duplicate confirmation (`400`), and CSV export escapes `=SUM(A1)` with leading `'`.
- **Actual:** All assertions matched (`409`, `200`, `409`, `createdCount = 1`, `400`, `'=SUM(A1) ImpMat`).
- **Status:** **PASS**

## 6. Quantity Pricing Tiers, GST, Quotations, A4 PDF & Sale Conversion
- **Input:** Tier `100+ → ₹140/unit`; 150-unit quotation with `18%` GST (intra-state Gujarat & inter-state Maharashtra); tax-inclusive `₹1,180 @ 18%`; `10%` pre-tax discount on `₹1,000`.
- **Expected:** Intra-state `1000 → CGST 90 + SGST 90 = 1180`; inter-state `IGST 180`; inclusive `1180 → 1000 + 180`; discount `900 + 162 = 1062`; 150-unit quotation `taxable = 21,000`, `tax = 3,780`, `grandTotal = 24,780`; valid PDF (`%PDF`); sale conversion `revenue = 21,000` (ex-GST); duplicate conversion blocked (`409`).
- **Actual:** All calculations and transitions matched; sample PDF written to [PHASE_3_SAMPLE_QUOTATION.pdf](file:///d:/Pankaj%20Uncle%20Project/PHASE_3_SAMPLE_QUOTATION.pdf).
- **Status:** **PASS**

## 7. Inventory Valuation & Production Batch Costing
- **Input:** `100 kg @ ₹100` + receipt `50 kg @ ₹130`; issue `20 kg` to 1,000-unit batch (expected `₹45/unit`); complete with `960` good, `40` rejected, `₹48,000` actual total cost.
- **Expected:** Weighted avg `₹110/kg` (`150 kg`, `₹16,500`); issue value `₹2,200` (`130 kg` remaining); oversell rejected (`409`); actual unit cost `₹50`, variance `₹4,800`; duplicate completion rejected (`409`).
- **Actual:** All assertions matched (`avgCostAfter = 110`, `totalValue = 2200`, `balanceAfterQty = 130`, `409`, `actualUnitCost = 50`, `costVariance = 4800`, `409`).
- **Status:** **PASS**

## 8. Break-Even Analysis
- **Input:** Fixed `₹1,00,000`, Selling `₹250`, Variable `₹150`, Target Profit `₹50,000`. Also negative contribution (`₹100` vs `₹150`).
- **Expected:** Break-even `1,000` units (`₹2,50,000`), Target `1,500` units; negative contribution returns `hasFiniteBreakEven = false`.
- **Actual:** Matched (`1000`, `250000`, `1500`, `hasFiniteBreakEven = false`).
- **Status:** **PASS**

---

## 9. Expanded Regression & Security Verification (Tests 6–7 in `phase3-commercial.test.js`)
- **Import/Export Coverage (11 modules) & Security:** Tested `supplier_materials`, `components_bom`, `products_bom`, `packaging_hierarchy` (create + BOM costing + packaging recalculation), XLSX export, ZIP bomb/bad-header rejection (`400`), oversized/row-limit validation, and cross-tenant `ImportJob` isolation (`404`). — **PASS**
- **UTGST, Approval Bypasses & Return Guards:** Tested intra-UT UTGST (`9% CGST + 9% UTGST`), self-approval rejection (`403`), approval bypass blocking (`409`) across legacy price endpoint, bulk import, supplier price proposal, and cost restoration, plus partial/excess return guards (`409`) and backdated movement rejection (`400`). — **PASS**

## 10. Real Browser UI Workflows A–F (`browser-e2e.mjs`)
- **Workflow A (Procurement):** Created 2 suppliers (`Alpha Metals`, `Beta Alloys`), saved material quotes, ran supplier comparison, clicked `Propose Cost`. — **PASS**
- **Workflow B (Import/Export):** Uploaded CSV via `/commercial-control`, ran `Upload & Preview` and `Confirm & Apply Import`. — **PASS**
- **Workflow C (Financial Control):** Ran Bulk Price `Preview Impact` & `Apply Bulk Update`, `Evaluate Alerts`, and `Cost Versions & Rollback` `Restore`. — **PASS**
- **Workflow D (Commercial Sales):** Created draft quotation on `/quotations`, issued, downloaded PDF, accepted, and converted to sale. — **PASS**
- **Workflow E (Inventory & Production):** Recorded Purchase Receipt (`100` units @ `₹120`) on `/operations`, started Production Batch, completed batch. — **PASS**
- **Workflow F (UX & Security):** Verified account switching (`User B -> User A`) without cache leakage, English/Gujarati i18n, Break-Even UI, zero console errors, zero failed HTTP requests. — **PASS**

## 11. Benchmark & PDF Visual Verification
- **Phase 2 Preservation & Phase 3 N+1 Elimination (`benchmark.js` with `PRISMA_BENCHMARK_QUERY_EVENTS=true`):**
  - `1,000 products`: `GET /api/dashboard` `17.10 ms` (13 SQL), `PUT /api/raw-materials/:id/price` (500 affected) `196.55 ms` (23 SQL).
  - `5,000 products`: `GET /api/products?page=1&limit=25` `33.92 ms` (4 SQL), `PUT /api/raw-materials/:id/price` (2,500 affected) `536.03 ms` (31 SQL).
  - `POST /api/bulk-pricing/apply` (2 materials): optimized from `2,056.35 ms` (`2,232` SQL) to `454.77 ms` (`273` SQL).
  - `GET /api/suppliers/compare`: `6.43 ms` (5 SQL); `POST /api/import-export/preview` (100 rows): `77.45 ms` (8 SQL); `POST /api/quotations` (5 items): `24.19 ms` (28 SQL); `POST /api/inventory/receipts`: `13.03 ms` (14 SQL); `POST /api/production-batches/:id/complete`: `10.95 ms` (13 SQL). — **PASS**
- **Visual PDF Verification:** Inspected [PHASE_3_SAMPLE_QUOTATION.pdf](file:///d:/Pankaj%20Uncle%20Project/PHASE_3_SAMPLE_QUOTATION.pdf) (multi-page, 32 items, discounts, mixed GST) and [PHASE_3_SAMPLE_QUOTATION_GUJARATI.pdf](file:///d:/Pankaj%20Uncle%20Project/PHASE_3_SAMPLE_QUOTATION_GUJARATI.pdf) (Gujarati Unicode with `Shruti`, zero broken glyphs or overflow). — **PASS**
