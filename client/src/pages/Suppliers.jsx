import React, { useState, useContext, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { queryClient, invalidateCostCascade } from '../lib/queryClient';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import Pagination from '../components/ui/Pagination';
import { toast } from 'react-hot-toast';
import { FiTruck, FiPlus, FiSearch, FiEdit2, FiArchive, FiBarChart2, FiCheckCircle, FiX } from 'react-icons/fi';

export default function Suppliers() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const tenantId = user?.manufacturerId || 'default';

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', code: '', companyName: '', contactPerson: '', phone: '', email: '', city: '', state: '', gstin: '', paymentTerms: '', leadTimeDays: 0 });

  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [quoteForm, setQuoteForm] = useState({ rawMaterialId: '', quotedPrice: '', unit: 'kg', moq: 1, orderIncrement: 1, transportCost: 0, discountPct: 0, isPreferred: false });

  const [compareMatId, setCompareMatId] = useState('');
  const [compareQty, setCompareQty] = useState('100');
  const [comparison, setComparison] = useState(null);

  useEffect(() => { setPage(1); }, [status, debouncedSearch]);

  const { data: supResult, isLoading, refetch } = useQuery({
    queryKey: ['suppliers', tenantId, { status, search: debouncedSearch, page, limit }],
    queryFn: async () => (await api.get('/suppliers', { params: { status, page, limit, ...(debouncedSearch ? { search: debouncedSearch } : {}) } })).data,
    placeholderData: (prev) => prev
  });

  const { data: materials = [] } = useQuery({
    queryKey: ['raw-materials', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/raw-materials')).data
  });

  const suppliers = Array.isArray(supResult) ? supResult : (supResult?.data || []);
  const pagination = Array.isArray(supResult) ? null : supResult?.pagination;

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', code: '', companyName: '', contactPerson: '', phone: '', email: '', city: '', state: '', gstin: '', paymentTerms: '', leadTimeDays: 0 });
    setShowModal(true);
  };

  const openEdit = (s) => {
    setEditing(s);
    setForm({
      name: s.name || '', code: s.code || '', companyName: s.companyName || '', contactPerson: s.contactPerson || '',
      phone: s.phone || '', email: s.email || '', city: s.city || '', state: s.state || '',
      gstin: s.gstin || '', paymentTerms: s.paymentTerms || '', leadTimeDays: s.leadTimeDays || 0
    });
    setShowModal(true);
  };

  const handleSaveSupplier = async (e) => {
    e.preventDefault();
    try {
      if (editing) {
        await api.put(`/suppliers/${editing.id}`, form);
        toast.success(t('suppliers.updated', 'Supplier updated'));
      } else {
        await api.post('/suppliers', form);
        toast.success(t('suppliers.created', 'Supplier created'));
      }
      setShowModal(false);
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save supplier');
    }
  };

  const handleArchive = async (s) => {
    if (!window.confirm(`Archive supplier '${s.name}'?`)) return;
    try {
      await api.delete(`/suppliers/${s.id}`);
      toast.success('Supplier archived');
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Archive failed');
    }
  };

  const openQuotes = async (s) => {
    try {
      const res = await api.get(`/suppliers/${s.id}`);
      setSelectedSupplier(res.data);
      if (materials.length > 0) {
        setQuoteForm((prev) => ({ ...prev, rawMaterialId: String(materials[0].id), unit: materials[0].unit }));
      }
    } catch {
      toast.error('Failed to load supplier details');
    }
  };

  const handleSaveQuote = async (e) => {
    e.preventDefault();
    try {
      await api.post(`/suppliers/${selectedSupplier.id}/materials`, quoteForm);
      toast.success('Supplier quotation saved');
      const res = await api.get(`/suppliers/${selectedSupplier.id}`);
      setSelectedSupplier(res.data);
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save quote');
    }
  };

  const runComparison = async () => {
    if (!compareMatId) return toast.error('Select a raw material to compare');
    try {
      const res = await api.get('/suppliers/compare', { params: { rawMaterialId: compareMatId, quantity: compareQty || 100 } });
      setComparison(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Comparison failed');
    }
  };

  const handleProposePrice = async (supplierMaterialId) => {
    try {
      const res = await api.post('/suppliers/propose-price', { supplierMaterialId, quantity: Number(compareQty || 100) });
      if (res.data.requiresApproval) {
        toast.success('Price change request submitted for approval');
      } else {
        toast.success('Authoritative raw material price updated & propagated');
        invalidateCostCascade();
      }
      runComparison();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to propose price');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl"><FiTruck className="h-6 w-6" /></div>
            {t('suppliers.title', 'Supplier Management & Procurement')}
          </h1>
          <p className="text-sm text-gray-500 mt-1">{t('suppliers.subtitle', 'Manage suppliers, material quotes, MOQ rules, and compare effective procurement costs')}</p>
        </div>
        <button onClick={openCreate} className="inline-flex items-center px-4 py-2.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-sm font-semibold shadow-sm">
          <FiPlus className="mr-2 h-4 w-4" /> {t('suppliers.add', 'Add Supplier')}
        </button>
      </div>

      {/* Procurement Comparison Bar */}
      <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-gray-800">
          <FiBarChart2 className="text-indigo-600" /> {t('suppliers.compareTitle', 'Supplier Price Comparison & Effective Cost Calculator')}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-semibold text-gray-600 mb-1">Raw Material</label>
            <select value={compareMatId} onChange={(e) => setCompareMatId(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-xl text-sm">
              <option value="">Select raw material...</option>
              {materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
            </select>
          </div>
          <div className="w-40">
            <label className="block text-xs font-semibold text-gray-600 mb-1">Requested Qty</label>
            <input type="number" step="0.01" min="0.01" value={compareQty} onChange={(e) => setCompareQty(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-xl text-sm" />
          </div>
          <button onClick={runComparison} className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-sm font-semibold">
            {t('suppliers.compareBtn', 'Compare Suppliers')}
          </button>
        </div>

        {comparison && (
          <div className="overflow-x-auto border border-gray-200 rounded-xl">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50 text-xs text-gray-600 uppercase">
                <tr>
                  <th className="py-2.5 px-3">Supplier</th>
                  <th className="py-2.5 px-3 text-right">Quoted</th>
                  <th className="py-2.5 px-3 text-right">Purchase Qty</th>
                  <th className="py-2.5 px-3 text-right">Excess</th>
                  <th className="py-2.5 px-3 text-right">Total Spend</th>
                  <th className="py-2.5 px-3 text-right">Effective / {comparison.rawMaterial.unit}</th>
                  <th className="py-2.5 px-3">Recommendations</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {comparison.suppliers.length === 0 ? (
                  <tr><td colSpan="8" className="py-4 text-center text-gray-500">No supplier quotations linked to this material yet.</td></tr>
                ) : comparison.suppliers.map((s) => (
                  <tr key={s.supplierMaterialId}>
                    <td className="py-2.5 px-3 font-semibold">{s.supplierName} <span className="text-xs text-gray-400">({s.supplierCode})</span></td>
                    <td className="py-2.5 px-3 text-right">₹{s.quotedPrice.toFixed(2)}/{s.supplierUnit}</td>
                    <td className="py-2.5 px-3 text-right">{s.actualPurchaseQtyInMaterialUnit} {s.materialUnit}</td>
                    <td className="py-2.5 px-3 text-right text-amber-600">{s.excessQty > 0 ? `+${s.excessQty}` : '0'}</td>
                    <td className="py-2.5 px-3 text-right font-semibold">₹{s.totalProcurementCost.toLocaleString('en-IN')}</td>
                    <td className="py-2.5 px-3 text-right font-bold text-indigo-700">₹{s.effectiveUnitCost.toFixed(2)}</td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {s.recommendations.map((r) => (
                          <span key={r} className="px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded-full text-[10px] font-semibold">{r.replace(/_/g, ' ')}</span>
                        ))}
                        {s.isExpired && <span className="px-2 py-0.5 bg-red-50 text-red-700 rounded-full text-[10px] font-semibold">expired</span>}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button onClick={() => handleProposePrice(s.supplierMaterialId)} className="px-2.5 py-1 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg text-xs font-semibold">
                        Propose Cost
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Filter & Search */}
      <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <FiSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search suppliers by name, code, city..." className="w-full pl-10 pr-4 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm" />
        </div>
        <div className="flex bg-gray-100 p-1 rounded-xl text-xs font-semibold">
          <button onClick={() => setStatus('active')} className={`px-3 py-1.5 rounded-lg ${status === 'active' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'}`}>Active</button>
          <button onClick={() => setStatus('archived')} className={`px-3 py-1.5 rounded-lg ${status === 'archived' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'}`}>Archived</button>
        </div>
      </div>

      {/* Suppliers Table */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-gray-50 text-xs text-gray-600 uppercase border-b border-gray-200">
              <tr>
                <th className="py-3 px-4">Code</th>
                <th className="py-3 px-4">Supplier Name</th>
                <th className="py-3 px-4">City / State</th>
                <th className="py-3 px-4">GSTIN</th>
                <th className="py-3 px-4 text-center">Lead Time</th>
                <th className="py-3 px-4 text-center">Materials</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {isLoading ? (
                <tr><td colSpan="7" className="py-8 text-center text-gray-400">Loading suppliers...</td></tr>
              ) : suppliers.length === 0 ? (
                <tr><td colSpan="7" className="py-8 text-center text-gray-400">No suppliers found.</td></tr>
              ) : suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-gray-50">
                  <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-700">{s.code}</td>
                  <td className="py-3 px-4 font-semibold text-gray-900">{s.name}</td>
                  <td className="py-3 px-4 text-gray-600">{[s.city, s.state].filter(Boolean).join(', ') || '—'}</td>
                  <td className="py-3 px-4 font-mono text-xs text-gray-600">{s.gstin || '—'}</td>
                  <td className="py-3 px-4 text-center">{s.leadTimeDays || 0}d</td>
                  <td className="py-3 px-4 text-center">{s.materialsCount ?? 0}</td>
                  <td className="py-3 px-4 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <button onClick={() => openQuotes(s)} className="px-2.5 py-1 bg-indigo-50 text-indigo-700 rounded-lg text-xs font-semibold hover:bg-indigo-100">Quotes</button>
                      <button onClick={() => openEdit(s)} className="p-1.5 text-gray-500 hover:text-gray-900 rounded-lg hover:bg-gray-100"><FiEdit2 className="h-4 w-4" /></button>
                      {!s.isArchived && <button onClick={() => handleArchive(s)} className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50"><FiArchive className="h-4 w-4" /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination pagination={pagination} onPageChange={setPage} onLimitChange={(l) => { setLimit(l); setPage(1); }} />
      </div>

      {/* Add/Edit Supplier Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl relative max-h-[90vh] overflow-y-auto">
            <button onClick={() => setShowModal(false)} className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"><FiX className="h-5 w-5" /></button>
            <h3 className="text-lg font-bold text-gray-900 mb-4">{editing ? 'Edit Supplier' : 'Add Supplier'}</h3>
            <form onSubmit={handleSaveSupplier} className="grid grid-cols-2 gap-3 text-sm">
              <div><label className="text-xs font-semibold text-gray-600">Code *</label><input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">Name *</label><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">Contact Person</label><input value={form.contactPerson} onChange={(e) => setForm({ ...form, contactPerson: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">Phone</label><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">City</label><input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">State</label><input value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">GSTIN</label><input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold text-gray-600">Lead Time (Days)</label><input type="number" min="0" value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: Number(e.target.value) })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div className="col-span-2 flex justify-end gap-2 mt-3">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 border rounded-xl">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl font-semibold">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Supplier Quotes Modal */}
      {selectedSupplier && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl relative max-h-[90vh] overflow-y-auto space-y-4">
            <button onClick={() => setSelectedSupplier(null)} className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"><FiX className="h-5 w-5" /></button>
            <h3 className="text-lg font-bold text-gray-900">Supplier Quotes — {selectedSupplier.name}</h3>
            <form onSubmit={handleSaveQuote} className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-gray-50 p-4 rounded-xl text-xs">
              <div>
                <label className="font-semibold text-gray-600">Material *</label>
                <select required value={quoteForm.rawMaterialId} onChange={(e) => setQuoteForm({ ...quoteForm, rawMaterialId: e.target.value })} className="w-full px-2.5 py-1.5 border rounded-lg mt-1 bg-white">
                  {materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
                </select>
              </div>
              <div><label className="font-semibold text-gray-600">Quoted Price *</label><input type="number" step="0.01" min="0" required value={quoteForm.quotedPrice} onChange={(e) => setQuoteForm({ ...quoteForm, quotedPrice: e.target.value })} className="w-full px-2.5 py-1.5 border rounded-lg mt-1 bg-white" /></div>
              <div><label className="font-semibold text-gray-600">Unit</label><input value={quoteForm.unit} onChange={(e) => setQuoteForm({ ...quoteForm, unit: e.target.value })} className="w-full px-2.5 py-1.5 border rounded-lg mt-1 bg-white" /></div>
              <div><label className="font-semibold text-gray-600">MOQ</label><input type="number" step="0.01" min="0.01" value={quoteForm.moq} onChange={(e) => setQuoteForm({ ...quoteForm, moq: e.target.value })} className="w-full px-2.5 py-1.5 border rounded-lg mt-1 bg-white" /></div>
              <div><label className="font-semibold text-gray-600">Transport Cost</label><input type="number" step="0.01" min="0" value={quoteForm.transportCost} onChange={(e) => setQuoteForm({ ...quoteForm, transportCost: e.target.value })} className="w-full px-2.5 py-1.5 border rounded-lg mt-1 bg-white" /></div>
              <div className="flex items-end"><button type="submit" className="w-full py-1.5 bg-primary-600 text-white rounded-lg font-semibold">Save Quote</button></div>
            </form>
            <div className="border rounded-xl overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-gray-50 text-gray-600 uppercase">
                  <tr><th className="py-2 px-3">Material</th><th className="py-2 px-3 text-right">Quoted</th><th className="py-2 px-3 text-right">MOQ</th><th className="py-2 px-3 text-right">Transport</th></tr>
                </thead>
                <tbody className="divide-y">
                  {(selectedSupplier.supplierMaterials || []).map((sm) => (
                    <tr key={sm.id}>
                      <td className="py-2 px-3 font-semibold">{sm.rawMaterial?.name}</td>
                      <td className="py-2 px-3 text-right">₹{Number(sm.quotedPrice).toFixed(2)}/{sm.unit}</td>
                      <td className="py-2 px-3 text-right">{Number(sm.moq)}</td>
                      <td className="py-2 px-3 text-right">₹{Number(sm.transportCost).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
