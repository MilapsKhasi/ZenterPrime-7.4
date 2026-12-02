import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Trash2, Loader2, UserRoundPen, Undo2, Redo2, FileText } from 'lucide-react';
import {
  getActiveCompanyId,
  formatDate,
  formatCurrency,
  toDisplayValue,
  fetchStockItemsWithBalance,
  ensureParty,
  isRejectedRecord
} from '../utils/helpers';
import { supabase, getAuthUser } from '../lib/supabase';
import Modal from './Modal';
import PartyForm from './PartyForm';
import StockForm from './StockForm';
import ItemSelectDropdown from './ItemSelectDropdown';
import { recordActivity } from '../utils/activityTracker';
import { getDraft, saveDraft, clearDraft } from '../utils/draftManager';
import { saveStockItemRecord } from '../utils/itemAlias';
import { useCompany } from '../context/CompanyContext';

interface PurchaseOrderFormProps {
  initialData?: any;
  onSubmit: (order: any, isSaveAndNew?: boolean) => void;
  onCancel: () => void;
}

const PO_ITEMS_STORAGE_PREFIX = 'zenter_purchase_order_items_';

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

export function cachePurchaseOrderItems(
  companyId: string,
  orderId: string | null | undefined,
  orderNumber: string | null | undefined,
  items: any[]
): void {
  if (!companyId || typeof window === 'undefined') return;
  try {
    const key = `${PO_ITEMS_STORAGE_PREFIX}${companyId}`;
    const raw = localStorage.getItem(key);
    const store = raw ? JSON.parse(raw) : { byId: {}, byOrderNumber: {} };
    const cleanItems = Array.isArray(items) ? items : [];
    if (orderId) {
      store.byId = store.byId || {};
      store.byId[String(orderId)] = cleanItems;
    }
    if (orderNumber) {
      store.byOrderNumber = store.byOrderNumber || {};
      store.byOrderNumber[String(orderNumber).trim().toUpperCase()] = cleanItems;
    }
    localStorage.setItem(key, JSON.stringify(store));
  } catch {
    // ignore quota errors
  }
}

export function getCachedPurchaseOrderItems(
  companyId: string,
  orderId?: string | null,
  orderNumber?: string | null
): any[] | null {
  if (!companyId || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PO_ITEMS_STORAGE_PREFIX}${companyId}`);
    if (!raw) return null;
    const store = JSON.parse(raw);
    if (orderId && store?.byId?.[String(orderId)]) {
      return store.byId[String(orderId)];
    }
    if (orderNumber && store?.byOrderNumber?.[String(orderNumber).trim().toUpperCase()]) {
      return store.byOrderNumber[String(orderNumber).trim().toUpperCase()];
    }
    return null;
  } catch {
    return null;
  }
}

export function calculateNextPurchaseOrderReference(existingOrders: any[]): string {
  const existingSet = new Set<string>();
  let maxSeq = 0;

  (existingOrders || []).forEach((order: any) => {
    const raw = String(order?.order_number || '').trim().toUpperCase();
    if (!raw) return;
    existingSet.add(raw);
    const match = raw.match(/^#PO-(\d+)$/i);
    if (match) {
      const seq = parseInt(match[1], 10);
      if (!isNaN(seq) && seq > maxSeq) {
        maxSeq = seq;
      }
    }
  });

  let nextSeq = maxSeq + 1;
  let candidate = `#PO-${String(nextSeq).padStart(3, '0')}`;
  while (existingSet.has(candidate)) {
    nextSeq += 1;
    candidate = `#PO-${String(nextSeq).padStart(3, '0')}`;
  }
  return candidate;
}

const createEmptyLineItem = () => ({
  id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
  item_id: null,
  itemId: null,
  stock_item_id: null,
  itemName: '',
  alias: '',
  hsnCode: '',
  rate: '',
  qty: '',
  subtotal: 0
});

