import React, { useState, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { queryClient, invalidateSalesCascade } from '../lib/queryClient';
import Pagination from '../components/ui/Pagination';
import { toast } from 'react-hot-toast';
import { FiFileText, FiPlus, FiDownload, FiCheck, FiArrowRightCircle, FiX } from 'react-icons/fi';

export default function Quotations() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const tenantId = user?.manufacturerId || 'default';

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [showCreate, setShowCreate] = useState(false);
  const [clientId, setClientId] = useState('');
  const [items, setItems] = useState([{ productId: '', quantity: 10, discountPct: 0 }]);
  const [notes, setNotes] = useState('');

  const { data: qtResult, isLoading, refetch } = useQuery({
    queryKey: ['quotations', tenantId, { page, limit }],
    queryFn: async () => (await api.get('/quotations', { params: { page, limit } })).data,
    placeholderData: (prev) => prev
  });

  const { data: clients = [] } = useQuery({
    queryKey: ['clients', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/clients')).data
  });

  const { data: products = [] } = useQuery({
    queryKey: ['products', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/products')).data
  });

  const quotations = Array.isArray(qtResult) ? qtResult : (qtResult?.data || []);
  const pagination = Array.isArray(qtResult) ? null : qtResult?.pagination;

  const handleCreate = async (e) => {
    e.preventDefault();
    try {
      const cleanItems = items.filter((i) => i.productId && Number(i.quantity) > 0).map((i) => ({
        productId: Number(i.productId),
        quantity: Number(i.quantity),
        discountPct: Number(i.discountPct || 0)
      }));
      await api.post('/quotations', { clientId: Number(clientId), items: cleanItems, notes });
      toast.success('Quotation created');
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ['quotations'] });
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to create quotation');
    }
  };

  const handleStatus = async (id, status) => {
    try {
      await api.patch(`/quotations/${id}/status`, { status });
      toast.success(`Quotation marked ${status}`);
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Status update failed');
    }
  };

  const handleDownloadPdf = async (q) => {
    try {
      const res = await api.get(`/quotations/${q.id}/pdf`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${q.quotationNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('PDF generation failed');
    }
  };

  const handleConvert = async (id) => {
    try {
      await api.post(`/quotations/${id}/convert-to-sale`);
      toast.success('Quotation converted to sales!');
      invalidateSalesCascade();
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Conversion failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl"><FiFileText className="h-6 w-6" /></div>
            {t('quotations.title', 'Commercial Quotations & GST')}
          </h1>
          <p className="text-sm text-gray-500 mt-1">Create multi-product quotations with quantity tiers, GST calculation, A4 PDF export, and sale conversion</p>
        </div>
        <button onClick={() => { setClientId(clients[0]?.id ? String(clients[0].id) : ''); setItems([{ productId: products[0]?.id ? String(products[0].id) : '', quantity: 10, discountPct: 0 }]); setShowCreate(true); }} className="inline-flex items-center px-4 py-2.5 bg-primary-600 text-white rounded-xl text-sm font-semibold">
          <FiPlus className="mr-2 h-4 w-4" /> New Quotation
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-gray-50 text-xs text-gray-600 uppercase border-b">
              <tr>
                <th className="py-3 px-4">Number</th>
                <th className="py-3 px-4">Client</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Taxable</th>
                <th className="py-3 px-4 text-right">GST</th>
                <th className="py-3 px-4 text-right">Grand Total</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {isLoading ? (
                <tr><td colSpan="7" className="py-8 text-center text-gray-400">Loading quotations...</td></tr>
              ) : quotations.length === 0 ? (
                <tr><td colSpan="7" className="py-8 text-center text-gray-400">No quotations created yet.</td></tr>
              ) : quotations.map((q) => (
                <tr key={q.id} className="hover:bg-gray-50">
                  <td className="py-3 px-4 font-mono font-semibold">{q.quotationNumber}</td>
                  <td className="py-3 px-4 font-semibold">{q.client?.name}</td>
                  <td className="py-3 px-4"><span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100">{q.status}</span></td>
                  <td className="py-3 px-4 text-right">₹{Number(q.taxableTotal).toFixed(2)}</td>
                  <td className="py-3 px-4 text-right">₹{Number(q.taxTotal).toFixed(2)}</td>
                  <td className="py-3 px-4 text-right font-bold">₹{Number(q.grandTotal).toFixed(2)}</td>
                  <td className="py-3 px-4 text-right">
                    <div className="flex justify-end gap-1.5">
                      <button onClick={() => handleDownloadPdf(q)} className="px-2 py-1 border rounded-lg text-xs font-semibold hover:bg-gray-100 inline-flex items-center gap-1"><FiDownload className="w-3 h-3" /> PDF</button>
                      {q.status === 'draft' && <button onClick={() => handleStatus(q.id, 'issued')} className="px-2 py-1 bg-indigo-50 text-indigo-700 rounded-lg text-xs font-semibold">Issue</button>}
                      {q.status === 'issued' && <button onClick={() => handleStatus(q.id, 'accepted')} className="px-2 py-1 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1"><FiCheck className="w-3 h-3" /> Accept</button>}
                      {q.status === 'accepted' && !q.convertedSaleIds && <button onClick={() => handleConvert(q.id)} className="px-2 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1"><FiArrowRightCircle className="w-3 h-3" /> Convert to Sale</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination pagination={pagination} onPageChange={setPage} onLimitChange={(l) => { setLimit(l); setPage(1); }} />
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl relative max-h-[90vh] overflow-y-auto space-y-4">
            <button onClick={() => setShowCreate(false)} className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"><FiX className="h-5 w-5" /></button>
            <h3 className="text-lg font-bold text-gray-900">Create Commercial Quotation</h3>
            <form onSubmit={handleCreate} className="space-y-4 text-sm">
              <div>
                <label className="text-xs font-semibold text-gray-600">Client *</label>
                <select required value={clientId} onChange={(e) => setClientId(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1">
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
                </select>
              </div>
              <div className="space-y-2">
                <label className="text-xs font-semibold text-gray-600">Line Items</label>
                {items.map((item, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2">
                    <select required value={item.productId} onChange={(e) => { const next = [...items]; next[idx].productId = e.target.value; setItems(next); }} className="col-span-6 px-2.5 py-2 border rounded-xl">
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
                    </select>
                    <input type="number" step="0.01" min="0.01" required value={item.quantity} onChange={(e) => { const next = [...items]; next[idx].quantity = e.target.value; setItems(next); }} placeholder="Qty" className="col-span-3 px-2.5 py-2 border rounded-xl" />
                    <input type="number" step="0.1" min="0" max="100" value={item.discountPct} onChange={(e) => { const next = [...items]; next[idx].discountPct = e.target.value; setItems(next); }} placeholder="Disc %" className="col-span-3 px-2.5 py-2 border rounded-xl" />
                  </div>
                ))}
                <button type="button" onClick={() => setItems([...items, { productId: products[0]?.id ? String(products[0].id) : '', quantity: 10, discountPct: 0 }])} className="text-xs text-primary-600 font-semibold">+ Add Line Item</button>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-600">Notes</label>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-3 py-2 border rounded-xl mt-1" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 border rounded-xl">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl font-semibold">Create Draft</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
