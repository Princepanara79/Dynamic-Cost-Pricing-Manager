# Dynamic Manufacturing Cost & Pricing Manager

A full-stack, enterprise-grade manufacturing costing and pricing management system. This application helps manufacturing businesses manage raw materials, components, and finished products, automatically recalculating costs and suggested selling prices across the entire product catalog whenever a raw material price changes.

## Features

- **Raw Material Management**: Track current and historical prices of raw materials.
- **Recursive Multi-Level BOM**: Support arbitrary DAG assemblies (`Raw Material -> Subcomponent -> Assembly -> Product`) with cycle detection, topological recalculation, flattened material rollups, and where-used tracking.
- **Automatic Price Propagation**: Atomic, tenant-advisory-locked recalculation across all affected assemblies, products, and client margins whenever raw material prices change.
- **Cost Transparency & Hierarchical Packaging**: Decimal-accurate breakdown of material, labour, machine, overhead, multi-level packaging, and wastage costs.
- **Intelligent Pricing & Commercial Control**: Markup, target-margin, quantity-tier, and client-specific pricing, plus explainable minimum/target/pass-through recommendations, margin alerts, cost versioning/rollback, and multi-step price approval workflows.
- **Procurement, Inventory & Production**: Multi-supplier quotes, MOQ-normalized effective cost comparison, moving weighted-average inventory valuation, and planned-vs-actual production batch costing.
- **Quotations, GST & Portable PDFs**: Configurable intra-state/inter-state GST (`CGST+SGST`/`UTGST`/`IGST`), immutable issued snapshots, quotation-to-sale conversion, and portable English + Gujarati (`NotoSansGujarati.ttf`) A4 PDF generation.
- **Forecasting, BI & ERP Integration**: Chronologically backtested material/demand/profitability forecasts, explainable BI insights, and neutral JSON/CSV ERP exchange with HMAC-signed webhooks and SSRF protection.
- **Operations & Observability**: Dockerfiles, Nginx reverse proxy, `docker-compose.yml`, `/api/health/live`, `/api/health/ready`, Prometheus `/api/metrics`, and `pg_dump`/`pg_restore` backup scripts.

## Tech Stack

**Frontend:**
- React.js (Vite)
- Tailwind CSS
- Recharts (for analytics and history visualization)

**Backend:**
- Node.js & Express.js
- Prisma (ORM)
- PostgreSQL
- JWT Authentication

---

## Project Structure

- `/client` - Contains the React Vite application.
- `/server` - Contains the Node.js Express server and Prisma ORM configuration.

## Getting Started

### Prerequisites
- Node.js (v16+)
- PostgreSQL (or SQLite configured by default for dev)

### 1. Backend Setup (`/server`)

Navigate to the `server` directory and install dependencies:
```bash
cd server
npm install
```

Set up your database using Prisma:
```bash
# Apply database migrations
npx prisma migrate deploy

# Run automated tests (uses dedicated test DB)
npm test
```

### 2. Docker & Production Deployment
See `.env.example`, `docker-compose.yml`, `server/Dockerfile`, `client/Dockerfile`, `client/nginx.conf`, and `scripts/backup-restore.ps1`.
Operational endpoints: `/api/health/live`, `/api/health/ready`, `/api/metrics` (Prometheus text format).
OpenAPI specification: [server/src/docs/openapi.json](file:///d:/Pankaj%20Uncle%20Project/server/src/docs/openapi.json).
```

Start the backend development server:
```bash
npm run dev
```
*The server will start on port 5000.*

### 2. Frontend Setup (`/client`)

Open a new terminal, navigate to the `client` directory and install dependencies:
```bash
cd client
npm install
```

Start the Vite development server:
```bash
npm run dev
```
*The React app will usually start on port 5173.*

## Usage Workflow Example

1. **Create Raw Materials**: Go to the Raw Materials tab and add materials like Steel (₹120/kg).
2. **Create Components**: Go to Components and create a "Metal Frame" that uses 2kg of Steel.
3. **Create Products**: Go to Products and create an "Industrial Chair" that uses 1 "Metal Frame" + Labour costs.
4. **Witness Price Propagation**: Change the price of Steel to ₹150/kg. Watch as the "Metal Frame" and "Industrial Chair" costs are instantly updated and logged in the Price Impact History.
5. **Simulate Scenarios**: Head over to the What-If Simulator to preview how tweaking wastage % or transportation costs affects your bottom line.

## License
MIT License
