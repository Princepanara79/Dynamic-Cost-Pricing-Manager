import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import AppLayout from './layouts/AppLayout';
import ProtectedRoute from './components/ProtectedRoute';
import RouteErrorBoundary from './components/RouteErrorBoundary';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const RawMaterials = lazy(() => import('./pages/RawMaterials'));
const PriceHistory = lazy(() => import('./pages/PriceHistory'));
const Components = lazy(() => import('./pages/Components'));
const ComponentForm = lazy(() => import('./pages/ComponentForm'));
const Products = lazy(() => import('./pages/Products'));
const ProductForm = lazy(() => import('./pages/ProductForm'));
const ProductCosting = lazy(() => import('./pages/ProductCosting'));
const CostComparison = lazy(() => import('./pages/CostComparison'));
const PriceImpactAnalysis = lazy(() => import('./pages/PriceImpactAnalysis'));
const Clients = lazy(() => import('./pages/Clients'));
const ClientPricing = lazy(() => import('./pages/ClientPricing'));
const ClientProfitAnalysis = lazy(() => import('./pages/ClientProfitAnalysis'));
const Sales = lazy(() => import('./pages/Sales'));
const WhatIfSimulator = lazy(() => import('./pages/WhatIfSimulator'));
const Reports = lazy(() => import('./pages/Reports'));
const Settings = lazy(() => import('./pages/Settings'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const CommercialControl = lazy(() => import('./pages/CommercialControl'));
const Quotations = lazy(() => import('./pages/Quotations'));
const Operations = lazy(() => import('./pages/Operations'));
const BreakEven = lazy(() => import('./pages/BreakEven'));
const IntelligenceHub = lazy(() => import('./pages/IntelligenceHub'));

const PageFallback = () => (
  <div className="flex items-center justify-center min-h-[240px]">
    <div className="w-7 h-7 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
  </div>
);

function App() {
  return (
    <RouteErrorBoundary>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/login" element={<Login />} />

          <Route path="/" element={<ProtectedRoute><AppLayout /></ProtectedRoute>}>
            <Route index element={<Dashboard />} />

            {/* Raw Materials */}
            <Route path="raw-materials">
              <Route index element={<RawMaterials />} />
              <Route path="history" element={<PriceHistory />} />
            </Route>

            {/* Components */}
            <Route path="components">
              <Route index element={<Components />} />
              <Route path="add" element={<ComponentForm />} />
              <Route path="edit/:id" element={<ComponentForm />} />
            </Route>

            {/* Products */}
            <Route path="products">
              <Route index element={<Products />} />
              <Route path="add" element={<ProductForm />} />
              <Route path="edit/:id" element={<ProductForm />} />
              <Route path="costing" element={<ProductCosting />} />
              <Route path=":id/cost" element={<ProductCosting />} />
              <Route path="comparison" element={<CostComparison />} />
              <Route path="impact" element={<PriceImpactAnalysis />} />
            </Route>

            {/* Clients */}
            <Route path="clients">
              <Route index element={<Clients />} />
              <Route path="pricing" element={<ClientPricing />} />
              <Route path="profit" element={<ClientProfitAnalysis />} />
            </Route>

            {/* Sales */}
            <Route path="sales">
              <Route index element={<Sales />} />
            </Route>

            {/* What-If Simulator */}
            <Route path="what-if" element={<WhatIfSimulator />} />

            {/* Reports */}
            <Route path="reports">
              <Route index element={<Reports />} />
              <Route path="product-cost" element={<Reports />} />
              <Route path="material-impact" element={<Reports />} />
              <Route path="client-profit" element={<Reports />} />
            </Route>

            {/* Settings */}
            <Route path="settings" element={<Settings />} />

            {/* Phase 3 Commercial Routes */}
            <Route path="suppliers" element={<Suppliers />} />
            <Route path="commercial-control" element={<CommercialControl />} />
            <Route path="quotations" element={<Quotations />} />
            <Route path="operations" element={<Operations />} />
            <Route path="break-even" element={<BreakEven />} />
            <Route path="intelligence" element={<IntelligenceHub />} />

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </RouteErrorBoundary>
  );
}

export default App;
