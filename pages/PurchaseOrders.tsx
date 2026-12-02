import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, Plus, Edit, XCircle, ShoppingCart, Loader2, Lock, ReceiptText, CheckCircle2 } from 'lucide-react';
import { formatDate, formatCurrency, getActiveCompanyId, isRejectedRecord, sortTransactionsNewestFirst } from '../utils/helpers';
import { getRejectedOrdersCache, rejectPurchaseOrder, restoreRejectedPurchaseOrder, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import SectionIcon from '../components/SectionIcon';
import PurchaseOrderForm, { getCachedPurchaseOrderItems } from '../components/PurchaseOrderForm';
import BillForm from '../components/BillForm';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

const BILLED_POS_STORAGE_PREFIX = 'zenter_billed_purchase_orders_';

interface BilledOrderRecord {
  billId?: string | null;
  billNumber?: string | null;
  billedAt?: string;
}

function getBilledOrdersCache(cid: string): {
  byId: Record<string, BilledOrderRecord>;
  byOrderNumber: Record<string, BilledOrderRecord>;
} {
  if (!cid || typeof window === 'undefined') return { byId: {}, byOrderNumber: {} };
  try {
    const raw = localStorage.getItem(`${BILLED_POS_STORAGE_PREFIX}${cid}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      byId: parsed?.byId || {},
      byOrderNumber: parsed?.byOrderNumber || {}
    };
  } catch {
    return { byId: {}, byOrderNumber: {} };
  }
}

function saveBilledOrderCache(
  cid: string,
  orderId: string | null | undefined,
  orderNumber: string | null | undefined,
  billId?: string | null,
  billNumber?: string | null
) {
  if (!cid || typeof window === 'undefined') return;
  try {
    const cache = getBilledOrdersCache(cid);
    const entry: BilledOrderRecord = {
      billId: billId || null,
      billNumber: billNumber || null,
      billedAt: new Date().toISOString()
    };
    if (orderId) {
      cache.byId[String(orderId)] = entry;
    }
    const cleanRef = String(orderNumber || '').trim().toUpperCase();
    if (cleanRef) {
      cache.byOrderNumber[cleanRef] = entry;
    }
    localStorage.setItem(`${BILLED_POS_STORAGE_PREFIX}${cid}`, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

function parseBillItemsMetadata(rawItems: any): { purchase_order_id?: string | null; po_number?: string } {
  if (!rawItems) return {};
  if (typeof rawItems === 'string') {
    try {
      const parsed = JSON.parse(rawItems);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawItems === 'object' && !Array.isArray(rawItems) ? rawItems : {};
}

function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error.details || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('schema cache') ||
    msg.includes('could not find the') ||
    (msg.includes('column') && msg.includes('does not exist'))
  );
}

function extractMissingColumnName(error: any): string | null {
  const msg = String(error?.message || error?.details || '');
  const pgrstMatch = msg.match(/['"]([a-zA-Z0-9_]+)['"]\s+column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column\s+["']?([a-zA-Z0-9_]+)["']?\s+of\s+relation/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

export const PurchaseOrders = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [orders, setOrders] = useState<any[]>([]);
  const [billedMapById, setBilledMapById] = useState<Record<string, BilledOrderRecord>>({});
  const [billedMapByRef, setBilledMapByRef] = useState<Record<string, BilledOrderRecord>>({});
  const [rejectedCache, setRejectedCache] = useState<{ byId: Record<string, any>; byOrderNumber: Record<string, any> }>({ byId: {}, byOrderNumber: {} });
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [convertingOrder, setConvertingOrder] = useState<any | null>(null);
  const [billDraftData, setBillDraftData] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateRange, setDateRange] = useState<{ startDate: string | null; endDate: string | null }>({
    startDate: null,
    endDate: null
  });

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; order: any | null }>({
    isOpen: false,
    order: null
  });
  const [restoreDialog, setRestoreDialog] = useState<{ isOpen: boolean; order: any | null }>({
    isOpen: false,
    order: null
  });
  const [recycleDialog, setRecycleDialog] = useState<{ isOpen: boolean; order: any | null }>({
    isOpen: false,
    order: null
  });
  const [detailsModalOrder, setDetailsModalOrder] = useState<any | null>(null);
  const [historyModalOrder, setHistoryModalOrder] = useState<any | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateFilterRef = useRef<DateFilterHandle>(null);
  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen || Boolean(convertingOrder && billDraftData);

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<any>({
    setItems: setOrders,
    onSilentSync: () => loadDataRef.current({ silent: true }),
  });

  const hydrateOrders = (rawOrders: any[], cid: string) => {
    return (rawOrders || []).map((o: any) => {
      if (Array.isArray(o.items) && o.items.length > 0) return o;
      const cached = getCachedPurchaseOrderItems(cid, o.id, o.order_number);
      return cached ? { ...o, items: cached } : o;
    });
  };

  const loadData = async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true);
    }
    const cid = getActiveCompanyId();
    if (!cid) {
      if (!options?.silent) setLoading(false);
      return;
    }

    const cache = getBilledOrdersCache(cid);
    const rejCache = getRejectedOrdersCache(cid);
    const nextById: Record<string, BilledOrderRecord> = { ...cache.byId };
    const nextByRef: Record<string, BilledOrderRecord> = { ...cache.byOrderNumber };

    try {
      let query = supabase
        .from('purchase_orders')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      if (dateRange.startDate && dateRange.endDate) {
        query = query.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
      }

      const [ordersRes, billsRes] = await Promise.all([
        query.order('created_at', { ascending: false }).order('date', { ascending: false }),
        supabase
          .from('purchase_bills')
          .select('id, bill_number, status, items')
          .eq('company_id', cid)
          .eq('is_deleted', false)
      ]);

      (billsRes?.data || []).forEach((bill: any) => {
        if (isRejectedRecord(bill)) return;
        const meta = parseBillItemsMetadata(bill.items);
        if (meta.purchase_order_id) {
          nextById[String(meta.purchase_order_id)] = {
            billId: bill.id,
            billNumber: bill.bill_number || null
          };
        }
        const poRef = String(meta.po_number || '').trim().toUpperCase();
        if (poRef) {
          nextByRef[poRef] = {
            billId: bill.id,
            billNumber: bill.bill_number || null
          };
        }
      });

      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setRejectedCache(rejCache);
      setBilledMapById(nextById);
      setBilledMapByRef(nextByRef);

      if (ordersRes.error) {
        const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]')
          .filter((o: any) => !o.is_deleted);
        setOrders(sortTransactionsNewestFirst(hydrateOrders(local, cid)));
      } else {
        setOrders(sortTransactionsNewestFirst(hydrateOrders(ordersRes.data || [], cid)));
      }
    } catch (err: any) {
      console.warn('Error loading purchase orders:', err);
      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }
      setRejectedCache(rejCache);
      setBilledMapById(nextById);
      setBilledMapByRef(nextByRef);
      const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]')
        .filter((o: any) => !o.is_deleted);
      setOrders(sortTransactionsNewestFirst(hydrateOrders(local, cid)));
    } finally {
      if (!options?.silent) {
        setLoading(false);
      }
    }
  };
  loadDataRef.current = loadData;

  useEffect(() => {
    loadData();
    const handleRefresh = () => {
      if (modalBusyRef.current || rowAnim.queueSilentSyncIfAnimating()) return;
      loadData({ silent: true });
    };
    window.addEventListener('appSettingsChanged', handleRefresh);
    return () => window.removeEventListener('appSettingsChanged', handleRefresh);
  }, [dateRange]);

  const isOrderRejected = (o: any): boolean => {
    if (!o) return false;
    if (isRejectedRecord(o)) return true;
    if (o.id && rejectedCache.byId[String(o.id)]) return true;
    const cleanRef = String(o.order_number || '').trim().toUpperCase();
    if (cleanRef && rejectedCache.byOrderNumber[cleanRef]) return true;
    return false;
  };

  const getBilledInfo = (o: any): BilledOrderRecord | null => {
    if (!o || isOrderRejected(o)) return null;
    if (String(o.status || '').toLowerCase() === 'billed' || o.converted_bill_id || o.converted_bill_number) {
      return {
        billId: o.converted_bill_id || null,
        billNumber: o.converted_bill_number || null
      };
    }
    if (o.id && billedMapById[String(o.id)]) {
      return billedMapById[String(o.id)];
    }
    const cleanRef = String(o.order_number || '').trim().toUpperCase();
    if (cleanRef && billedMapByRef[cleanRef]) {
      return billedMapByRef[cleanRef];
    }
    return null;
  };

  const openCreateModal = () => {
    if (isReadOnly) return;
    verifyAction('Create Purchase Order', () => {
      setEditingOrder(null);
      setIsModalOpen(true);
    });
  };

  const buildBillInitialDataFromOrder = (o: any) => {
    const todayStr = new Date().toISOString().split('T')[0];
    const sourceItems =
      Array.isArray(o.items) && o.items.length > 0
        ? o.items
        : [
            {
              id: `${Date.now()}_0`,
              item_id: null,
              itemId: null,
              stock_item_id: null,
              itemName: o.items_description || '',
              alias: '',
              hsnCode: '',
              qty: 1,
              rate: Number(o.amount || 0),
              discount: 0,
              discount_type: 'Percentage',
              tax_rate: 0
            }
          ];

    const mappedLineItems = sourceItems.map((it: any, index: number) => ({
      id: it.id || `${Date.now()}_${index}`,
      item_id: it.item_id || it.itemId || it.stock_item_id || null,
      itemId: it.itemId || it.item_id || it.stock_item_id || null,
      stock_item_id: it.stock_item_id || it.item_id || it.itemId || null,
      itemName: it.itemName || it.item_name || it.particulars || it.name || '',
      particulars: it.itemName || it.item_name || it.particulars || it.name || '',
      alias: it.alias || '',
      hsnCode: it.hsnCode || it.hsn || '',
      hsn: it.hsnCode || it.hsn || '',
      qty: it.qty ?? it.quantity ?? '',
      rate: it.rate ?? '',
      discount: it.discount ?? 0,
      discount_type: it.discount_type || 'Percentage',
      tax_rate: it.tax_rate ?? it.tax ?? 0
    }));

    const notesText = (o.notes || '').trim();
    const itemsDescText = (o.items_description || '').trim();
    const combinedDescription =
      notesText && itemsDescText && notesText.toLowerCase() !== itemsDescText.toLowerCase()
        ? `${itemsDescText}\n${notesText}`
        : notesText || itemsDescText;

    return {
      party_id: o.party_id || null,
      vendor_id: o.party_id || null,
      vendor_name: (o.supplier_name || '').trim().toUpperCase(),
      bill_number: '',
      po_number: (o.order_number || '').trim().toUpperCase(),
      purchase_order_id: o.id,
      date: todayStr,
      description: combinedDescription,
      items: mappedLineItems
    };
  };

  const handleOpenRecordBill = (o: any) => {
    if (isReadOnly || isOrderRejected(o) || getBilledInfo(o)) return;
    verifyAction('Record Purchase Bill', () => {
      setConvertingOrder(o);
      setBillDraftData(buildBillInitialDataFromOrder(o));
    });
  };

  const markOrderAsBilled = async (order: any, savedBill: any) => {
    const cid = getActiveCompanyId();
    if (!cid || !order) return;

    const billId = savedBill?.id || null;
    const billNumber = savedBill?.bill_number || null;

    saveBilledOrderCache(cid, order.id, order.order_number, billId, billNumber);

    const optionalCols = ['converted_bill_id', 'converted_bill_number', 'status', 'updated_at'];
    const updatePayload: Record<string, any> = {
      status: 'Billed',
      converted_bill_id: billId,
      converted_bill_number: billNumber,
      updated_at: new Date().toISOString()
    };

    try {
      const stripped = new Set<string>();
      const currentPayload = { ...updatePayload };
      while (Object.keys(currentPayload).length > 0) {
        const res = await supabase
          .from('purchase_orders')
          .update(currentPayload)
          .eq('id', order.id)
          .select();

        if (!res.error) break;
        if (!isMissingColumnError(res.error)) {
          throw res.error;
        }

        const badCol = extractMissingColumnName(res.error);
        if (badCol && Object.prototype.hasOwnProperty.call(currentPayload, badCol)) {
          stripped.add(badCol);
          delete currentPayload[badCol];
          continue;
        }

        const nextOptional = optionalCols.find(
          (col) => Object.prototype.hasOwnProperty.call(currentPayload, col) && !stripped.has(col)
        );
        if (nextOptional) {
          stripped.add(nextOptional);
          delete currentPayload[nextOptional];
          continue;
        }
        break;
      }
    } catch (err) {
      console.warn('Could not persist billed status to remote purchase_orders:', err);
    }

    try {
      const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
      if (Array.isArray(local) && local.length > 0) {
        const updated = local.map((row: any) =>
          row.id === order.id
            ? {
                ...row,
                status: 'Billed',
                converted_bill_id: billId,
                converted_bill_number: billNumber
              }
            : row
        );
        localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
      }
    } catch {
      // ignore local storage error
    }
  };

  useEffect(() => {
    if (location.state && (location.state as any).createNew) {
      if (!isReadOnly) {
        setEditingOrder(null);
        setIsModalOpen(true);
      }
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, isReadOnly]);

  const confirmReject = async () => {
    if (isReadOnly || !deleteDialog.order) return;
    const item = deleteDialog.order;
    setDeleteDialog({ isOpen: false, order: null });
    if (isOrderRejected(item)) return;

    verifyAction('Reject Purchase Order', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await rejectPurchaseOrder(item, getActiveCompanyId());
          rowAnim.triggerReject(item.id, {
            status: 'Rejected',
            items_raw: {
              ...(item.items_raw || {}),
              status: 'Rejected',
            },
          });
        });
      } catch (err) {
        console.error('Error rejecting purchase order:', err);
      }
    });
  };

  const confirmRestoreRejection = async () => {
    if (isReadOnly || !restoreDialog.order) return;
    const item = restoreDialog.order;
    setRestoreDialog({ isOpen: false, order: null });

    verifyAction('Restore Rejected Purchase Order', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          const cid = getActiveCompanyId();
          await restoreRejectedPurchaseOrder(item, cid);
          setRejectedCache(getRejectedOrdersCache(cid));
          const billedInfo = item.converted_bill_id || item.converted_bill_number;
          const nextStatus = billedInfo ? 'Billed' : 'Open';
          const cleanedRaw = { ...(item.items_raw || {}) };
          delete cleanedRaw.rejection_meta;
          if (String(cleanedRaw.status || '').toLowerCase() === 'rejected') {
            cleanedRaw.status = nextStatus;
          }
          rowAnim.triggerEdit(item.id, item, {
            ...item,
            status: nextStatus,
            items_raw: cleanedRaw,
          });
        });
      } catch (err) {
        console.error('Error restoring rejected purchase order:', err);
      }
    });
  };

  const confirmMoveToRecycleBin = async () => {
    if (isReadOnly || !recycleDialog.order) return;
    const item = recycleDialog.order;
    setRecycleDialog({ isOpen: false, order: null });

    verifyAction('Move Purchase Order to Recycle Bin', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await moveRejectedToRecycleBin({
            table: 'purchase_orders',
            record: item,
            explicitCid: getActiveCompanyId()
          });
          rowAnim.triggerDelete(item.id, filtered);
        });
      } catch (err) {
        console.error('Error moving purchase order to recycle bin:', err);
      }
    });
  };

  const filtered = orders.filter((o) => {
    const search = searchQuery.toLowerCase();
    const itemMatch = Array.isArray(o.items)
      ? o.items.some(
          (it: any) =>
            it.itemName?.toLowerCase().includes(search) ||
            it.item_name?.toLowerCase().includes(search) ||
            it.alias?.toLowerCase().includes(search) ||
            it.hsnCode?.toLowerCase().includes(search)
        )
      : false;
    return (
      o.supplier_name?.toLowerCase().includes(search) ||
      o.order_number?.toLowerCase().includes(search) ||
      o.items_description?.toLowerCase().includes(search) ||
      o.notes?.toLowerCase().includes(search) ||
      itemMatch
    );
  });

  const activeOrders = filtered.filter((o) => !isOrderRejected(o));
  const totalValue = activeOrders.reduce((sum, o) => sum + Number(o.amount || 0), 0);

  return (
    <div className="space-y-6">
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingOrder(null);
        }}
        title={editingOrder ? 'Edit Purchase Order' : 'Create Purchase Order'}
        maxWidth="max-w-7xl"
      >
        <PurchaseOrderForm
          initialData={editingOrder}
          onSubmit={(savedOrder, saveAndNew) => {
            const targetEditing = editingOrder;
            if (saveAndNew) {
              setEditingOrder(null);
            } else {
              setIsModalOpen(false);
              setEditingOrder(null);
            }
            rowAnim.markMutationSuppress(1500);
            if (savedOrder) {
              if (targetEditing?.id) {
                const prevRow = orders.find((r) => String(r.id) === String(targetEditing.id)) || targetEditing;
                rowAnim.triggerEdit(savedOrder.id || targetEditing.id, prevRow, { ...prevRow, ...savedOrder });
              } else {
                rowAnim.triggerAdd(savedOrder);
              }
            }
          }}
          onCancel={() => {
            setIsModalOpen(false);
            setEditingOrder(null);
          }}
        />
      </Modal>

      <Modal
        isOpen={Boolean(convertingOrder && billDraftData)}
        onClose={() => {
          setConvertingOrder(null);
          setBillDraftData(null);
        }}
        title={`Record Purchase Bill — ${convertingOrder?.order_number || ''}`}
        maxWidth="max-w-7xl"
      >
        {convertingOrder && billDraftData && (
          <BillForm
            initialData={billDraftData}
            focusBillNumberField={true}
            onSubmit={async (savedBill) => {
              const targetOrder = convertingOrder;
              setConvertingOrder(null);
              setBillDraftData(null);
              rowAnim.markMutationSuppress(1500);
              await markOrderAsBilled(targetOrder, savedBill);
              const nextBilled = {
                billId: savedBill?.id || null,
                billNumber: savedBill?.bill_number || null,
              };
              setBilledMapById((prev) => ({ ...prev, [String(targetOrder.id)]: nextBilled }));
              const cleanRef = String(targetOrder.order_number || '').trim().toUpperCase();
              if (cleanRef) {
                setBilledMapByRef((prev) => ({ ...prev, [cleanRef]: nextBilled }));
              }
              rowAnim.triggerEdit(targetOrder.id, targetOrder, {
                ...targetOrder,
                status: 'Billed',
                converted_bill_id: nextBilled.billId,
                converted_bill_number: nextBilled.billNumber,
              });
            }}
            onCancel={() => {
              setConvertingOrder(null);
              setBillDraftData(null);
            }}
          />
        )}
      </Modal>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, order: null })}
        onConfirm={confirmReject}
        title="Reject Purchase Order"
        confirmLabel="Reject"
        message={`Reject purchase order ${deleteDialog.order?.order_number}? It will remain in the list with Rejected status, disable editing or billing, and reject any linked Purchase Bill and stock inward.`}
      />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, order: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Purchase Order"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore purchase order ${restoreDialog.order?.order_number}? This will reverse the rejection and restore any connected Purchase Bill, stock inward, and payment vouchers.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, order: null })}
        onConfirm={confirmMoveToRecycleBin}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected purchase order ${recycleDialog.order?.order_number} to the Recycle Bin? You can recover it later from Settings → Recycle Bin.`}
      />

      <RejectedEntryDetailsModal
        isOpen={!!detailsModalOrder}
        onClose={() => setDetailsModalOrder(null)}
        record={detailsModalOrder}
        recordType="purchase_order"
      />

      <RejectedEntryHistoryModal
        isOpen={!!historyModalOrder}
        onClose={() => setHistoryModalOrder(null)}
        record={historyModalOrder}
        recordType="purchase_order"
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
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1 tabular-nums">{activeOrders.length}</p>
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
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[750px]">
              <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6 w-32">Date</th>
                  <th className="py-3.5 px-6 w-44">Order #</th>
                  <th className="py-3.5 px-6">Supplier Name</th>
                  <th className="py-3.5 px-6">Description / Notes</th>
                  <th className="py-3.5 px-6 text-right w-40">Amount</th>
                  <th className="py-3.5 px-6 text-center">Status</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((o, i) => {
                  const c1 = rowAnim.getColRecord(o, 1);
                  const c2 = rowAnim.getColRecord(o, 2);
                  const c3 = rowAnim.getColRecord(o, 3);
                  const c4 = rowAnim.getColRecord(o, 4);
                  const c5 = rowAnim.getColRecord(o, 5);
                  const c6 = rowAnim.getColRecord(o, 6);
                  const isRejected = isOrderRejected(c6);
                  const billedInfo = getBilledInfo(c6);
                  const isBilled = Boolean(billedInfo);
                  return (
                    <tr
                      key={o.id}
                      ref={(el) => rowAnim.registerRowRef(o.id, el)}
                      className={`border-b border-slate-100 dark:border-slate-800/80 transition-colors ${
                        isRejected
                          ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      } ${rowAnim.getRowClassName(o.id, i, isRejected)}`}
                    >
                      <td className={`py-4 px-6 text-center font-mono text-xs border-r border-slate-100 dark:border-slate-800 ${isRejected ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-400'}`}>{rowAnim.getDisplaySr(i)}</td>
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(o.id, 1)}`}>{formatDate(c1.date)}</td>
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(o.id, 2)}`}>
                        <div className="flex flex-col gap-1">
                          <span>{c2.order_number}</span>
                          {!isRejected && isBilled && (
                            <span
                              className="inline-flex items-center gap-1 w-fit px-1.5 py-0.5 text-[10px] font-sans font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded"
                              title={billedInfo?.billNumber ? `Recorded as Purchase Bill ${billedInfo.billNumber}` : 'Purchase Bill recorded'}
                            >
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>{billedInfo?.billNumber ? `Billed • ${billedInfo.billNumber}` : 'Billed'}</span>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white uppercase text-sm ${rowAnim.getColCellClass(o.id, 3)}`}>{c3.supplier_name}</td>
                      <td className={`py-4 px-6 text-slate-600 dark:text-slate-400 truncate max-w-[260px] text-sm ${rowAnim.getColCellClass(o.id, 4)}`}>{c4.items_description || c4.notes || '-'}</td>
                      <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(o.id, 5)}`}>{formatCurrency(c5.amount)}</td>
                      <td className={`py-4 px-6 text-center whitespace-nowrap ${rowAnim.getColCellClass(o.id, 6)}`}>
                        {isRejected ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
                            Rejected
                          </span>
                        ) : isBilled ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-xs font-semibold border border-emerald-200/60 dark:border-emerald-900/40">
                            Billed
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 text-xs font-semibold border border-amber-200/60 dark:border-amber-900/40">
                            Pending
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                        <ActionMenu
                          items={
                            isOrderRejected(o)
                              ? buildRejectedActionMenuItems({
                                  isReadOnly,
                                  onViewDetails: () => setDetailsModalOrder(o),
                                  onViewHistory: () => setHistoryModalOrder(o),
                                  onRestoreRejection: () => setRestoreDialog({ isOpen: true, order: o }),
                                  onMoveToRecycleBin: () => setRecycleDialog({ isOpen: true, order: o })
                                })
                              : [
                                  {
                                    label: 'Record Purchase Bill',
                                    icon: ReceiptText,
                                    variant: 'success',
                                    disabled: isReadOnly || Boolean(getBilledInfo(o)),
                                    onClick: () => handleOpenRecordBill(o)
                                  },
                                  {
                                    label: 'Edit Order',
                                    icon: Edit,
                                    disabled: isReadOnly || Boolean(getBilledInfo(o)),
                                    onClick: () => {
                                      if (getBilledInfo(o)) return;
                                      setEditingOrder(o);
                                      setIsModalOpen(true);
                                    }
                                  },
                                  {
                                    label: 'Reject Order',
                                    icon: XCircle,
                                    variant: 'danger',
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      setDeleteDialog({ isOpen: true, order: o });
                                    }
                                  }
                                ]
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <TableAnimationOverlay
              wrapperRef={rowAnim.wrapperRef}
              tableRef={rowAnim.tableRef}
              rowRefs={rowAnim.rowRefs}
              animMap={rowAnim.animMap}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default PurchaseOrders;
