import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Plus, Edit, Trash2, ShoppingCart, Loader2, Lock } from 'lucide-react';
import { formatDate, formatCurrency, getActiveCompanyId } from '../utils/helpers';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';

const createEmptyOrderForm = () => ({
  order_number: `PO-${Math.floor(1000 + Math.random() * 9000)}`,
  date: new Date().toISOString().split('T')[0],
  supplier_name: '',
  items_description: '',
  amount: 0,
  notes: ''
});

export const PurchaseOrders = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [orders, setOrders] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateRange, setDateRange] = useState<{ startDate: string | null; endDate: string | null }>({
    startDate: null,
    endDate: null
  });

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; order: any | null }>({
    isOpen: false,
    order: null
  });

  const [formData, setFormData] = useState(createEmptyOrderForm);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateFilterRef = useRef<DateFilterHandle>(null);

  const loadData = async () => {
    setLoading(true);
    const cid = getActiveCompanyId();
    if (!cid) {
      setLoading(false);
      return;
    }

    try {
      let query = supabase
        .from('purchase_orders')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      if (dateRange.startDate && dateRange.endDate) {
        query = query.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
      }

      const { data, error } = await query.order('date', { ascending: false });
      if (error) {
        const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]')
          .filter((o: any) => !o.is_deleted);
        setOrders(local);
      } else {
        setOrders(data || []);
      }

      const { data: vendorData } = await supabase
        .from('vendors')
        .select('id, name')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('name');
      if (vendorData) setVendors(vendorData);
    } catch (err: any) {
      console.warn('Error loading purchase orders:', err);
      const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]')
        .filter((o: any) => !o.is_deleted);
      setOrders(local);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const handleRefresh = () => loadData();
    window.addEventListener('appSettingsChanged', handleRefresh);
    return () => window.removeEventListener('appSettingsChanged', handleRefresh);
  }, [dateRange]);

  const openCreateModal = () => {
    if (isReadOnly) return;
    verifyAction('Create Purchase Order', () => {
      setEditingOrder(null);
      setFormData(createEmptyOrderForm());
      setIsModalOpen(true);
    });
  };

  useEffect(() => {
    if (location.state && (location.state as any).createNew) {
      if (!isReadOnly) {
        setEditingOrder(null);
        setFormData(createEmptyOrderForm());
        setIsModalOpen(true);
      }
    }
  }, [location.state, isReadOnly]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (isReadOnly) return alert('Evaluation license expired. Read-only mode.');
    const cid = getActiveCompanyId();
    if (!cid) return alert('No active workspace selected.');
    if (!formData.supplier_name.trim()) return alert('Supplier name is mandatory.');

    setSaving(true);
    const payload = {
      ...formData,
      order_number: formData.order_number.trim().toUpperCase(),
      supplier_name: formData.supplier_name.trim().toUpperCase(),
      company_id: cid,
      amount: Number(formData.amount || 0),
      is_deleted: false,
      updated_at: new Date().toISOString()
    };

    try {
      if (editingOrder?.id) {
        const { error } = await supabase.from('purchase_orders').update(payload).eq('id', editingOrder.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('purchase_orders').insert([payload]);
        if (error) throw error;
      }
    } catch (err: any) {
      const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
      if (editingOrder?.id) {
        const updated = local.map((o: any) => (o.id === editingOrder.id ? { ...o, ...payload } : o));
        localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
      } else {
        local.push({ id: `po_${Date.now()}`, ...payload });
        localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(local));
      }
    } finally {
      setSaving(false);
      loadData();
      window.dispatchEvent(new Event('appSettingsChanged'));
      if (isSaveAndNew) {
        setEditingOrder(null);
        setFormData(createEmptyOrderForm());
      } else {
        setIsModalOpen(false);
      }
    }
  };

  const confirmDelete = async () => {
    if (isReadOnly || !deleteDialog.order) return;
    const item = deleteDialog.order;
    const cid = getActiveCompanyId();

    try {
      const { error } = await supabase.from('purchase_orders').update({ is_deleted: true }).eq('id', item.id);
      if (error) throw error;
    } catch (e) {
      const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
      const updated = local.map((o: any) => (o.id === item.id ? { ...o, is_deleted: true } : o));
      localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
    }
    loadData();
    setDeleteDialog({ isOpen: false, order: null });
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const filtered = orders.filter((o) => {
    const search = searchQuery.toLowerCase();
    return (
      o.supplier_name?.toLowerCase().includes(search) ||
      o.order_number?.toLowerCase().includes(search) ||
      o.items_description?.toLowerCase().includes(search)
    );
  });

  const totalValue = filtered.reduce((sum, o) => sum + Number(o.amount || 0), 0);

  return (
    <div className="space-y-6">
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingOrder ? 'Edit Purchase Order' : 'Create Purchase Order'}
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleSubmit} className="p-6 space-y-6 bg-white dark:bg-slate-900">
          {/* Header Row: Date, Order Number, Supplier Name */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Date
              </label>
              <input
                type="date"
                required
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Order Number
              </label>
              <input
                type="text"
                required
                value={formData.order_number}
                onChange={(e) => setFormData({ ...formData, order_number: e.target.value })}
                placeholder="e.g. PO-1001"
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Supplier Name
              </label>
              <input
                type="text"
                required
                list="po-suppliers-list"
                value={formData.supplier_name}
                onChange={(e) => setFormData({ ...formData, supplier_name: e.target.value })}
                placeholder="Select or enter supplier name"
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
              />
              <datalist id="po-suppliers-list">
                {vendors.map((v) => (
                  <option key={v.id} value={v.name} />
                ))}
              </datalist>
            </div>
          </div>

          {/* Order Valuation & Terms Section */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 uppercase tracking-wider mb-3">
              Order & Delivery Details
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Order Amount (₹)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={formData.amount}
                  onChange={(e) => setFormData({ ...formData, amount: parseFloat(e.target.value) || 0 })}
                  placeholder="0.00"
                  className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Notes / Delivery Terms
                </label>
                <input
                  type="text"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  placeholder="e.g. Delivery within 7 days, FOB Warehouse"
                  className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white outline-none focus:border-primary"
                />
              </div>
            </div>
          </div>

          {/* Bottom Section: Items & Description on Left, Total Order Value on Right */}
          <div className="flex flex-col lg:flex-row justify-between items-start pt-4 border-t border-slate-200 dark:border-slate-800 gap-8">
            <div className="w-full lg:w-1/2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Items & Description
              </label>
              <textarea
                rows={4}
                value={formData.items_description}
                onChange={(e) => setFormData({ ...formData, items_description: e.target.value })}
                placeholder="Enter ordered items, quantities, specifications, or remarks..."
                className="w-full p-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs resize-none h-32 focus:border-primary"
              />
            </div>

            <div className="flex flex-col items-end space-y-3 w-full lg:w-1/2">
              <div className="flex items-center justify-between w-full max-w-sm text-xs border-t border-slate-200 dark:border-slate-800 pt-3">
                <span className="text-slate-900 dark:text-slate-100 font-bold text-sm">Total Order Value</span>
                <span className="font-bold text-xl text-primary tabular-nums">
                  {formatCurrency(Number(formData.amount || 0))}
                </span>
              </div>
            </div>
          </div>

          {/* Action Buttons Horizontal Bar */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-6 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              disabled={saving}
              className="h-10 px-4 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              Discard
            </button>

            <button
              type="submit"
              onClick={() => setIsSaveAndNew(false)}
              disabled={saving}
              className="h-10 px-5 bg-primary text-white hover:bg-primary-dark text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving && !isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{editingOrder ? 'Update Order' : 'Save'}</span>
            </button>

            <button
              type="submit"
              onClick={() => setIsSaveAndNew(true)}
              disabled={saving}
              className="h-10 px-5 bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-900 dark:hover:bg-slate-600 text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving && isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Save & New</span>
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, order: null })}
        onConfirm={confirmDelete}
        title="Delete Purchase Order"
        message={`Are you sure you want to delete order ${deleteDialog.order?.order_number}?`}
      />

      <PageHeader
        icon={ShoppingCart}
        iconColor="text-indigo-600 dark:text-indigo-400"
        title="Purchase Orders"
        subtitle="Create and track supplier purchase orders and procurement schedules"
        actions={
          <button
            disabled={isReadOnly}
            onClick={openCreateModal}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Purchase Order'}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Purchase Order
          </button>
        }
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden p-4 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="relative w-full md:max-w-xs shrink-0">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input
              type="text"
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search order or supplier..."
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
          <DateFilter ref={dateFilterRef} onFilterChange={setDateRange} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Orders</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1 tabular-nums">{filtered.length}</p>
            </div>
            <SectionIcon icon={ShoppingCart} className="text-indigo-600 dark:text-indigo-400" size={20} />
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Order Value</p>
              <p className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">{formatCurrency(totalValue)}</p>
            </div>
            <SectionIcon icon={ShoppingCart} className="text-indigo-600 dark:text-indigo-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No Purchase Orders"
            message="Create purchase orders to track procurement requests and expected deliveries from your suppliers."
            actionLabel={isReadOnly ? undefined : 'Create Purchase Order'}
            onAction={isReadOnly ? undefined : openCreateModal}
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table className="w-full text-left border-collapse min-w-[750px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6 w-32">Date</th>
                  <th className="py-3.5 px-6 w-36">Order #</th>
                  <th className="py-3.5 px-6">Supplier Name</th>
                  <th className="py-3.5 px-6">Description / Notes</th>
                  <th className="py-3.5 px-6 text-right w-40">Amount</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((o, i) => (
                  <tr key={o.id} className="border-b border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="py-4 px-6 text-center font-mono text-xs text-slate-400 border-r border-slate-100 dark:border-slate-800">{i + 1}</td>
                    <td className="py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300">{formatDate(o.date)}</td>
                    <td className="py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300">{o.order_number}</td>
                    <td className="py-4 px-6 font-bold text-slate-900 dark:text-white uppercase text-sm">{o.supplier_name}</td>
                    <td className="py-4 px-6 text-slate-600 dark:text-slate-400 truncate max-w-[260px] text-sm">{o.items_description || o.notes || '-'}</td>
                    <td className="py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums">{formatCurrency(o.amount)}</td>
                    <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                      <ActionMenu
                        items={[
                          {
                            label: 'Edit Order',
                            icon: Edit,
                            disabled: isReadOnly,
                            onClick: () => {
                              setEditingOrder(o);
                              setFormData({
                                order_number: o.order_number,
                                date: o.date,
                                supplier_name: o.supplier_name,
                                items_description: o.items_description || '',
                                amount: o.amount,
                                notes: o.notes || ''
                              });
                              setIsModalOpen(true);
                            }
                          },
                          {
                            label: 'Delete Order',
                            icon: Trash2,
                            variant: 'danger',
                            disabled: isReadOnly,
                            onClick: () => setDeleteDialog({ isOpen: true, order: o })
                          }
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default PurchaseOrders;
