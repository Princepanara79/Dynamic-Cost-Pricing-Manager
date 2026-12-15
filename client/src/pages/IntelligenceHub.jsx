import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { FiCpu, FiTrendingUp, FiActivity, FiLink, FiDollarSign, FiAlertTriangle } from 'react-icons/fi';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import api from '../services/api';

const IntelligenceHub = () => {
  const { t } = useTranslation();
  const [tab, setTab] = useState('pricing');
  const [products, setProducts] = useState([]);
  const [materials, setMaterials] = useState([]);

  // Pricing Recommendations state
  const [selectedProdId, setSelectedProdId] = useState('');
  const [minMarginPct, setMinMarginPct] = useState('15');
  const [targetMarginPct, setTargetMarginPct] = useState('25');
  const [costDelta, setCostDelta] = useState('0');
  const [pricingRec, setPricingRec] = useState(null);

  // Forecasting state
  const [selectedMatId, setSelectedMatId] = useState('');
  const [horizonDays, setHorizonDays] = useState('30');
  const [matForecast, setMatForecast] = useState(null);
  const [demandForecast, setDemandForecast] = useState(null);
  const [profitInputs, setProfitInputs] = useState({ expectedSalesQty: '1000', sellingPrice: '500', assumedManufacturingCost: '350', discountPct: '0', additionalOperatingExpense: '0' });
  const [profitResult, setProfitResult] = useState(null);

  // BI Insights state
  const [biData, setBiData] = useState(null);

  // Integrations state
  const [connectors, setConnectors] = useState([]);
  const [connForm, setConnForm] = useState({ name: 'Generic ERP Export', provider: 'generic_rest', baseUrl: '' });
  const [syncResult, setSyncResult] = useState(null);

  useEffect(() => {
    Promise.all([
      api.get('/products'),
      api.get('/raw-materials'),
      api.get('/intelligence/bi-insights').catch(() => ({ data: null })),
      api.get('/integrations/connectors').catch(() => ({ data: [] }))
    ]).then(([pRes, mRes, biRes, cRes]) => {
      const pList = Array.isArray(pRes.data) ? pRes.data : pRes.data.data || [];
      const mList = Array.isArray(mRes.data) ? mRes.data : mRes.data.data || [];
      setProducts(pList);
      setMaterials(mList);
      if (pList[0]) setSelectedProdId(String(pList[0].id));
      if (mList[0]) setSelectedMatId(String(mList[0].id));
      setBiData(biRes.data);
      setConnectors(Array.isArray(cRes.data) ? cRes.data : []);
    }).catch(() => {});
  }, []);

  const loadPricingRec = async () => {
    if (!selectedProdId) return;
    try {
      const res = await api.get(`/intelligence/pricing-recommendations/${selectedProdId}`, {
        params: { minMarginPct, targetMarginPct, costIncreaseDelta: costDelta }
      });
      setPricingRec(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to compute pricing recommendations');
    }
  };

  const loadForecasts = async () => {
    try {
      const [mf, df] = await Promise.all([
        selectedMatId ? api.get(`/intelligence/forecast/material/${selectedMatId}`, { params: { horizonDays } }) : Promise.resolve({ data: null }),
        selectedProdId ? api.get(`/intelligence/forecast/demand/${selectedProdId}`, { params: { horizonPeriods: 4 } }) : Promise.resolve({ data: null })
      ]);
      setMatForecast(mf.data);
      setDemandForecast(df.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Forecast failed');
    }
  };

  const runProfitabilityForecast = async (e) => {
    e.preventDefault();
    try {
      const res = await api.post('/intelligence/forecast/profitability', profitInputs);
      setProfitResult(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Profitability forecast failed');
    }
  };

  const createConnector = async (e) => {
    e.preventDefault();
    try {
      await api.post('/integrations/connectors', connForm);
      toast.success('Integration connector saved');
      const cRes = await api.get('/integrations/connectors');
      setConnectors(Array.isArray(cRes.data) ? cRes.data : []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save connector');
    }
  };

  const runNeutralSync = async (connectorId) => {
    try {
      const res = await api.post(`/integrations/connectors/${connectorId}/sync`, {
        entityType: 'products',
        idempotencyKey: `ui-sync-${connectorId}-${Date.now()}`
      });
      setSyncResult(res.data);
      toast.success(`Exported ${res.data.payload?.recordCount ?? 0} product records`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Sync failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl"><FiCpu className="h-6 w-6" /></div>
          {t('intelligenceHub.title', 'Intelligent Pricing, Forecasting & ERP Hub')}
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          {t('intelligenceHub.subtitle', 'Explainable pricing recommendations, backtested material/demand forecasts, BI insights & neutral ERP exchange')}
        </p>
        <div className="flex flex-wrap gap-2 mt-4">
          {[
            ['pricing', t('intelligenceHub.tabPricing', 'Pricing Recommendations'), FiDollarSign],
            ['forecast', t('intelligenceHub.tabForecast', 'Cost & Demand Forecasting'), FiTrendingUp],
            ['bi', t('intelligenceHub.tabBi', 'Business Intelligence'), FiActivity],
            ['erp', t('intelligenceHub.tabErp', 'ERP Integrations'), FiLink]
          ].map(([k, lbl, Icon]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold ${tab === k ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
            >
              <Icon className="w-3.5 h-3.5" /> {lbl}
            </button>
          ))}
        </div>
      </div>

      {tab === 'pricing' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end text-xs">
            <div className="sm:col-span-2">
              <label className="font-semibold text-gray-600">Product</label>
              <select value={selectedProdId} onChange={(e) => setSelectedProdId(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
              </select>
            </div>
            <div>
              <label className="font-semibold text-gray-600">Min Margin %</label>
              <input type="number" step="0.1" value={minMarginPct} onChange={(e) => setMinMarginPct(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" />
            </div>
            <div>
              <label className="font-semibold text-gray-600">Target Margin %</label>
              <input type="number" step="0.1" value={targetMarginPct} onChange={(e) => setTargetMarginPct(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" />
            </div>
            <button onClick={loadPricingRec} className="px-4 py-2 bg-slate-900 text-white rounded-xl text-sm font-semibold">Analyze Price</button>
          </div>

          <div className="w-48 text-xs">
            <label className="font-semibold text-gray-600">Simulated Cost Increase (₹)</label>
            <input type="number" step="1" min="0" value={costDelta} onChange={(e) => setCostDelta(e.target.value)} className="w-full px-3 py-1.5 border rounded-xl mt-1 text-sm" />
          </div>

          {pricingRec && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="p-4 bg-slate-50 rounded-xl border"><div className="text-xs text-gray-500">Break-Even Price</div><div className="text-lg font-bold">₹{pricingRec.productRecommendation.breakEvenPrice.toFixed(2)}</div></div>
                <div className="p-4 bg-amber-50 rounded-xl border border-amber-200"><div className="text-xs text-amber-700">Min Acceptable Price</div><div className="text-lg font-bold text-amber-900">₹{pricingRec.productRecommendation.minimumAcceptablePrice.toFixed(2)}</div></div>
                <div className="p-4 bg-emerald-50 rounded-xl border border-emerald-200"><div className="text-xs text-emerald-700">Target Recommended Price</div><div className="text-lg font-bold text-emerald-900">₹{pricingRec.productRecommendation.recommendedSellingPrice.toFixed(2)}</div></div>
                <div className="p-4 bg-indigo-50 rounded-xl border border-indigo-200"><div className="text-xs text-indigo-700">Current Margin</div><div className="text-lg font-bold text-indigo-900">{pricingRec.productRecommendation.currentMarginPct.toFixed(2)}%</div></div>
              </div>

              <div className="p-3 bg-gray-50 border rounded-xl text-xs text-gray-700">
                <strong>Explanation:</strong> {pricingRec.productRecommendation.reason}
                <div className="text-gray-500 mt-1">{pricingRec.productRecommendation.methodology} — {pricingRec.productRecommendation.dataLimitations}</div>
              </div>

              <div className="overflow-x-auto border rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-gray-50 text-gray-600 uppercase">
                    <tr><th className="py-2 px-3">Pass-Through Strategy</th><th className="py-2 px-3 text-right">Assumed Cost</th><th className="py-2 px-3 text-right">Proposed Price</th><th className="py-2 px-3 text-right">Profit</th><th className="py-2 px-3 text-right">Margin %</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {pricingRec.productRecommendation.passThroughScenarios.map((s) => (
                      <tr key={s.strategy}>
                        <td className="py-2 px-3 font-semibold">{s.label}</td>
                        <td className="py-2 px-3 text-right">₹{s.assumedCost.toFixed(2)}</td>
                        <td className="py-2 px-3 text-right font-bold">₹{s.proposedSellingPrice.toFixed(2)}</td>
                        <td className="py-2 px-3 text-right">₹{s.resultingProfit.toFixed(2)}</td>
                        <td className="py-2 px-3 text-right">{s.resultingMarginPct.toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'forecast' && (
        <div className="space-y-6">
          <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-4">
            <div className="flex flex-wrap items-end gap-3 text-xs">
              <div className="flex-1 min-w-[200px]">
                <label className="font-semibold text-gray-600">Raw Material</label>
                <select value={selectedMatId} onChange={(e) => setSelectedMatId(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                  {materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
                </select>
              </div>
              <div className="w-40">
                <label className="font-semibold text-gray-600">Horizon</label>
                <select value={horizonDays} onChange={(e) => setHorizonDays(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                  <option value="7">7 Days</option>
                  <option value="30">30 Days</option>
                  <option value="90">90 Days</option>
                  <option value="180">180 Days</option>
                </select>
              </div>
              <button onClick={loadForecasts} className="px-4 py-2 bg-slate-900 text-white rounded-xl text-sm font-semibold">Generate Forecasts</button>
            </div>

            {matForecast && (
              <div className="space-y-3 border-t pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-sm">{matForecast.rawMaterial.name} — Method: {matForecast.selectedMethod} (Est. End: ₹{matForecast.predictedEndPrice})</span>
                  <span className="px-2 py-0.5 bg-amber-50 text-amber-800 rounded-full font-semibold">Estimate Only — Does Not Modify Prices</span>
                </div>
                {matForecast.warning && (
                  <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl text-xs flex items-center gap-2">
                    <FiAlertTriangle /> {matForecast.warning}
                  </div>
                )}
                {matForecast.backtest?.selectedMetrics?.mae != null && (
                  <div className="text-xs text-gray-600">
                    Chronological Backtest ({matForecast.backtest.testPoints} pts) — MAE: <strong>{matForecast.backtest.selectedMetrics.mae}</strong> | RMSE: <strong>{matForecast.backtest.selectedMetrics.rmse}</strong> | WAPE: <strong>{matForecast.backtest.selectedMetrics.wape ?? 'N/A'}%</strong>
                  </div>
                )}
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={[
                      ...matForecast.observedHistory.map((o, i) => ({ label: `Obs ${i + 1}`, observed: o.price })),
                      ...matForecast.forecastValues.map((v, i) => ({ label: `Fcst +${i + 1}`, forecast: v }))
                    ]}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="observed" stroke="#0f172a" strokeWidth={2} name="Observed" />
                      <Line type="monotone" dataKey="forecast" stroke="#4f46e5" strokeDasharray="5 5" strokeWidth={2} name="Forecast (Estimate)" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {demandForecast && (
              <div className="border-t pt-4 text-xs space-y-2">
                <div className="font-bold text-sm">Demand Forecast ({demandForecast.product.name}) — Projected Total: {demandForecast.totalProjectedDemand} units</div>
                <div className="text-gray-500">{demandForecast.disclaimer}</div>
              </div>
            )}
          </div>

          <form onSubmit={runProfitabilityForecast} className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-4">
            <h3 className="font-bold text-gray-900">Future Profitability Forecast (Excludes Collected GST)</h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs items-end">
              <div><label className="font-semibold">Expected Qty</label><input type="number" value={profitInputs.expectedSalesQty} onChange={(e) => setProfitInputs({ ...profitInputs, expectedSalesQty: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
              <div><label className="font-semibold">Selling Price (₹)</label><input type="number" value={profitInputs.sellingPrice} onChange={(e) => setProfitInputs({ ...profitInputs, sellingPrice: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
              <div><label className="font-semibold">Assumed Mfg Cost (₹)</label><input type="number" value={profitInputs.assumedManufacturingCost} onChange={(e) => setProfitInputs({ ...profitInputs, assumedManufacturingCost: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
              <div><label className="font-semibold">Discount %</label><input type="number" value={profitInputs.discountPct} onChange={(e) => setProfitInputs({ ...profitInputs, discountPct: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
              <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl text-sm font-semibold">Calculate Scenarios</button>
            </div>
            {profitResult && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                {Object.values(profitResult.scenarios).map((sc) => (
                  <div key={sc.scenario} className="p-3.5 border rounded-xl bg-gray-50 space-y-1">
                    <div className="font-bold text-gray-900">{sc.scenario}</div>
                    <div>Revenue: ₹{sc.projectedRevenue.toLocaleString('en-IN')}</div>
                    <div>Mfg Cost: ₹{sc.projectedManufacturingCost.toLocaleString('en-IN')}</div>
                    <div className="font-bold text-emerald-700">Product Profit: ₹{sc.projectedProductProfit.toLocaleString('en-IN')} ({sc.profitMarginPct}%)</div>
                  </div>
                ))}
              </div>
            )}
          </form>
        </div>
      )}

      {tab === 'bi' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-4">
          <h3 className="font-bold text-gray-900">Actionable Business Intelligence Insights</h3>
          {!biData || biData.insights.length === 0 ? (
            <div className="text-sm text-gray-500">No active anomalies or risk insights detected across your catalog.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {biData.insights.map((ins, i) => (
                <div key={i} className="p-4 border rounded-xl space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="uppercase font-bold text-indigo-700">{ins.category}</span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${ins.severity === 'critical' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>{ins.severity}</span>
                  </div>
                  <div className="font-bold text-sm text-gray-900">{ins.whatHappened}</div>
                  <div className="text-gray-600">{ins.whyItMatters}</div>
                  <div className="text-emerald-700 font-semibold">Action: {ins.suggestedAction}</div>
                  <Link to={ins.targetRoute} className="inline-block text-primary-600 font-semibold hover:underline">Open Related Module →</Link>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'erp' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-5">
          <form onSubmit={createConnector} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end text-xs">
            <div><label className="font-semibold">Connector Name</label><input required value={connForm.name} onChange={(e) => setConnForm({ ...connForm, name: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
            <div>
              <label className="font-semibold">Provider</label>
              <select value={connForm.provider} onChange={(e) => setConnForm({ ...connForm, provider: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                <option value="generic_rest">Generic REST JSON (Active)</option>
                <option value="generic_csv">Generic CSV Exchange (Active)</option>
                <option value="webhook">Signed Webhook</option>
                <option value="tally_prime">TallyPrime (Unconfigured Template)</option>
                <option value="zoho_books">Zoho Books (Unconfigured Template)</option>
              </select>
            </div>
            <div><label className="font-semibold">Base URL (Optional)</label><input value={connForm.baseUrl} onChange={(e) => setConnForm({ ...connForm, baseUrl: e.target.value })} placeholder="https://erp.example.com/hook" className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
            <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl text-sm font-semibold">Add Connector</button>
          </form>

          <div className="border rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-gray-50 text-gray-600 uppercase">
                <tr><th className="py-2.5 px-3">Name</th><th className="py-2.5 px-3">Provider</th><th className="py-2.5 px-3">Status</th><th className="py-2.5 px-3 text-right">Sync</th></tr>
              </thead>
              <tbody className="divide-y">
                {connectors.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2.5 px-3 font-semibold">{c.name}</td>
                    <td className="py-2.5 px-3">{c.provider}</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 rounded-full bg-slate-100 font-semibold">{c.status}</span></td>
                    <td className="py-2.5 px-3 text-right">
                      <button onClick={() => runNeutralSync(c.id)} className="px-3 py-1 bg-slate-900 text-white rounded-lg font-semibold">Export Neutral JSON</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {syncResult && (
            <pre className="bg-slate-900 text-slate-100 p-4 rounded-xl text-[11px] overflow-x-auto max-h-48">
              {JSON.stringify(syncResult.payload, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

export default IntelligenceHub;
