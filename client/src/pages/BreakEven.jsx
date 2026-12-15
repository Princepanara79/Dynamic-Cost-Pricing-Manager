import React, { useState, useEffect, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from 'recharts';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { toast } from 'react-hot-toast';
import { FiTrendingUp } from 'react-icons/fi';

export default function BreakEven() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const tenantId = user?.manufacturerId || 'default';

  const [inputs, setInputs] = useState({
    sellingPrice: '250',
    variableCostPerUnit: '150',
    fixedCosts: '100000',
    targetProfit: '50000',
    expectedQuantity: '1200'
  });
  const [result, setResult] = useState(null);

  const { data: commercial } = useQuery({
    queryKey: ['dashboard', tenantId, 'commercial'],
    queryFn: async () => (await api.get('/dashboard/commercial')).data
  });

  const runAnalysis = async (e) => {
    if (e) e.preventDefault();
    try {
      const res = await api.post('/break-even/analyze', {
        sellingPrice: Number(inputs.sellingPrice),
        variableCostPerUnit: Number(inputs.variableCostPerUnit),
        fixedCosts: Number(inputs.fixedCosts),
        targetProfit: Number(inputs.targetProfit || 0),
        expectedQuantity: inputs.expectedQuantity !== '' ? Number(inputs.expectedQuantity) : null
      });
      setResult(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Analysis failed');
    }
  };

  useEffect(() => {
    runAnalysis();
  }, []);

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl"><FiTrendingUp className="h-6 w-6" /></div>
          {t('breakEven.title', 'Break-Even & Commercial Intelligence')}
        </h1>
        <p className="text-sm text-gray-500 mt-1">Analyze contribution margin, break-even volume, target profit units, and commercial pipeline metrics (GST excluded)</p>
      </div>

      {commercial && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Active Suppliers</div><div className="text-xl font-bold">{commercial.procurement.activeSuppliers}</div></div>
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Active Alerts</div><div className="text-xl font-bold text-amber-600">{commercial.pricingAndRisk.activeAlerts}</div></div>
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Pending Approvals</div><div className="text-xl font-bold">{commercial.pricingAndRisk.pendingApprovals}</div></div>
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Quotation Pipeline</div><div className="text-xl font-bold text-indigo-600">₹{commercial.quotations.pipelineValue.toLocaleString('en-IN')}</div></div>
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Inventory Valuation</div><div className="text-xl font-bold text-emerald-600">₹{commercial.inventory.totalValuation.toLocaleString('en-IN')}</div></div>
        </div>
      )}

      <form onSubmit={runAnalysis} className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm grid grid-cols-2 sm:grid-cols-6 gap-3 items-end text-sm">
        <div><label className="text-xs font-semibold text-gray-600">Selling Price (ex-GST)</label><input type="number" step="0.01" min="0" required value={inputs.sellingPrice} onChange={(e) => setInputs({ ...inputs, sellingPrice: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
        <div><label className="text-xs font-semibold text-gray-600">Variable Cost / Unit</label><input type="number" step="0.01" min="0" required value={inputs.variableCostPerUnit} onChange={(e) => setInputs({ ...inputs, variableCostPerUnit: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
        <div><label className="text-xs font-semibold text-gray-600">Monthly Fixed Costs</label><input type="number" step="0.01" min="0" required value={inputs.fixedCosts} onChange={(e) => setInputs({ ...inputs, fixedCosts: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
        <div><label className="text-xs font-semibold text-gray-600">Target Profit</label><input type="number" step="0.01" min="0" value={inputs.targetProfit} onChange={(e) => setInputs({ ...inputs, targetProfit: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
        <div><label className="text-xs font-semibold text-gray-600">Expected Qty</label><input type="number" step="1" min="0" value={inputs.expectedQuantity} onChange={(e) => setInputs({ ...inputs, expectedQuantity: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
        <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl font-semibold">Calculate</button>
      </form>

      {result && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Contribution / Unit</div><div className="text-xl font-bold">₹{result.contributionPerUnit.toFixed(2)} ({result.contributionMarginRatioPct}%)</div></div>
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Break-Even Quantity</div><div className="text-xl font-bold text-indigo-600">{result.hasFiniteBreakEven ? `${result.breakEvenQuantity} units` : 'N/A'}</div></div>
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Break-Even Revenue</div><div className="text-xl font-bold">{result.hasFiniteBreakEven ? `₹${result.breakEvenRevenue.toLocaleString('en-IN')}` : 'N/A'}</div></div>
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm"><div className="text-xs text-gray-500">Target Profit Qty</div><div className="text-xl font-bold text-emerald-600">{result.hasFiniteBreakEven ? `${result.targetProfitQuantity} units` : 'N/A'}</div></div>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
            <h3 className="text-sm font-bold text-gray-800 mb-3">Revenue vs. Total Cost Curve</h3>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={result.chartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="quantity" />
                  <YAxis />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="revenue" stroke="#10b981" name="Revenue" strokeWidth={2} />
                  <Line type="monotone" dataKey="totalCost" stroke="#ef4444" name="Total Cost" strokeWidth={2} />
                  <Line type="monotone" dataKey="fixedCost" stroke="#64748b" name="Fixed Cost" strokeDasharray="4 4" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
