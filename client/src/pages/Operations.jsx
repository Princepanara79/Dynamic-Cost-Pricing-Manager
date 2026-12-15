import React, { useState, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { queryClient } from '../lib/queryClient';
import Pagination from '../components/ui/Pagination';
import { toast } from 'react-hot-toast';
import { FiDatabase, FiPlus, FiCheckCircle, FiX } from 'react-icons/fi';

export default function Operations() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const tenantId = user?.manufacturerId || 'default';
  const [tab, setTab] = useState('inventory');
  const [page, setPage] = useState(1);

  const [receiptForm, setReceiptForm] = useState({ rawMaterialId: '', supplierId: '', quantity: '', actualUnitPrice: '', transportCost: 0 });
  const [batchForm, setBatchForm] = useState({ productId: '', plannedQty: 100 });
  const [completeModalBatch, setCompleteModalBatch] = useState(null);
  const [completeForm, setCompleteForm] = useState({ actualGoodQty: '', rejectedQty: 0, actualLabourCost: 0, actualMachineryCost: 0, actualPackagingCost: 0, actualOverheadCost: 0 });

  const { data: stockRes, refetch: refetchStock } = useQuery({
    queryKey: ['inventory-stock', tenantId, page],
    queryFn: async () => (await api.get('/inventory/stock', { params: { page, limit: 25 } })).data
  });

  const { data: movementsRes, refetch: refetchMovements } = useQuery({
    queryKey: ['inventory-movements', tenantId, page],
    queryFn: async () => (await api.get('/inventory/movements', { params: { page, limit: 25 } })).data,
    enabled: tab === 'movements'
  });

  const { data: batchesRes, refetch: refetchBatches } = useQuery({
    queryKey: ['production-batches', tenantId, page],
    queryFn: async () => (await api.get('/production-batches', { params: { page, limit: 25 } })).data,
    enabled: tab === 'batches'
  });

  const { data: materials = [] } = useQuery({
    queryKey: ['raw-materials', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/raw-materials')).data
  });

  const { data: suppliers = [] } = useQuery({
    queryKey: ['suppliers', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/suppliers')).data
  });

  const { data: products = [] } = useQuery({
    queryKey: ['products', tenantId, 'dropdown'],
    queryFn: async () => (await api.get('/products')).data
  });

  const stock = Array.isArray(stockRes) ? stockRes : (stockRes?.data || []);
  const stockPag = Array.isArray(stockRes) ? null : stockRes?.pagination;
  const movements = Array.isArray(movementsRes) ? movementsRes : (movementsRes?.data || []);
  const batches = Array.isArray(batchesRes) ? batchesRes : (batchesRes?.data || []);

  const handleReceipt = async (e) => {
    e.preventDefault();
    try {
      await api.post('/inventory/receipts', {
        rawMaterialId: Number(receiptForm.rawMaterialId),
        supplierId: receiptForm.supplierId ? Number(receiptForm.supplierId) : null,
        quantity: Number(receiptForm.quantity),
        actualUnitPrice: Number(receiptForm.actualUnitPrice),
        transportCost: Number(receiptForm.transportCost || 0)
      });
      toast.success('Purchase receipt recorded');
      setReceiptForm({ rawMaterialId: '', supplierId: '', quantity: '', actualUnitPrice: '', transportCost: 0 });
      queryClient.invalidateQueries({ queryKey: ['inventory-stock'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-movements'] });
      queryClient.invalidateQueries({ queryKey: ['alerts'] });
      refetchStock();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Receipt failed');
    }
  };

  const handleCreateBatch = async (e) => {
    e.preventDefault();
    try {
      await api.post('/production-batches', {
        productId: Number(batchForm.productId),
        plannedQty: Number(batchForm.plannedQty)
      });
      toast.success('Production batch created');
      refetchBatches();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Batch creation failed');
    }
  };

  const handleCompleteBatch = async (e) => {
    e.preventDefault();
    try {
      await api.post(`/production-batches/${completeModalBatch.id}/complete`, {
        actualGoodQty: Number(completeForm.actualGoodQty),
        rejectedQty: Number(completeForm.rejectedQty || 0),
        actualLabourCost: Number(completeForm.actualLabourCost || 0),
        actualMachineryCost: Number(completeForm.actualMachineryCost || 0),
        actualPackagingCost: Number(completeForm.actualPackagingCost || 0),
        actualOverheadCost: Number(completeForm.actualOverheadCost || 0)
      });
      toast.success('Batch completed & variance calculated');
      setCompleteModalBatch(null);
      refetchBatches();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Batch completion failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
          <div className="p-2.5 bg-emerald-50 text-emerald-600 rounded-xl"><FiDatabase className="h-6 w-6" /></div>
          {t('operations.title', 'Inventory & Production Batch Costing')}
        </h1>
        <div className="flex gap-2 mt-4">
          {[['inventory', 'Stock & Purchase Receipts'], ['movements', 'Movement Ledger'], ['batches', 'Production Batches']].map(([k, lbl]) => (
            <button key={k} onClick={() => { setTab(k); setPage(1); }} className={`px-3.5 py-2 rounded-xl text-xs font-semibold ${tab === k ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700'}`}>
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {tab === 'inventory' && (
        <div className="space-y-6">
          <form onSubmit={handleReceipt} className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm grid grid-cols-2 sm:grid-cols-6 gap-3 items-end text-xs">
            <div className="col-span-2">
              <label className="font-semibold text-gray-600">Raw Material *</label>
              <select required value={receiptForm.rawMaterialId} onChange={(e) => setReceiptForm({ ...receiptForm, rawMaterialId: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                <option value="">Select material...</option>
                {materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
              </select>
            </div>
            <div>
              <label className="font-semibold text-gray-600">Supplier</label>
              <select value={receiptForm.supplierId} onChange={(e) => setReceiptForm({ ...receiptForm, supplierId: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm">
                <option value="">Optional...</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div><label className="font-semibold text-gray-600">Qty *</label><input type="number" step="0.01" min="0.01" required value={receiptForm.quantity} onChange={(e) => setReceiptForm({ ...receiptForm, quantity: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
            <div><label className="font-semibold text-gray-600">Unit Price *</label><input type="number" step="0.01" min="0" required value={receiptForm.actualUnitPrice} onChange={(e) => setReceiptForm({ ...receiptForm, actualUnitPrice: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1 text-sm" /></div>
            <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl text-sm font-semibold">Record Receipt</button>
          </form>

          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50 text-xs text-gray-600 uppercase border-b">
                <tr><th className="py-3 px-4">Material</th><th className="py-3 px-4 text-right">On Hand</th><th className="py-3 px-4 text-right">Available</th><th className="py-3 px-4 text-right">Weighted Avg Cost</th><th className="py-3 px-4 text-right">Valuation</th><th className="py-3 px-4">Status</th></tr>
              </thead>
              <tbody className="divide-y">
                {stock.map((m) => (
                  <tr key={m.id}>
                    <td className="py-3 px-4 font-semibold">{m.name} <span className="text-xs text-gray-400">({m.unit})</span></td>
                    <td className="py-3 px-4 text-right">{m.onHandQty}</td>
                    <td className="py-3 px-4 text-right">{m.availableQty}</td>
                    <td className="py-3 px-4 text-right">₹{m.weightedAvgCost.toFixed(2)}</td>
                    <td className="py-3 px-4 text-right font-bold">₹{m.stockValuation.toLocaleString('en-IN')}</td>
                    <td className="py-3 px-4">{m.isLowStock ? <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded-full text-xs font-semibold">Low Stock</span> : <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded-full text-xs font-semibold">OK</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination pagination={stockPag} onPageChange={setPage} />
          </div>
        </div>
      )}

      {tab === 'movements' && (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <table className="w-full text-xs text-left">
            <thead className="bg-gray-50 uppercase text-gray-600 border-b">
              <tr><th className="py-2.5 px-3">Date</th><th className="py-2.5 px-3">Material</th><th className="py-2.5 px-3">Type</th><th className="py-2.5 px-3 text-right">Qty</th><th className="py-2.5 px-3 text-right">Unit Cost</th><th className="py-2.5 px-3 text-right">Balance After</th></tr>
            </thead>
            <tbody className="divide-y">
              {movements.map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2 px-3">{new Date(tx.effectiveDate).toLocaleDateString()}</td>
                  <td className="py-2 px-3 font-semibold">{tx.rawMaterial?.name}</td>
                  <td className="py-2 px-3">{tx.movementType} ({tx.direction})</td>
                  <td className="py-2 px-3 text-right">{Number(tx.quantity).toFixed(2)} {tx.unit}</td>
                  <td className="py-2 px-3 text-right">₹{Number(tx.unitCost).toFixed(2)}</td>
                  <td className="py-2 px-3 text-right font-semibold">{Number(tx.balanceAfterQty).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'batches' && (
        <div className="space-y-6">
          <form onSubmit={handleCreateBatch} className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm flex flex-wrap gap-3 items-end text-sm">
            <div className="flex-1 min-w-[200px]">
              <label className="text-xs font-semibold text-gray-600">Product *</label>
              <select required value={batchForm.productId} onChange={(e) => setBatchForm({ ...batchForm, productId: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1">
                <option value="">Select product...</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
              </select>
            </div>
            <div className="w-40">
              <label className="text-xs font-semibold text-gray-600">Planned Qty *</label>
              <input type="number" min="1" required value={batchForm.plannedQty} onChange={(e) => setBatchForm({ ...batchForm, plannedQty: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" />
            </div>
            <button type="submit" className="px-4 py-2 bg-primary-600 text-white rounded-xl font-semibold inline-flex items-center gap-1"><FiPlus /> Start Batch</button>
          </form>

          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50 text-xs text-gray-600 uppercase border-b">
                <tr><th className="py-3 px-4">Batch #</th><th className="py-3 px-4">Product</th><th className="py-3 px-4">Status</th><th className="py-3 px-4 text-right">Planned</th><th className="py-3 px-4 text-right">Good / Rej</th><th className="py-3 px-4 text-right">Actual / Unit</th><th className="py-3 px-4 text-right">Variance</th><th className="py-3 px-4 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold">{b.batchNumber}</td>
                    <td className="py-3 px-4 font-semibold">{b.product?.name}</td>
                    <td className="py-3 px-4"><span className="px-2 py-0.5 bg-slate-100 rounded-full text-xs font-semibold">{b.status}</span></td>
                    <td className="py-3 px-4 text-right">{Number(b.plannedQty)}</td>
                    <td className="py-3 px-4 text-right">{Number(b.actualGoodQty)} / {Number(b.rejectedQty)}</td>
                    <td className="py-3 px-4 text-right font-semibold">₹{Number(b.actualUnitCost).toFixed(2)}</td>
                    <td className={`py-3 px-4 text-right font-bold ${Number(b.costVariance) > 0 ? 'text-red-600' : 'text-emerald-600'}`}>₹{Number(b.costVariance).toFixed(2)}</td>
                    <td className="py-3 px-4 text-right">
                      {b.status !== 'completed' && b.status !== 'cancelled' && (
                        <button onClick={() => { setCompleteModalBatch(b); setCompleteForm({ actualGoodQty: String(Number(b.plannedQty)), rejectedQty: 0, actualLabourCost: 0, actualMachineryCost: 0, actualPackagingCost: 0, actualOverheadCost: 0 }); }} className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1"><FiCheckCircle /> Complete</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {completeModalBatch && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl relative">
            <button onClick={() => setCompleteModalBatch(null)} className="absolute top-4 right-4 text-gray-400"><FiX className="h-5 w-5" /></button>
            <h3 className="text-lg font-bold mb-4">Complete Batch {completeModalBatch.batchNumber}</h3>
            <form onSubmit={handleCompleteBatch} className="grid grid-cols-2 gap-3 text-sm">
              <div><label className="text-xs font-semibold">Good Output *</label><input type="number" step="0.01" min="0" required value={completeForm.actualGoodQty} onChange={(e) => setCompleteForm({ ...completeForm, actualGoodQty: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold">Rejected Qty</label><input type="number" step="0.01" min="0" value={completeForm.rejectedQty} onChange={(e) => setCompleteForm({ ...completeForm, rejectedQty: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold">Labour Cost</label><input type="number" step="0.01" min="0" value={completeForm.actualLabourCost} onChange={(e) => setCompleteForm({ ...completeForm, actualLabourCost: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold">Machinery Cost</label><input type="number" step="0.01" min="0" value={completeForm.actualMachineryCost} onChange={(e) => setCompleteForm({ ...completeForm, actualMachineryCost: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold">Packaging Cost</label><input type="number" step="0.01" min="0" value={completeForm.actualPackagingCost} onChange={(e) => setCompleteForm({ ...completeForm, actualPackagingCost: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div><label className="text-xs font-semibold">Overhead Cost</label><input type="number" step="0.01" min="0" value={completeForm.actualOverheadCost} onChange={(e) => setCompleteForm({ ...completeForm, actualOverheadCost: e.target.value })} className="w-full px-3 py-2 border rounded-xl mt-1" /></div>
              <div className="col-span-2 flex justify-end gap-2 mt-2">
                <button type="button" onClick={() => setCompleteModalBatch(null)} className="px-4 py-2 border rounded-xl">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded-xl font-semibold">Complete Batch</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
