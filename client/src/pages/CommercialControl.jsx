import React, { useState, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { queryClient, invalidateCostCascade } from '../lib/queryClient';
import { toast } from 'react-hot-toast';
import { FiLayers, FiAlertTriangle, FiCheckCircle, FiUploadCloud, FiDownload, FiClock, FiSliders } from 'react-icons/fi';

export default function CommercialControl() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const tenantId = user?.manufacturerId || 'default';
  const [activeTab, setActiveTab] = useState('bulk');

  // Bulk Price State
  const [bulkUpdates, setBulkUpdates] = useState({});
  const [bulkReason, setBulkReason] = useState('');
  const [bulkPreview, setBulkPreview] = useState(null);

  // Import/Export State
  const [importModule, setImportModule] = useState('raw_materials');
  const [importMode, setImportMode] = useState('create_or_update');
  const [importFile, setImportFile] = useState(null);
  const [importPreview, setImportPreview] = useState(null);

  const { data: materials = [] } = useQuery({
    queryKey: ['raw-materials', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/raw-materials')).data
  });

  const { data: alertsData, refetch: refetchAlerts } = useQuery({
    queryKey: ['alerts', tenantId],
    queryFn: async () => (await api.get('/alerts', { params: { page: 1, limit: 50 } })).data,
    enabled: activeTab === 'alerts'
  });

  const { data: approvalRequests = [], refetch: refetchApprovals } = useQuery({
    queryKey: ['approvals', tenantId],
    queryFn: async () => (await api.get('/approvals/requests')).data,
    enabled: activeTab === 'approvals'
  });

  const { data: costVersions = [], refetch: refetchVersions } = useQuery({
    queryKey: ['cost-versions', tenantId],
    queryFn: async () => (await api.get('/cost-versions')).data,
    enabled: activeTab === 'versions'
  });

  const alerts = Array.isArray(alertsData) ? alertsData : (alertsData?.data || []);

  const handleBulkPreview = async () => {
    const updates = Object.entries(bulkUpdates)
      .filter(([, val]) => val !== '' && !isNaN(Number(val)))
      .map(([rawMaterialId, newPrice]) => ({ rawMaterialId: Number(rawMaterialId), newPrice: Number(newPrice) }));
    if (updates.length === 0) return toast.error('Enter at least one new price');
    try {
      const res = await api.post('/bulk-pricing/preview', { updates });
      setBulkPreview(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Preview failed');
    }
  };

  const handleBulkApply = async () => {
    const updates = Object.entries(bulkUpdates)
      .filter(([, val]) => val !== '' && !isNaN(Number(val)))
      .map(([rawMaterialId, newPrice]) => ({ rawMaterialId: Number(rawMaterialId), newPrice: Number(newPrice) }));
    try {
      const res = await api.post('/bulk-pricing/apply', { updates, reason: bulkReason || 'Bulk price update' });
      if (res.data.requiresApproval) {
        toast.success('Submitted bulk price change for approval');
      } else {
        toast.success(`Updated ${res.data.result.updatedMaterialsCount} materials & ${res.data.result.affectedProductsCount} products`);
        invalidateCostCascade();
      }
      setBulkUpdates({});
      setBulkPreview(null);
      queryClient.invalidateQueries({ queryKey: ['alerts'] });
      queryClient.invalidateQueries({ queryKey: ['approvals'] });
      queryClient.invalidateQueries({ queryKey: ['cost-versions'] });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Bulk update failed');
    }
  };

  const handleDownloadBlob = async (url, fallbackName) => {
    try {
      const res = await api.get(url, { responseType: 'blob' });
      const href = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = href;
      a.download = fallbackName;
      a.click();
      URL.revokeObjectURL(href);
    } catch {
      toast.error('Download failed');
    }
  };

  const handlePreviewImport = async (e) => {
    e.preventDefault();
    if (!importFile) return toast.error('Select a CSV or XLSX file');
    try {
      const fd = new FormData();
      fd.append('file', importFile);
      fd.append('module', importModule);
      fd.append('mode', importMode);
      const res = await api.post('/import-export/preview', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setImportPreview(res.data);
      toast.success(`Previewed ${res.data.validRows} valid rows (${res.data.invalidRows} invalid)`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Import preview failed');
    }
  };

  const handleConfirmImport = async () => {
    try {
      const res = await api.post(`/import-export/confirm/${importPreview.importJobId}`);
      toast.success(res.data.requiresApproval ? 'Import submitted for approval' : `Import applied: ${res.data.createdCount} created, ${res.data.updatedCount} updated`);
      setImportPreview(null);
      invalidateCostCascade();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Confirm import failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
          <div className="p-2.5 bg-amber-50 text-amber-600 rounded-xl"><FiSliders className="h-6 w-6" /></div>
          {t('commercialControl.title', 'Financial Control, Bulk Updates & Import/Export')}
        </h1>
        <div className="flex flex-wrap gap-2 mt-4">
          {[
            ['bulk', 'Bulk Price Updates'],
            ['approvals', 'Price Approvals'],
            ['alerts', 'Margin & Stock Alerts'],
            ['versions', 'Cost Versions & Rollback'],
            ['import', 'Excel / CSV Import & Export']
          ].map(([key, label]) => (
            <button key={key} onClick={() => setActiveTab(key)} className={`px-3.5 py-2 rounded-xl text-xs font-semibold ${activeTab === key ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'bulk' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input type="text" value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} placeholder="Reason for bulk price update..." className="flex-1 min-w-[240px] px-3 py-2 border rounded-xl text-sm" />
            <div className="flex gap-2">
              <button onClick={handleBulkPreview} className="px-4 py-2 bg-slate-900 text-white rounded-xl text-sm font-semibold">Preview Impact</button>
              <button onClick={handleBulkApply} className="px-4 py-2 bg-primary-600 text-white rounded-xl text-sm font-semibold">Apply Bulk Update</button>
            </div>
          </div>
          <div className="overflow-x-auto border rounded-xl">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50 text-xs text-gray-600 uppercase">
                <tr><th className="py-2.5 px-3">Material</th><th className="py-2.5 px-3 text-right">Current Price</th><th className="py-2.5 px-3 text-right">New Price</th></tr>
              </thead>
              <tbody className="divide-y">
                {materials.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 px-3 font-semibold">{m.name} ({m.unit})</td>
                    <td className="py-2 px-3 text-right">₹{Number(m.currentPrice).toFixed(2)}</td>
                    <td className="py-2 px-3 text-right w-44">
                      <input type="number" step="0.01" min="0" value={bulkUpdates[m.id] ?? ''} onChange={(e) => setBulkUpdates({ ...bulkUpdates, [m.id]: e.target.value })} placeholder="Leave blank" className="w-full px-2.5 py-1 border rounded-lg text-right text-sm" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bulkPreview && (
            <div className="bg-indigo-50 p-4 rounded-xl border border-indigo-200 text-xs space-y-2">
              <div className="font-bold text-indigo-900">
                Impact Summary: {bulkPreview.summary.totalAffectedProducts} affected products | Loss-making: {bulkPreview.summary.lossMakingCount} | Below Target Margin: {bulkPreview.summary.belowTargetMarginCount}
              </div>
              {bulkPreview.productImpacts.slice(0, 10).map((pi) => (
                <div key={pi.productId} className="flex justify-between bg-white px-3 py-1.5 rounded-lg">
                  <span>{pi.name} ({pi.sku})</span>
                  <span>₹{pi.previousCost} → <strong>₹{pi.newCost}</strong> (Margin: {pi.newMarginPct}%)</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'approvals' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-3">
          <h3 className="font-bold text-gray-800">Price Change Requests</h3>
          {approvalRequests.length === 0 ? <p className="text-sm text-gray-500">No price change requests found.</p> : (
            <div className="space-y-2">
              {approvalRequests.map((r) => (
                <div key={r.id} className="p-4 border rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
                  <div>
                    <div className="font-bold">#{r.id} — {r.requestType} <span className="ml-2 px-2 py-0.5 rounded-full text-xs bg-slate-100">{r.status}</span></div>
                    <div className="text-xs text-gray-500">{r.reason}</div>
                  </div>
                  {r.status === 'pending' && (
                    <div className="flex gap-2">
                      <button onClick={async () => { try { await api.post(`/approvals/requests/${r.id}/approve`); toast.success('Approved & applied'); invalidateCostCascade(); refetchApprovals(); } catch (e) { toast.error(e.response?.data?.error || 'Approve failed'); } }} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold">Approve & Apply</button>
                      <button onClick={async () => { try { await api.post(`/approvals/requests/${r.id}/reject`); toast.success('Rejected'); refetchApprovals(); } catch (e) { toast.error(e.response?.data?.error || 'Reject failed'); } }} className="px-3 py-1.5 bg-red-50 text-red-700 rounded-lg text-xs font-semibold">Reject</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'alerts' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-gray-800 flex items-center gap-2"><FiAlertTriangle className="text-amber-500" /> Business Alerts</h3>
            <button onClick={async () => { await api.post('/alerts/evaluate'); toast.success('Alerts refreshed'); refetchAlerts(); }} className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold">Evaluate Alerts</button>
          </div>
          {alerts.length === 0 ? <p className="text-sm text-gray-500">No alerts recorded.</p> : (
            <div className="space-y-2">
              {alerts.map((a) => (
                <div key={a.id} className="p-3.5 border rounded-xl flex justify-between items-start gap-3 text-sm">
                  <div>
                    <div className="font-bold">{a.title} <span className={`ml-2 text-xs px-2 py-0.5 rounded-full ${a.severity === 'critical' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>{a.severity}</span> <span className="text-xs text-gray-400">({a.status})</span></div>
                    <div className="text-xs text-gray-600 mt-0.5">{a.message}</div>
                    {a.suggestedAction && <div className="text-xs text-indigo-700 mt-0.5">{a.suggestedAction}</div>}
                  </div>
                  {a.status === 'new' && (
                    <button onClick={async () => { await api.patch(`/alerts/${a.id}/status`, { status: 'acknowledged' }); refetchAlerts(); }} className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 rounded-lg text-xs font-semibold">Acknowledge</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'versions' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-3">
          <h3 className="font-bold text-gray-800 flex items-center gap-2"><FiClock /> Cost Version History</h3>
          <div className="overflow-x-auto border rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-gray-50 uppercase text-gray-600">
                <tr><th className="py-2 px-3">Entity</th><th className="py-2 px-3">Ver</th><th className="py-2 px-3 text-right">Prev Cost</th><th className="py-2 px-3 text-right">New Cost</th><th className="py-2 px-3">Reason</th><th className="py-2 px-3 text-right">Restore</th></tr>
              </thead>
              <tbody className="divide-y">
                {costVersions.map((v) => (
                  <tr key={v.id}>
                    <td className="py-2 px-3 font-semibold">{v.entityType} #{v.entityId}</td>
                    <td className="py-2 px-3">v{v.versionNumber}</td>
                    <td className="py-2 px-3 text-right">{v.previousCost !== null ? `₹${Number(v.previousCost).toFixed(2)}` : '—'}</td>
                    <td className="py-2 px-3 text-right font-bold">₹{Number(v.newCost).toFixed(2)}</td>
                    <td className="py-2 px-3">{v.reason}</td>
                    <td className="py-2 px-3 text-right">
                      {v.entityType === 'raw_material' && (
                        <button onClick={async () => { try { const r = await api.post(`/cost-versions/${v.id}/restore`, { reason: `Restored v${v.versionNumber}` }); toast.success(r.data.requiresApproval ? 'Restoration submitted for approval' : 'Version restored'); invalidateCostCascade(); refetchVersions(); } catch (e) { toast.error(e.response?.data?.error || 'Restore failed'); } }} className="px-2 py-1 bg-indigo-50 text-indigo-700 rounded hover:bg-indigo-100 font-semibold">Restore</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'import' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3 border p-4 rounded-xl">
              <h3 className="font-bold text-gray-800 flex items-center gap-2"><FiUploadCloud /> Bulk Import (CSV / XLSX)</h3>
              <select value={importModule} onChange={(e) => setImportModule(e.target.value)} className="w-full px-3 py-2 border rounded-xl text-sm">
                <option value="raw_materials">Raw Materials</option>
                <option value="raw_material_prices">Raw Material Price Updates</option>
                <option value="suppliers">Suppliers</option>
                <option value="supplier_materials">Supplier-Material Quotations</option>
                <option value="components_bom">Components & BOM</option>
                <option value="products_bom">Products & BOM</option>
                <option value="packaging_hierarchy">Packaging Hierarchy</option>
                <option value="clients">Clients</option>
                <option value="client_prices">Client Prices</option>
                <option value="pricing_tiers">Pricing Tiers</option>
                <option value="inventory_opening">Inventory Opening Balances</option>
              </select>
              <div className="flex gap-2">
                <button type="button" onClick={() => handleDownloadBlob(`/import-export/template?module=${importModule}&format=csv`, `${importModule}_template.csv`)} className="px-3 py-1.5 border rounded-lg text-xs font-semibold">Download CSV Template</button>
                <button type="button" onClick={() => handleDownloadBlob(`/import-export/template?module=${importModule}&format=xlsx`, `${importModule}_template.xlsx`)} className="px-3 py-1.5 border rounded-lg text-xs font-semibold">Download XLSX Template</button>
              </div>
              <form onSubmit={handlePreviewImport} className="space-y-2">
                <select value={importMode} onChange={(e) => setImportMode(e.target.value)} className="w-full px-3 py-2 border rounded-xl text-sm">
                  <option value="create_or_update">Create or Update</option>
                  <option value="create_only">Create New Only</option>
                  <option value="update_only">Update Existing Only</option>
                </select>
                <input type="file" accept=".csv,.xlsx" onChange={(e) => setImportFile(e.target.files?.[0] || null)} className="w-full text-xs" />
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-xl text-sm font-semibold">Upload & Preview</button>
              </form>
              {importPreview && (
                <div className="bg-emerald-50 p-3 rounded-xl text-xs space-y-2">
                  <div>Total: {importPreview.totalRows} | Valid: <strong>{importPreview.validRows}</strong> | Invalid: <strong className="text-red-700">{importPreview.invalidRows}</strong></div>
                  {importPreview.errors?.slice(0, 5).map((er, i) => <div key={i} className="text-red-700">Row {er.rowNumber}: {er.error}</div>)}
                  {importPreview.validRows > 0 && <button onClick={handleConfirmImport} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg font-semibold">Confirm & Apply Import</button>}
                </div>
              )}
            </div>

            <div className="space-y-3 border p-4 rounded-xl">
              <h3 className="font-bold text-gray-800 flex items-center gap-2"><FiDownload /> Full-Dataset Export</h3>
              <p className="text-xs text-gray-500">Exports all authorized tenant records with formula-injection protection.</p>
              <div className="grid grid-cols-2 gap-2">
                {['raw_materials', 'products', 'components', 'suppliers', 'supplier_materials', 'clients'].map((mod) => (
                  <React.Fragment key={mod}>
                    <button onClick={() => handleDownloadBlob(`/import-export/export?module=${mod}&format=csv`, `${mod}.csv`)} className="px-3 py-2 border rounded-xl text-xs font-semibold hover:bg-gray-50">{mod} (CSV)</button>
                    <button onClick={() => handleDownloadBlob(`/import-export/export?module=${mod}&format=xlsx`, `${mod}.xlsx`)} className="px-3 py-2 border rounded-xl text-xs font-semibold hover:bg-gray-50">{mod} (XLSX)</button>
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