const PurchaseOrderForm: React.FC<PurchaseOrderFormProps> = ({ initialData, onSubmit, onCancel }) => {
  const { activeCompany } = useCompany();
  const cid = activeCompany?.id || getActiveCompanyId();
  const today = new Date().toISOString().split('T')[0];

  const parseNumber = (val: unknown): number => {
    if (val === null || val === undefined || val === '') return 0;
    const clean = String(val).replace(/[^0-9.-]/g, '');
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  };

  const recalculate = (state: any) => {
    let subtotal = 0;
    const updatedItems = (state.items || []).map((it: any) => {
      const r = parseNumber(it.rate);
      const q = parseNumber(it.qty);
      const lineSubtotal = parseFloat((r * q).toFixed(2));
      subtotal += lineSubtotal;
      return {
        ...it,
        subtotal: lineSubtotal
      };
    });

    const cleanSubtotal = parseFloat(subtotal.toFixed(2));
    return {
      ...state,
      items: updatedItems.length > 0 ? updatedItems : [createEmptyLineItem()],
      subtotal: cleanSubtotal,
      total_order_value: cleanSubtotal
    };
  };

  const getInitialState = () => ({
    party_id: null,
    supplier_name: '',
    order_number: '#PO-001',
    date: today,
    displayDate: formatDate(today),
    items: [createEmptyLineItem()],
    remarks: '',
    subtotal: 0,
    total_order_value: 0
  });

  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState<any>(getInitialState());
  const [history, setHistory] = useState<any[]>([]);
  const [future, setFuture] = useState<any[]>([]);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isDraftRestored, setIsDraftRestored] = useState(false);

  const [parties, setParties] = useState<any[]>([]);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [partyModal, setPartyModal] = useState<{ isOpen: boolean; initialData: any; prefilledName: string }>({
    isOpen: false,
    initialData: null,
    prefilledName: ''
  });
  const [itemModal, setItemModal] = useState<{ isOpen: boolean; rowIdx: number | null; initialData?: any }>({
    isOpen: false,
    rowIdx: null
  });

  const formRef = useRef<HTMLFormElement>(null);
  const draftKey = `purchase_order_${cid}_${initialData?.id || 'new'}`;

  useEffect(() => {
    if (!cid) return;
    const isMeaningful =
      formData.supplier_name?.trim() ||
      formData.remarks?.trim() ||
      formData.items?.some((it: any) => it.itemName?.trim() || it.alias?.trim() || it.qty || it.rate);
    if (isMeaningful) {
      saveDraft(draftKey, formData);
    }
  }, [formData, draftKey, cid]);

  const updateFormData = useCallback(
    (next: any, skipHistory = false) => {
      if (!skipHistory) {
        setHistory((prev) => [...prev, formData].slice(-50));
        setFuture([]);
      }
      setFormData(next);
    },
    [formData]
  );

  const undo = useCallback(() => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setFuture((f) => [formData, ...f]);
    setHistory((h) => h.slice(0, -1));
    setFormData(prev);
  }, [history, formData]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setHistory((h) => [...h, formData]);
    setFuture((f) => f.slice(1));
    setFormData(next);
  }, [future, formData]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (partyModal.isOpen || itemModal.isOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (formRef.current) {
          if (typeof formRef.current.requestSubmit === 'function') {
            formRef.current.requestSubmit();
          } else {
            const btn = formRef.current.querySelector('button[type="submit"]') as HTMLButtonElement | null;
            if (btn) btn.click();
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, partyModal.isOpen, itemModal.isOpen]);

  const refreshMasterLists = useCallback(async () => {
    if (!cid) return;
    const [{ data: vendorData }, { data: customerData }, stockData] = await Promise.all([
      supabase.from('vendors').select('*').eq('company_id', cid).eq('is_deleted', false).order('name'),
      supabase.from('customers').select('*').eq('company_id', cid).eq('is_deleted', false).order('name'),
      fetchStockItemsWithBalance(cid)
    ]);

    const partyMap = new Map<string, any>();
    (customerData || []).forEach((c: any) => {
      const key = c.name ? c.name.trim().toUpperCase() : String(c.id);
      partyMap.set(key, { ...c, party_type: c.party_type || 'customer', is_customer: true });
    });
    (vendorData || []).forEach((v: any) => {
      const key = v.name ? v.name.trim().toUpperCase() : String(v.id);
      partyMap.set(key, v);
    });

    const allParties = Array.from(partyMap.values());
    const preferredParties = allParties.filter((p: any) => {
      const pType = (p.party_type || '').toLowerCase();
      return pType === 'vendor' || pType === 'both' || p.is_customer === false;
    });

    setParties(preferredParties.length > 0 ? preferredParties : allParties);
    setStockItems(stockData || []);
  }, [cid]);

  const hydrateFromInitialOrder = (order: any) => {
    const cachedItems = cid ? getCachedPurchaseOrderItems(cid, order?.id, order?.order_number) : null;
    const rawItems =
      Array.isArray(order?.items) && order.items.length > 0
        ? order.items
        : Array.isArray(cachedItems) && cachedItems.length > 0
          ? cachedItems
          : [];

    const mappedItems =
      rawItems.length > 0
        ? rawItems.map((it: any, i: number) => ({
            id: it.id || `${Date.now()}_${i}`,
            item_id: it.item_id || it.itemId || it.stock_item_id || null,
            itemId: it.item_id || it.itemId || it.stock_item_id || null,
            stock_item_id: it.item_id || it.itemId || it.stock_item_id || null,
            itemName: it.itemName || it.item_name || it.particulars || it.name || '',
            alias: it.alias || '',
            hsnCode: it.hsnCode || it.hsn || '',
            rate: it.rate !== undefined && it.rate !== null ? String(it.rate) : '',
            qty: it.qty !== undefined && it.qty !== null ? String(it.qty) : (it.quantity !== undefined && it.quantity !== null ? String(it.quantity) : ''),
            subtotal: Number(it.subtotal || it.amount || 0)
          }))
        : [
            order?.items_description || Number(order?.amount || 0) > 0
              ? {
                  ...createEmptyLineItem(),
                  itemName: order?.items_description || '',
                  rate: Number(order?.amount || 0) > 0 ? String(order.amount) : '',
                  qty: Number(order?.amount || 0) > 0 ? '1' : '',
                  subtotal: Number(order?.amount || 0)
                }
              : createEmptyLineItem()
          ];

    return recalculate({
      party_id: order?.party_id || null,
      supplier_name: order?.supplier_name || order?.party_name || '',
      order_number: order?.order_number || '#PO-001',
      date: order?.date || today,
      displayDate: formatDate(order?.date || today),
      items: mappedItems,
      remarks: order?.notes || order?.remarks || ''
    });
  };

  const loadDependencies = async () => {
    if (!cid) return;
    await refreshMasterLists();

    const savedDraft = getDraft(draftKey);
    if (savedDraft) {
      setFormData(recalculate(savedDraft));
      setIsDraftRestored(true);
      return;
    }

    if (initialData) {
      setFormData(hydrateFromInitialOrder(initialData));
      return;
    }

    const baseState = getInitialState();
    setFormData(baseState);

    try {
      const { data: existingOrders } = await supabase
        .from('purchase_orders')
        .select('order_number')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      let orderList = Array.isArray(existingOrders) ? existingOrders : [];
      if (orderList.length === 0) {
        try {
          const localOrders = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]').filter(
            (o: any) => !o.is_deleted
          );
          orderList = localOrders;
        } catch {
          // ignore
        }
      }

      const nextRef = calculateNextPurchaseOrderReference(orderList);
      setFormData((prev: any) => ({
        ...prev,
        order_number: nextRef
      }));
    } catch (err) {
      console.warn('Auto PO reference generation warning:', err);
    }
  };

  useEffect(() => {
    loadDependencies();
  }, [initialData, cid]);

  useEffect(() => {
    if (!cid) return;
    const handleRefresh = () => {
      refreshMasterLists().catch(() => {});
    };
    window.addEventListener('partiesUpdated', handleRefresh);
    window.addEventListener('stockUpdated', handleRefresh);
    window.addEventListener('workspaceSynced', handleRefresh);
    return () => {
      window.removeEventListener('partiesUpdated', handleRefresh);
      window.removeEventListener('stockUpdated', handleRefresh);
      window.removeEventListener('workspaceSynced', handleRefresh);
    };
  }, [cid, refreshMasterLists]);

  const selectStockItemForPORow = (idx: number, selected: any) => {
    const newItems = [...formData.items];
    let purchaseRate = '';
    if (selected && selected.rate !== undefined && selected.rate !== null && selected.rate !== '') {
      const numericRate = Number(selected.rate);
      if (!isNaN(numericRate) && numericRate > 0) {
        purchaseRate = String(selected.rate);
      }
    }

    const hadExistingItem = Boolean(newItems[idx]?.item_id || newItems[idx]?.itemName);
    newItems[idx] = {
      ...newItems[idx],
      item_id: selected.id,
      itemId: selected.id,
      stock_item_id: selected.id,
      itemName: selected.name || '',
      alias: selected.alias ? String(selected.alias) : (hadExistingItem ? '' : (newItems[idx]?.alias || '')),
      hsnCode: selected.hsn || '',
      rate: purchaseRate
    };
    updateFormData(recalculate({ ...formData, items: newItems }));
  };

  const handleSaveNewStockItem = async (itemData: any) => {
    try {
      const user = await getAuthUser();
      if (user) recordActivity(user.id, user.email || '');

      const res = await saveStockItemRecord({
        companyId: cid,
        itemData,
        editingId: itemModal.initialData?.id || null
      });
      if (res.error) throw res.error;
      const insertedItem = res.data;

      window.dispatchEvent(new Event('stockUpdated'));
      const stockData = await fetchStockItemsWithBalance(cid);
      setStockItems(stockData || []);

      if (itemModal.rowIdx !== null && itemModal.rowIdx >= 0 && insertedItem) {
        selectStockItemForPORow(itemModal.rowIdx, insertedItem);
      }

      setItemModal({ isOpen: false, rowIdx: null });
    } catch (err: any) {
      alert('Error saving stock item: ' + err.message);
    }
  };

  const updateItemRow = (idx: number, field: string, val: any) => {
    const newItems = [...formData.items];
    newItems[idx] = { ...newItems[idx], [field]: val };
    if (field === 'itemName') {
      const selected = stockItems.find((s) => s.name?.toLowerCase().trim() === String(val).toLowerCase().trim());
      if (selected) {
        selectStockItemForPORow(idx, selected);
        return;
      }
    }
    updateFormData(recalculate({ ...formData, items: newItems }));
  };

  const persistPurchaseOrderRecord = async (payload: Record<string, any>, editingId?: string | null) => {
    const optionalCols = ['items', 'party_id', 'updated_at'];
    const currentPayload = { ...payload };
    const stripped = new Set<string>();
    let res: any = null;

    for (let attempt = 0; attempt <= optionalCols.length; attempt++) {
      res = editingId
        ? await supabase.from('purchase_orders').update(currentPayload).eq('id', editingId).select()
        : await supabase.from('purchase_orders').insert([currentPayload]).select();

      if (!res?.error) {
        return res;
      }

      if (!isMissingColumnError(res.error)) {
        throw res.error;
      }

      const missingCol = extractMissingColumnName(res.error);
      if (missingCol && Object.prototype.hasOwnProperty.call(currentPayload, missingCol) && !stripped.has(missingCol)) {
        stripped.add(missingCol);
        delete currentPayload[missingCol];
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

      throw res.error;
    }

    if (res?.error) throw res.error;
    return res;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (isRejectedRecord(initialData)) {
      return alert('This Purchase Order is Rejected and cannot be edited.');
    }
    if (
      String(initialData?.status || '').toLowerCase() === 'billed' ||
      initialData?.converted_bill_id ||
      initialData?.converted_bill_number
    ) {
      return alert('This Purchase Order has already been recorded as a Purchase Bill and cannot be edited.');
    }
    if (!cid) return alert('No active workspace selected.');
    if (!formData.supplier_name?.trim() || !formData.order_number?.trim()) {
      return alert('Required: Order Reference and Party Name.');
    }

    const validItems = (formData.items || []).filter(
      (it: any) =>
        it.itemName?.trim() ||
        it.alias?.trim() ||
        parseNumber(it.qty) > 0 ||
        parseNumber(it.rate) > 0
    );

    if (validItems.length === 0) {
      return alert('Please add at least one item to the Purchase Order.');
    }

    setLoading(true);
    try {
      const user = await getAuthUser();
      if (user) recordActivity(user.id, user.email || '');

      const trimmedPartyName = formData.supplier_name.trim().toUpperCase();
      const matchedParty = parties.find(
        (p) =>
          p.name?.trim().toUpperCase() === trimmedPartyName ||
          (formData.party_id && String(p.id) === String(formData.party_id))
      );
      const resolvedPartyId = formData.party_id || matchedParty?.id || null;

      const normalizedLineItems = validItems.map((it: any) => {
        const cleanName = (it.itemName || '').trim().toUpperCase();
        const matchingStock = stockItems.find(
          (s) =>
            (it.item_id && String(s.id) === String(it.item_id)) ||
            (cleanName && s.name?.trim().toUpperCase() === cleanName)
        );
        const itemId = it.item_id || it.itemId || matchingStock?.id || null;
        const rateNum = parseNumber(it.rate);
        const qtyNum = parseNumber(it.qty);
        const lineSubtotal = parseFloat((rateNum * qtyNum).toFixed(2));
        return {
          id: it.id,
          item_id: itemId,
          itemId: itemId,
          stock_item_id: itemId,
          itemName: cleanName,
          item_name: cleanName,
          particulars: cleanName,
          alias: (it.alias || '').trim(),
          hsnCode: (it.hsnCode || '').trim().toUpperCase(),
          hsn: (it.hsnCode || '').trim().toUpperCase(),
          rate: rateNum,
          qty: qtyNum,
          quantity: qtyNum,
          subtotal: lineSubtotal,
          amount: lineSubtotal
        };
      });

      const itemsSummary = normalizedLineItems
        .map((it: any) => `${it.itemName || it.alias || 'Item'}${it.qty ? ` x ${it.qty}` : ''}`)
        .join(', ');

      const computedTotal = parseFloat(
        normalizedLineItems.reduce((sum: number, it: any) => sum + Number(it.subtotal || 0), 0).toFixed(2)
      );

      const trimmedOrderRef = formData.order_number.trim().toUpperCase();
      const payload = {
        company_id: cid,
        party_id: resolvedPartyId,
        order_number: trimmedOrderRef,
        date: formData.date || today,
        supplier_name: trimmedPartyName,
        items: normalizedLineItems,
        items_description: itemsSummary,
        amount: computedTotal,
        notes: (formData.remarks || '').trim(),
        is_deleted: false,
        updated_at: new Date().toISOString()
      };

      let savedRecord: any = null;
      try {
        const res = await persistPurchaseOrderRecord(payload, initialData?.id);
        savedRecord = Array.isArray(res?.data) ? res.data[0] : res?.data;
        try {
          await ensureParty(trimmedPartyName, 'vendor', cid, resolvedPartyId || undefined);
        } catch {
          // non-blocking
        }
      } catch (err) {
        const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
        if (initialData?.id) {
          const updated = local.map((o: any) => (o.id === initialData.id ? { ...o, ...payload } : o));
          localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
          savedRecord = { ...payload, id: initialData.id };
        } else {
          const newId = `po_${Date.now()}`;
          savedRecord = { id: newId, ...payload };
          local.push(savedRecord);
          localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(local));
        }
      }

      const finalOrder = {
        ...(savedRecord || payload),
        items: normalizedLineItems
      };

      cachePurchaseOrderItems(cid, finalOrder.id || initialData?.id, trimmedOrderRef, normalizedLineItems);
      clearDraft(draftKey);
      setIsDraftRestored(false);
      window.dispatchEvent(new Event('appSettingsChanged'));
      window.dispatchEvent(new Event('partiesUpdated'));

      onSubmit(finalOrder, isSaveAndNew);

      if (isSaveAndNew) {
        setHistory([]);
        setFuture([]);
        await loadDependencies();
      }
    } catch (err: any) {
      alert('Error saving purchase order: ' + (err?.message || 'Unknown error'));
    } finally {
      setLoading(false);
    }
  };

  const handleDiscardDraft = () => {
    clearDraft(draftKey);
    setIsDraftRestored(false);
    setHistory([]);
    setFuture([]);
    if (initialData) {
      setFormData(hydrateFromInitialOrder(initialData));
    } else {
      loadDependencies();
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 w-full flex flex-col">
      <Modal
        isOpen={partyModal.isOpen}
        onClose={() => setPartyModal({ ...partyModal, isOpen: false })}
        title="Party Master"
        maxWidth="max-w-5xl"
      >
        <PartyForm
          defaultType="vendor"
          initialData={partyModal.initialData}
          prefilledName={partyModal.prefilledName}
          onSubmit={() => {
            setPartyModal({ ...partyModal, isOpen: false });
            refreshMasterLists();
          }}
          onCancel={() => setPartyModal({ ...partyModal, isOpen: false })}
        />
      </Modal>

      <Modal
        isOpen={itemModal.isOpen}
        onClose={() => setItemModal({ isOpen: false, rowIdx: null })}
        title={itemModal.initialData ? 'Edit Stock Item' : 'Create New Item'}
        maxWidth="max-w-5xl"
      >
        <StockForm
          initialData={itemModal.initialData}
          onSubmit={handleSaveNewStockItem}
          onCancel={() => setItemModal({ isOpen: false, rowIdx: null })}
        />
      </Modal>

      <form ref={formRef} onSubmit={handleSubmit} className="p-6 space-y-6 bg-white dark:bg-slate-900">
        {isDraftRestored && (
          <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center justify-between text-xs text-amber-900 dark:text-amber-200">
            <span className="flex items-center gap-2 font-medium">
              <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Restored unsaved draft from your previous session.</span>
            </span>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="px-2.5 py-1 bg-amber-200/70 dark:bg-amber-900/60 hover:bg-amber-300 dark:hover:bg-amber-800 text-amber-950 dark:text-amber-100 font-semibold transition-colors cursor-pointer"
            >
              Discard Draft
            </button>
          </div>
        )}

        {/* Top Control Bar */}
        <div className="flex flex-wrap justify-between items-center pb-4 border-b border-slate-200 dark:border-slate-800 gap-4">
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={undo}
              disabled={history.length === 0}
              className="p-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
              title="Undo"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={redo}
              disabled={future.length === 0}
              className="p-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
              title="Redo"
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>

          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {activeCompany?.name || 'Purchase Order'}
          </div>
        </div>

        {/* Header Fields: Date, Order Reference, Party Name */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Date</label>
            <input
              type="date"
              required
              value={formData.date || today}
              onChange={(e) =>
                updateFormData({
                  ...formData,
                  date: e.target.value,
                  displayDate: formatDate(e.target.value)
                })
              }
              className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs font-medium focus:border-primary"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Order Reference</label>
            <input
              type="text"
              required
              value={toDisplayValue(formData.order_number)}
              onChange={(e) => updateFormData({ ...formData, order_number: e.target.value })}
              placeholder="#PO-001"
              className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs uppercase font-medium focus:border-primary"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Party Name</label>
            <div className="flex gap-2">
              <input
                required
                list="po-parties-list"
                value={toDisplayValue(formData.supplier_name)}
                onChange={(e) => updateFormData({ ...formData, supplier_name: e.target.value.toUpperCase() })}
                placeholder="Select or enter party"
                className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs uppercase font-medium focus:border-primary"
              />
              <button
                type="button"
                onClick={() =>
                  setPartyModal({
                    isOpen: true,
                    initialData: parties.find((p) => p.name === formData.supplier_name) || null,
                    prefilledName: formData.supplier_name
                  })
                }
                className="h-10 w-10 shrink-0 flex items-center justify-center border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                title="Add or Edit Party"
              >
                <UserRoundPen className="w-4 h-4" />
              </button>
            </div>
            <datalist id="po-parties-list">
              {parties.map((p) => (
                <option key={p.id} value={p.name} />
              ))}
            </datalist>
          </div>
        </div>

        {/* Item Details Section */}
        <div className="border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold">
              <tr>
                <th className="p-0 text-left border-r border-slate-200 dark:border-slate-700 min-w-[260px] sm:min-w-[380px]">
                  <div className="flex items-center">
                    <span className="p-3 flex-1 sm:min-w-[220px]">Particulars</span>
                    <span className="hidden sm:block p-3 w-[160px] shrink-0 border-l border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                      Alias
                    </span>
                  </div>
                </th>
                <th className="p-3 text-left w-28 border-r border-slate-200 dark:border-slate-700">HSN Code</th>
                <th className="p-3 text-right w-32 border-r border-slate-200 dark:border-slate-700">Rate</th>
                <th className="p-3 text-center w-28 border-r border-slate-200 dark:border-slate-700">Quantity</th>
                <th className="p-3 text-right w-36">Subtotal</th>
                <th className="w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {formData.items.map((it: any, idx: number) => (
                <tr key={it.id}>
                  <td className="p-0 border-r border-slate-100 dark:border-slate-800 min-w-[260px] sm:min-w-[380px]">
                    <ItemSelectDropdown
                      value={it.itemName}
                      itemId={it.item_id || it.itemId}
                      aliasValue={it.alias || ''}
                      onAliasChange={(val) => updateItemRow(idx, 'alias', val)}
                      stockItems={stockItems}
                      onSelect={(selectedItem) => selectStockItemForPORow(idx, selectedItem)}
                      onAddNewItem={() => setItemModal({ isOpen: true, rowIdx: idx, initialData: null })}
                      onEditItem={(itemToEdit) => setItemModal({ isOpen: true, rowIdx: idx, initialData: itemToEdit })}
                      placeholder="Select Item"
                    />
                  </td>
                  <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                    <input
                      value={toDisplayValue(it.hsnCode)}
                      onChange={(e) => updateItemRow(idx, 'hsnCode', e.target.value)}
                      placeholder="HSN"
                      className="w-full h-10 px-3 outline-none bg-transparent text-slate-500 dark:text-slate-400 uppercase"
                    />
                  </td>
                  <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                    <input
                      value={toDisplayValue(it.rate)}
                      onChange={(e) => updateItemRow(idx, 'rate', e.target.value)}
                      placeholder="0.00"
                      className="w-full h-10 px-3 text-right outline-none font-semibold dark:text-white bg-transparent tabular-nums"
                    />
                  </td>
                  <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                    <input
                      value={toDisplayValue(it.qty)}
                      onChange={(e) => updateItemRow(idx, 'qty', e.target.value)}
                      placeholder="0"
                      className="w-full h-10 px-3 text-center outline-none font-semibold dark:text-white bg-transparent tabular-nums"
                    />
                  </td>
                  <td className="p-3 text-right font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    ₹{(Number(it.subtotal) || 0).toFixed(2)}
                  </td>
                  <td className="p-2 text-center">
                    {formData.items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = formData.items.filter((_: any, i: number) => i !== idx);
                          updateFormData(recalculate({ ...formData, items: next }));
                        }}
                        className="text-slate-300 hover:text-rose-500 p-1 transition-colors cursor-pointer"
                        title="Remove row"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            onClick={() =>
              updateFormData(
                recalculate({
                  ...formData,
                  items: [...formData.items, createEmptyLineItem()]
                })
              )
            }
            className="w-full py-2.5 bg-slate-50 dark:bg-slate-800/50 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider hover:bg-slate-100 dark:hover:bg-slate-800 border-t border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
          >
            + Add New Row
          </button>
        </div>

        {/* Bottom Section: Remarks & Amount Details */}
        <div className="flex flex-col lg:flex-row justify-between items-start pt-4 border-t border-slate-200 dark:border-slate-800 gap-8">
          <div className="w-full lg:w-1/2 space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Remarks</label>
            <textarea
              rows={4}
              value={formData.remarks || ''}
              onChange={(e) => updateFormData({ ...formData, remarks: e.target.value })}
              placeholder="Enter delivery terms, payment instructions, or order remarks..."
              className="w-full p-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs resize-none h-28 focus:border-primary"
            />
          </div>

          <div className="w-full lg:w-1/2 flex flex-col items-end">
            <div className="w-full max-w-sm border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-4 space-y-3">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Amount Details
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                <span className="font-medium">Subtotal</span>
                <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(Number(formData.subtotal || 0))}
                </span>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-700">
                <span className="text-slate-900 dark:text-slate-100 font-bold text-sm">Total Order Value</span>
                <span className="font-bold text-xl text-primary tabular-nums">
                  {formatCurrency(Number(formData.total_order_value || 0))}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Action Buttons Horizontal Bar */}
        <div className="flex flex-wrap items-center justify-end gap-3 pt-6 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="h-10 px-4 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            Discard
          </button>

          <button
            type="submit"
            onClick={() => setIsSaveAndNew(false)}
            disabled={loading}
            className="h-10 px-5 bg-primary text-white hover:bg-primary-dark text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading && !isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{initialData ? 'Update Order' : 'Save'}</span>
          </button>

          <button
            type="submit"
            onClick={() => setIsSaveAndNew(true)}
            disabled={loading}
            className="h-10 px-5 bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-900 dark:hover:bg-slate-600 text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading && isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Save &amp; New</span>
          </button>
        </div>
      </form>
    </div>
  );
};

export default PurchaseOrderForm;
