import { getAuthUser, supabase } from '../lib/supabase';
import { runAccountingTransaction } from '../lib/offlineTransaction';
import {
  getActiveCompanyId,
  isRejectedRecord,
  normalizeBill,
  syncTransactionToCashbook,
  unsyncTransactionFromCashbook
} from './helpers';

export { isRejectedRecord };

const REJECTED_POS_STORAGE_PREFIX = 'zenter_rejected_purchase_orders_';
const BILLED_POS_STORAGE_PREFIX = 'zenter_billed_purchase_orders_';
const REJECTION_HISTORY_STORAGE_PREFIX = 'zenter_rejection_history_';

export interface RejectionActorInfo {
  rejectedBy: string;
  rejectedByEmail: string;
  rejectedById: string;
}

export interface RejectionHistoryMeta {
  rejectedBy: string;
  rejectedByEmail: string;
  rejectedById: string;
  rejectedAt: string;
  previousStatus: string;
  recordType: 'sales_invoice' | 'purchase_bill' | 'purchase_order' | 'delivery_challan' | 'payment_voucher';
  recordId: string;
  recordNumber?: string;
  partyName?: string;
  cascadedVia?: { type: string; id: string; number?: string } | null;
  cascadedVouchers?: Array<{
    id: string;
    voucherNumber?: string;
    previousStatus: string;
    wasUnsyncedCashbook?: boolean;
  }>;
  unlinkedVouchers?: Array<{
    id: string;
    voucherNumber?: string;
  }>;
  cascadedPurchaseOrders?: Array<{
    id: string;
    orderNumber?: string;
    previousStatus: string;
    convertedBillId?: string | null;
    convertedBillNumber?: string | null;
  }>;
  cascadedPurchaseBills?: Array<{
    id: string;
    billNumber?: string;
    previousStatus: string;
  }>;
  wasDirectCashbookUnsynced?: boolean;
}

interface RejectedOrderCache {
  byId: Record<string, { rejectedAt: string; orderNumber?: string }>;
  byOrderNumber: Record<string, { rejectedAt: string; orderId?: string }>;
}

function parseRawObject(raw: any): Record<string, any> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? raw : null;
}

async function resolveActorInfo(explicitActor?: Partial<RejectionActorInfo>): Promise<RejectionActorInfo> {
  if (explicitActor?.rejectedBy || explicitActor?.rejectedByEmail) {
    return {
      rejectedBy: explicitActor.rejectedBy || explicitActor.rejectedByEmail || 'Workspace User',
      rejectedByEmail: explicitActor.rejectedByEmail || '',
      rejectedById: explicitActor.rejectedById || ''
    };
  }

  let user: any = null;
  try {
    user = await getAuthUser();
  } catch {
    user = null;
  }

  let fallbackName = '';
  let fallbackEmail = '';
  if (typeof window !== 'undefined') {
    try {
      fallbackName = localStorage.getItem('userName') || '';
      fallbackEmail = localStorage.getItem('userEmail') || '';
    } catch {
      // ignore
    }
  }

  const email = String(user?.email || fallbackEmail || '').trim();
  const metaName =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.user_metadata?.display_name ||
    fallbackName ||
    '';
  const name = String(metaName || (email ? email.split('@')[0] : '') || 'Workspace User').trim();

  return {
    rejectedBy: name,
    rejectedByEmail: email,
    rejectedById: String(user?.id || '')
  };
}

function getRejectionHistoryStore(cid: string): Record<string, RejectionHistoryMeta> {
  if (!cid || typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(`${REJECTION_HISTORY_STORAGE_PREFIX}${cid}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveRejectionHistoryEntry(
  cid: string,
  table: string,
  id: string,
  meta: RejectionHistoryMeta
) {
  if (!cid || !id || typeof window === 'undefined') return;
  try {
    const store = getRejectionHistoryStore(cid);
    store[`${table}:${String(id)}`] = meta;
    store[String(id)] = meta;
    localStorage.setItem(`${REJECTION_HISTORY_STORAGE_PREFIX}${cid}`, JSON.stringify(store));
  } catch {
    // ignore storage errors
  }
}

function removeRejectionHistoryEntry(cid: string, table: string, id: string) {
  if (!cid || !id || typeof window === 'undefined') return;
  try {
    const store = getRejectionHistoryStore(cid);
    delete store[`${table}:${String(id)}`];
    delete store[String(id)];
    localStorage.setItem(`${REJECTION_HISTORY_STORAGE_PREFIX}${cid}`, JSON.stringify(store));
  } catch {
    // ignore storage errors
  }
}

export function getRejectionHistory(
  record: any,
  explicitCid?: string,
  tableHint?: string
): {
  rejectedBy: string;
  rejectedByEmail: string;
  rejectedAt: string | null;
  previousStatus: string;
  cascadedVia: { type: string; id: string; number?: string } | null;
  reversalSummary: string[];
  hasMetadata: boolean;
  meta: RejectionHistoryMeta | null;
} {
  const cid = explicitCid || record?.company_id || getActiveCompanyId();
  const rawCandidate = record?.items_raw !== undefined ? record.items_raw : record?.items;
  const rawObj = parseRawObject(rawCandidate);
  const itemsObj = parseRawObject(record?.items);

  let meta: RejectionHistoryMeta | null = null;
  if (rawObj && !Array.isArray(rawObj) && rawObj.rejection_meta) {
    meta = rawObj.rejection_meta as RejectionHistoryMeta;
  } else if (itemsObj && !Array.isArray(itemsObj) && itemsObj.rejection_meta) {
    meta = itemsObj.rejection_meta as RejectionHistoryMeta;
  }

  if (!meta && cid && record?.id) {
    const store = getRejectionHistoryStore(cid);
    meta =
      (tableHint ? store[`${tableHint}:${String(record.id)}`] : undefined) ||
      store[String(record.id)] ||
      null;
  }

  let fallbackRejectedAt: string | null = meta?.rejectedAt || record?.rejected_at || null;
  if (!fallbackRejectedAt && cid && (tableHint === 'purchase_orders' || record?.order_number)) {
    const cache = getRejectedOrdersCache(cid);
    const byId = record?.id ? cache.byId[String(record.id)] : undefined;
    const cleanRef = String(record?.order_number || '').trim().toUpperCase();
    const byNo = cleanRef ? cache.byOrderNumber[cleanRef] : undefined;
    fallbackRejectedAt = byId?.rejectedAt || byNo?.rejectedAt || null;
  }

  const reversalSummary: string[] = [];
  if (meta) {
    if (meta.recordType === 'sales_invoice') {
      reversalSummary.push('Stock outward quantities reversed back into inventory');
    } else if (meta.recordType === 'purchase_bill') {
      reversalSummary.push('Stock inward quantities reversed out of inventory');
    } else if (meta.recordType === 'purchase_order') {
      reversalSummary.push('Purchase Order locked against editing or bill conversion');
    } else if (meta.recordType === 'delivery_challan') {
      reversalSummary.push('Delivery Challan locked against editing or printing');
    } else if (meta.recordType === 'payment_voucher') {
      reversalSummary.push('Voucher amount excluded from outstanding balances and cashbook');
    }

    if (meta.wasDirectCashbookUnsynced) {
      reversalSummary.push('Direct settlement removed from Cashbook');
    }
    if (Array.isArray(meta.cascadedVouchers) && meta.cascadedVouchers.length > 0) {
      const labels = meta.cascadedVouchers
        .map((v) => v.voucherNumber || v.id)
        .filter(Boolean)
        .join(', ');
      reversalSummary.push(
        `Linked receipt/payment voucher${meta.cascadedVouchers.length > 1 ? 's' : ''} marked Rejected (${labels})`
      );
    }
    if (Array.isArray(meta.unlinkedVouchers) && meta.unlinkedVouchers.length > 0) {
      const labels = meta.unlinkedVouchers
        .map((v) => v.voucherNumber || v.id)
        .filter(Boolean)
        .join(', ');
      reversalSummary.push(`Unlinked from multi-bill voucher${meta.unlinkedVouchers.length > 1 ? 's' : ''} (${labels})`);
    }
    if (Array.isArray(meta.cascadedPurchaseOrders) && meta.cascadedPurchaseOrders.length > 0) {
      const labels = meta.cascadedPurchaseOrders
        .map((p) => p.orderNumber || p.id)
        .filter(Boolean)
        .join(', ');
      reversalSummary.push(`Linked Purchase Order${meta.cascadedPurchaseOrders.length > 1 ? 's' : ''} marked Rejected (${labels})`);
    }
    if (Array.isArray(meta.cascadedPurchaseBills) && meta.cascadedPurchaseBills.length > 0) {
      const labels = meta.cascadedPurchaseBills
        .map((b) => b.billNumber || b.id)
        .filter(Boolean)
        .join(', ');
      reversalSummary.push(`Connected Purchase Bill${meta.cascadedPurchaseBills.length > 1 ? 's' : ''} marked Rejected (${labels})`);
    }
  }

  return {
    rejectedBy: meta?.rejectedBy || 'Workspace User',
    rejectedByEmail: meta?.rejectedByEmail || '',
    rejectedAt: fallbackRejectedAt,
    previousStatus: meta?.previousStatus || 'Pending',
    cascadedVia: meta?.cascadedVia || null,
    reversalSummary,
    hasMetadata: Boolean(meta || fallbackRejectedAt),
    meta
  };
}

export function getRejectedOrdersCache(cid: string): RejectedOrderCache {
  if (!cid || typeof window === 'undefined') return { byId: {}, byOrderNumber: {} };
  try {
    const raw = localStorage.getItem(`${REJECTED_POS_STORAGE_PREFIX}${cid}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      byId: parsed?.byId || {},
      byOrderNumber: parsed?.byOrderNumber || {}
    };
  } catch {
    return { byId: {}, byOrderNumber: {} };
  }
}

export function saveRejectedOrderCache(
  cid: string,
  orderId?: string | null,
  orderNumber?: string | null
) {
  if (!cid || typeof window === 'undefined') return;
  try {
    const cache = getRejectedOrdersCache(cid);
    const nowIso = new Date().toISOString();
    if (orderId) {
      cache.byId[String(orderId)] = {
        rejectedAt: nowIso,
        orderNumber: orderNumber || undefined
      };
    }
    const cleanRef = String(orderNumber || '').trim().toUpperCase();
    if (cleanRef) {
      cache.byOrderNumber[cleanRef] = {
        rejectedAt: nowIso,
        orderId: orderId ? String(orderId) : undefined
      };
    }
    localStorage.setItem(`${REJECTED_POS_STORAGE_PREFIX}${cid}`, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

export function removeRejectedOrderCache(
  cid: string,
  orderId?: string | null,
  orderNumber?: string | null
) {
  if (!cid || typeof window === 'undefined') return;
  try {
    const cache = getRejectedOrdersCache(cid);
    if (orderId) {
      const cachedNo = cache.byId[String(orderId)]?.orderNumber;
      delete cache.byId[String(orderId)];
      if (cachedNo) {
        delete cache.byOrderNumber[String(cachedNo).trim().toUpperCase()];
      }
    }
    const cleanRef = String(orderNumber || '').trim().toUpperCase();
    if (cleanRef) {
      const cachedId = cache.byOrderNumber[cleanRef]?.orderId;
      delete cache.byOrderNumber[cleanRef];
      if (cachedId) {
        delete cache.byId[String(cachedId)];
      }
    }
    localStorage.setItem(`${REJECTED_POS_STORAGE_PREFIX}${cid}`, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

function getBilledOrdersCache(cid: string): {
  byId: Record<string, { billId?: string | null; billNumber?: string | null; billedAt?: string }>;
  byOrderNumber: Record<string, { billId?: string | null; billNumber?: string | null; billedAt?: string }>;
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

function saveBilledOrderCacheEntry(
  cid: string,
  orderId?: string | null,
  orderNumber?: string | null,
  billId?: string | null,
  billNumber?: string | null
) {
  if (!cid || typeof window === 'undefined') return;
  try {
    const cache = getBilledOrdersCache(cid);
    const entry = {
      billId: billId || null,
      billNumber: billNumber || null,
      billedAt: new Date().toISOString()
    };
    if (orderId) cache.byId[String(orderId)] = entry;
    const cleanRef = String(orderNumber || '').trim().toUpperCase();
    if (cleanRef) cache.byOrderNumber[cleanRef] = entry;
    localStorage.setItem(`${BILLED_POS_STORAGE_PREFIX}${cid}`, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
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

function buildRejectedItemsPayload(record: any, rejectionMeta?: RejectionHistoryMeta): Record<string, any> {
  const rawCandidate = record?.items_raw !== undefined ? record.items_raw : record?.items;
  const parsed = parseRawObject(rawCandidate);
  if (Array.isArray(parsed)) {
    return {
      line_items: parsed,
      status: 'Rejected',
      ...(rejectionMeta ? { rejection_meta: rejectionMeta } : {})
    };
  }
  if (parsed && typeof parsed === 'object') {
    return {
      ...parsed,
      status: 'Rejected',
      ...(rejectionMeta ? { rejection_meta: rejectionMeta } : {})
    };
  }
  if (Array.isArray(record?.items)) {
    return {
      line_items: record.items,
      status: 'Rejected',
      ...(rejectionMeta ? { rejection_meta: rejectionMeta } : {})
    };
  }
  return {
    line_items: [],
    status: 'Rejected',
    ...(rejectionMeta ? { rejection_meta: rejectionMeta } : {})
  };
}

function buildRestoredItemsPayload(record: any, restoredStatus: string): Record<string, any> {
  const rawCandidate = record?.items_raw !== undefined ? record.items_raw : record?.items;
  const parsed = parseRawObject(rawCandidate);
  if (Array.isArray(parsed)) {
    return { line_items: parsed };
  }
  if (parsed && typeof parsed === 'object') {
    const next = { ...parsed };
    if (String(next.status || '').trim().toLowerCase() === 'rejected') {
      if (restoredStatus && restoredStatus !== 'Rejected') {
        next.status = restoredStatus;
      } else {
        delete next.status;
      }
    }
    delete next.rejection_meta;
    return next;
  }
  if (Array.isArray(record?.items)) {
    return { line_items: record.items };
  }
  return { line_items: [] };
}

function hasDirectSettlement(record: any): boolean {
  const rawCandidate = record?.items_raw !== undefined ? record.items_raw : record?.items;
  const parsed = parseRawObject(rawCandidate);
  const directDetails =
    (parsed && !Array.isArray(parsed) ? parsed.payment_details : null) ?? record?.payment_details;
  const directArray = Array.isArray(directDetails)
    ? directDetails
    : directDetails
    ? [directDetails]
    : [];
  const totalDirect = directArray.reduce((sum: number, p: any) => sum + (Number(p?.payment_amount) || 0), 0);
  return totalDirect > 0;
}

async function rejectLinkedPaymentVouchers(params: {
  table: 'sales_invoices' | 'purchase_bills';
  targetRecordId: string;
  targetNumber?: string;
  targetTypeLabel: string;
  cid: string;
  actor: RejectionActorInfo;
  nowIso: string;
}) {
  const { table, targetRecordId, targetNumber, targetTypeLabel, cid, actor, nowIso } = params;
  const cascadedVouchers: NonNullable<RejectionHistoryMeta['cascadedVouchers']> = [];
  const unlinkedVouchers: NonNullable<RejectionHistoryMeta['unlinkedVouchers']> = [];

  if (!targetRecordId || !cid) return { cascadedVouchers, unlinkedVouchers };

  const { data: rows, error } = await supabase
    .from(table)
    .select('*')
    .eq('company_id', cid)
    .eq('is_deleted', false);

  if (error || !Array.isArray(rows)) return { cascadedVouchers, unlinkedVouchers };

  const targetIdStr = String(targetRecordId);
  const vouchers = rows.filter((row: any) => {
    const itemsObj = parseRawObject(row.items);
    if (!itemsObj || itemsObj.is_payment_voucher !== true) return false;
    const linked = Array.isArray(itemsObj.linked_bills) ? itemsObj.linked_bills.map(String) : [];
    return linked.includes(targetIdStr);
  });

  for (const v of vouchers) {
    if (isRejectedRecord(v)) continue;
    const itemsObj = parseRawObject(v.items) || {};
    const linked = Array.isArray(itemsObj.linked_bills) ? itemsObj.linked_bills.map(String) : [];
    const remainingBills = linked.filter((id: string) => id !== targetIdStr);
    const vNo = v.invoice_number || v.bill_number || itemsObj.voucher_no || String(v.id);
    const prevStatus = v.status && String(v.status).toLowerCase() !== 'rejected' ? v.status : 'Paid';

    if (remainingBills.length === 0) {
      await unsyncTransactionFromCashbook(v).catch(() => {});
      const voucherMeta: RejectionHistoryMeta = {
        ...actor,
        rejectedAt: nowIso,
        previousStatus: prevStatus,
        recordType: 'payment_voucher',
        recordId: String(v.id),
        recordNumber: vNo,
        partyName: v.customer_name || v.vendor_name || '',
        cascadedVia: {
          type: targetTypeLabel,
          id: targetIdStr,
          number: targetNumber
        },
        wasDirectCashbookUnsynced: true
      };
      const updatedItems = { ...itemsObj, status: 'Rejected', rejection_meta: voucherMeta };
      const { error: updErr } = await supabase
        .from(table)
        .update({ status: 'Rejected', items: updatedItems })
        .eq('id', v.id);
      if (updErr) throw updErr;

      saveRejectionHistoryEntry(cid, table, String(v.id), voucherMeta);
      cascadedVouchers.push({
        id: String(v.id),
        voucherNumber: vNo,
        previousStatus: prevStatus,
        wasUnsyncedCashbook: true
      });
    } else {
      const updatedItems = { ...itemsObj, linked_bills: remainingBills };
      const { error: updErr } = await supabase
        .from(table)
        .update({ items: updatedItems })
        .eq('id', v.id);
      if (updErr) throw updErr;

      unlinkedVouchers.push({
        id: String(v.id),
        voucherNumber: vNo
      });
    }
  }

  return { cascadedVouchers, unlinkedVouchers };
}

async function restoreLinkedPaymentVouchers(params: {
  table: 'sales_invoices' | 'purchase_bills';
  targetRecordId: string;
  cid: string;
  meta: RejectionHistoryMeta | null;
}) {
  const { table, targetRecordId, cid, meta } = params;
  if (!targetRecordId || !cid) return;
  const targetIdStr = String(targetRecordId);

  const { data: rows, error } = await supabase
    .from(table)
    .select('*')
    .eq('company_id', cid)
    .eq('is_deleted', false);

  if (error || !Array.isArray(rows)) return;

  const cascadedIds = new Set((meta?.cascadedVouchers || []).map((v) => String(v.id)));
  const cascadedStatusMap = new Map<string, string>(
    (meta?.cascadedVouchers || []).map((v) => [String(v.id), v.previousStatus || 'Paid'])
  );
  const unlinkedIds = new Set((meta?.unlinkedVouchers || []).map((v) => String(v.id)));

  for (const row of rows) {
    const rowId = String(row.id);
    const itemsObj = parseRawObject(row.items);
    if (!itemsObj || itemsObj.is_payment_voucher !== true) continue;

    const vMeta = itemsObj.rejection_meta as RejectionHistoryMeta | undefined;
    const isCascadedVoucher =
      isRejectedRecord(row) &&
      (cascadedIds.has(rowId) ||
        (vMeta?.cascadedVia?.id && String(vMeta.cascadedVia.id) === targetIdStr));

    if (isCascadedVoucher) {
      const restoredStatus =
        cascadedStatusMap.get(rowId) ||
        (vMeta?.previousStatus && vMeta.previousStatus !== 'Rejected' ? vMeta.previousStatus : 'Paid');
      const cleanedItems: Record<string, any> = { ...itemsObj };
      if (String(cleanedItems.status || '').toLowerCase() === 'rejected') {
        cleanedItems.status = restoredStatus;
      }
      delete cleanedItems.rejection_meta;

      const linkedBills = Array.isArray(cleanedItems.linked_bills)
        ? cleanedItems.linked_bills.map(String)
        : [];
      if (!linkedBills.includes(targetIdStr)) {
        cleanedItems.linked_bills = [...linkedBills, targetIdStr];
      }

      const { error: updErr } = await supabase
        .from(table)
        .update({ status: restoredStatus, items: cleanedItems })
        .eq('id', row.id);
      if (updErr) throw updErr;

      removeRejectionHistoryEntry(cid, table, rowId);
      await syncTransactionToCashbook({
        ...row,
        status: restoredStatus,
        items: cleanedItems,
        type: table === 'sales_invoices' ? 'Sale' : 'Purchase'
      }).catch(() => {});
      continue;
    }

    if (unlinkedIds.has(rowId) && !isRejectedRecord(row)) {
      const linked = Array.isArray(itemsObj.linked_bills) ? itemsObj.linked_bills.map(String) : [];
      if (!linked.includes(targetIdStr)) {
        const updatedItems = { ...itemsObj, linked_bills: [...linked, targetIdStr] };
        await supabase.from(table).update({ items: updatedItems }).eq('id', row.id);
      }
    }
  }
}

async function persistPurchaseOrderFields(orderId: string, payload: Record<string, any>) {
  const optionalCols = ['status', 'converted_bill_id', 'converted_bill_number', 'updated_at', 'is_deleted'];
  const currentPayload: Record<string, any> = { ...payload };
  const stripped = new Set<string>();

  try {
    while (Object.keys(currentPayload).length > 0) {
      const res = await supabase
        .from('purchase_orders')
        .update(currentPayload)
        .eq('id', orderId)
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
    console.warn('Could not update purchase_orders remotely:', err);
  }
}

async function markPurchaseOrderRejectedRecord(
  order: any,
  cid: string,
  meta?: RejectionHistoryMeta
) {
  if (!order) return;
  saveRejectedOrderCache(cid, order.id, order.order_number);
  if (meta) {
    saveRejectionHistoryEntry(cid, 'purchase_orders', String(order.id), meta);
  }

  await persistPurchaseOrderFields(String(order.id), {
    status: 'Rejected',
    updated_at: new Date().toISOString()
  });

  try {
    const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
    if (Array.isArray(local) && local.length > 0) {
      const updated = local.map((row: any) =>
        String(row.id) === String(order.id)
          ? {
              ...row,
              status: 'Rejected',
              ...(meta ? { rejection_meta: meta } : {}),
              updated_at: new Date().toISOString()
            }
          : row
      );
      localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
    }
  } catch {
    // ignore storage errors
  }
}

function dispatchRejectionEvents() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('appSettingsChanged'));
  window.dispatchEvent(new Event('stockUpdated'));
  window.dispatchEvent(new Event('partiesUpdated'));
}

export async function rejectSalesInvoice(invoice: any, explicitCid?: string) {
  const cid = explicitCid || invoice?.company_id || getActiveCompanyId();
  if (!cid || !invoice?.id) return;

  const actor = await resolveActorInfo();
  const nowIso = new Date().toISOString();
  const previousStatus =
    invoice.status && String(invoice.status).toLowerCase() !== 'rejected' ? invoice.status : 'Pending';
  const wasDirectUnsynced = hasDirectSettlement(invoice) && previousStatus === 'Paid';

  await runAccountingTransaction(
    { operationType: 'sales_invoice_reject', workspaceId: cid },
    async () => {
      await unsyncTransactionFromCashbook(invoice).catch(() => {});
      const { cascadedVouchers, unlinkedVouchers } = await rejectLinkedPaymentVouchers({
        table: 'sales_invoices',
        targetRecordId: String(invoice.id),
        targetNumber: invoice.invoice_number || invoice.bill_number || '',
        targetTypeLabel: 'Sales Invoice',
        cid,
        actor,
        nowIso
      });

      const meta: RejectionHistoryMeta = {
        ...actor,
        rejectedAt: nowIso,
        previousStatus,
        recordType: 'sales_invoice',
        recordId: String(invoice.id),
        recordNumber: invoice.invoice_number || invoice.bill_number || '',
        partyName: invoice.customer_name || invoice.vendor_name || '',
        cascadedVouchers,
        unlinkedVouchers,
        wasDirectCashbookUnsynced: wasDirectUnsynced
      };

      const updatedItems = buildRejectedItemsPayload(invoice, meta);
      const { error } = await supabase
        .from('sales_invoices')
        .update({ status: 'Rejected', items: updatedItems })
        .eq('id', invoice.id);
      if (error) throw error;

      saveRejectionHistoryEntry(cid, 'sales_invoices', String(invoice.id), meta);
    }
  );

  dispatchRejectionEvents();
}

export async function rejectPurchaseBill(
  bill: any,
  explicitCid?: string,
  options?: {
    skipPoId?: string;
    cascadedVia?: { type: string; id: string; number?: string } | null;
    actor?: RejectionActorInfo;
  }
) {
  const cid = explicitCid || bill?.company_id || getActiveCompanyId();
  if (!cid || !bill?.id) return;

  const actor = await resolveActorInfo(options?.actor);
  const nowIso = new Date().toISOString();
  const previousStatus =
    bill.status && String(bill.status).toLowerCase() !== 'rejected' ? bill.status : 'Pending';
  const wasDirectUnsynced = hasDirectSettlement(bill) && previousStatus === 'Paid';

  await runAccountingTransaction(
    { operationType: 'purchase_bill_reject', workspaceId: cid },
    async () => {
      await unsyncTransactionFromCashbook(bill).catch(() => {});
      const { cascadedVouchers, unlinkedVouchers } = await rejectLinkedPaymentVouchers({
        table: 'purchase_bills',
        targetRecordId: String(bill.id),
        targetNumber: bill.bill_number || bill.invoice_number || '',
        targetTypeLabel: 'Purchase Bill',
        cid,
        actor,
        nowIso
      });

      const cascadedPurchaseOrders: NonNullable<RejectionHistoryMeta['cascadedPurchaseOrders']> = [];

      // Reverse / reject any connected Purchase Order that had converted into this Purchase Bill
      const norm = normalizeBill(bill);
      const linkedPoId =
        bill.purchase_order_id || norm?.purchase_order_id || norm?.items_raw?.purchase_order_id || null;
      const linkedPoNumber = String(
        bill.po_number || norm?.po_number || norm?.items_raw?.po_number || ''
      )
        .trim()
        .toUpperCase();
      const billNoNorm = String(bill.bill_number || '').trim().toUpperCase();

      const { data: remoteOrders } = await supabase
        .from('purchase_orders')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      let localOrders: any[] = [];
      try {
        localOrders = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]').filter(
          (o: any) => !o.is_deleted
        );
      } catch {
        localOrders = [];
      }

      const orderMap = new Map<string, any>();
      [...(remoteOrders || []), ...localOrders].forEach((o: any) => {
        if (o?.id && !orderMap.has(String(o.id))) {
          orderMap.set(String(o.id), o);
        }
      });

      const billedCache = getBilledOrdersCache(cid);

      for (const order of orderMap.values()) {
        if (options?.skipPoId && String(order.id) === String(options.skipPoId)) continue;

        const orderNoNorm = String(order.order_number || '').trim().toUpperCase();
        const cacheEntry =
          billedCache.byId[String(order.id)] ||
          (orderNoNorm ? billedCache.byOrderNumber[orderNoNorm] : undefined);

        const matchesPoId = linkedPoId && String(order.id) === String(linkedPoId);
        const matchesPoNumber = linkedPoNumber && orderNoNorm && orderNoNorm === linkedPoNumber;
        const matchesConvertedId =
          (order.converted_bill_id && String(order.converted_bill_id) === String(bill.id)) ||
          (cacheEntry?.billId && String(cacheEntry.billId) === String(bill.id));
        const matchesConvertedNo =
          billNoNorm &&
          ((order.converted_bill_number &&
            String(order.converted_bill_number).trim().toUpperCase() === billNoNorm) ||
            (cacheEntry?.billNumber &&
              String(cacheEntry.billNumber).trim().toUpperCase() === billNoNorm));

        if (matchesPoId || matchesPoNumber || matchesConvertedId || matchesConvertedNo) {
          const prevPoStatus =
            order.status && String(order.status).toLowerCase() !== 'rejected' ? order.status : 'Billed';
          const poMeta: RejectionHistoryMeta = {
            ...actor,
            rejectedAt: nowIso,
            previousStatus: prevPoStatus,
            recordType: 'purchase_order',
            recordId: String(order.id),
            recordNumber: order.order_number || '',
            partyName: order.supplier_name || '',
            cascadedVia: {
              type: 'Purchase Bill',
              id: String(bill.id),
              number: bill.bill_number || ''
            }
          };
          await markPurchaseOrderRejectedRecord(order, cid, poMeta);
          cascadedPurchaseOrders.push({
            id: String(order.id),
            orderNumber: order.order_number || '',
            previousStatus: prevPoStatus,
            convertedBillId: String(bill.id),
            convertedBillNumber: bill.bill_number || null
          });
        }
      }

      if (linkedPoId || linkedPoNumber) {
        saveRejectedOrderCache(cid, linkedPoId, linkedPoNumber || null);
      }
      Object.entries(billedCache.byId).forEach(([poId, rec]) => {
        if (
          (rec.billId && String(rec.billId) === String(bill.id)) ||
          (billNoNorm && rec.billNumber && String(rec.billNumber).trim().toUpperCase() === billNoNorm)
        ) {
          saveRejectedOrderCache(cid, poId, null);
        }
      });
      Object.entries(billedCache.byOrderNumber).forEach(([poRef, rec]) => {
        if (
          (rec.billId && String(rec.billId) === String(bill.id)) ||
          (billNoNorm && rec.billNumber && String(rec.billNumber).trim().toUpperCase() === billNoNorm)
        ) {
          saveRejectedOrderCache(cid, null, poRef);
        }
      });

      const billMeta: RejectionHistoryMeta = {
        ...actor,
        rejectedAt: nowIso,
        previousStatus,
        recordType: 'purchase_bill',
        recordId: String(bill.id),
        recordNumber: bill.bill_number || '',
        partyName: bill.vendor_name || '',
        cascadedVia: options?.cascadedVia || null,
        cascadedVouchers,
        unlinkedVouchers,
        cascadedPurchaseOrders,
        wasDirectCashbookUnsynced: wasDirectUnsynced
      };

      const updatedItems = buildRejectedItemsPayload(bill, billMeta);
      const { error } = await supabase
        .from('purchase_bills')
        .update({ status: 'Rejected', items: updatedItems })
        .eq('id', bill.id);
      if (error) throw error;

      saveRejectionHistoryEntry(cid, 'purchase_bills', String(bill.id), billMeta);
    }
  );

  dispatchRejectionEvents();
}

export async function rejectPurchaseOrder(order: any, explicitCid?: string) {
  const cid = explicitCid || order?.company_id || getActiveCompanyId();
  if (!cid || !order?.id) return;

  const actor = await resolveActorInfo();
  const nowIso = new Date().toISOString();

  await runAccountingTransaction(
    { operationType: 'purchase_order_reject', workspaceId: cid },
    async () => {
      const billedCache = getBilledOrdersCache(cid);
      const orderNoNorm = String(order.order_number || '').trim().toUpperCase();
      const cacheEntry =
        billedCache.byId[String(order.id)] ||
        (orderNoNorm ? billedCache.byOrderNumber[orderNoNorm] : undefined);

      const targetBillId = order.converted_bill_id || cacheEntry?.billId || null;
      const targetBillNumber = String(order.converted_bill_number || cacheEntry?.billNumber || '')
        .trim()
        .toUpperCase();

      const { data: bills } = await supabase
        .from('purchase_bills')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      const connectedBills = (bills || []).filter((b: any) => {
        if (isRejectedRecord(b)) return false;
        const meta = parseRawObject(b.items);
        if (meta?.is_payment_voucher === true) return false;

        if (targetBillId && String(b.id) === String(targetBillId)) return true;
        if (
          targetBillNumber &&
          String(b.bill_number || '').trim().toUpperCase() === targetBillNumber
        ) {
          return true;
        }
        if (meta?.purchase_order_id && String(meta.purchase_order_id) === String(order.id)) {
          return true;
        }
        if (
          orderNoNorm &&
          meta?.po_number &&
          String(meta.po_number).trim().toUpperCase() === orderNoNorm
        ) {
          return true;
        }
        return false;
      });

      const previousPoStatus =
        connectedBills.length > 0 || targetBillId || targetBillNumber
          ? 'Billed'
          : order.status && String(order.status).toLowerCase() !== 'rejected'
          ? order.status
          : 'Open';

      const cascadedPurchaseBills: NonNullable<RejectionHistoryMeta['cascadedPurchaseBills']> = [];

      for (const connectedBill of connectedBills) {
        await rejectPurchaseBill(connectedBill, cid, {
          skipPoId: String(order.id),
          cascadedVia: {
            type: 'Purchase Order',
            id: String(order.id),
            number: order.order_number || ''
          },
          actor
        });
        cascadedPurchaseBills.push({
          id: String(connectedBill.id),
          billNumber: connectedBill.bill_number || '',
          previousStatus:
            connectedBill.status && String(connectedBill.status).toLowerCase() !== 'rejected'
              ? connectedBill.status
              : 'Pending'
        });
      }

      const poMeta: RejectionHistoryMeta = {
        ...actor,
        rejectedAt: nowIso,
        previousStatus: previousPoStatus,
        recordType: 'purchase_order',
        recordId: String(order.id),
        recordNumber: order.order_number || '',
        partyName: order.supplier_name || '',
        cascadedPurchaseBills
      };

      await markPurchaseOrderRejectedRecord(order, cid, poMeta);
    }
  );

  dispatchRejectionEvents();
}

export async function rejectDeliveryChallan(challan: any, explicitCid?: string) {
  const cid = explicitCid || challan?.company_id || getActiveCompanyId();
  if (!cid || !challan?.id) return;

  const actor = await resolveActorInfo();
  const nowIso = new Date().toISOString();
  const previousStatus =
    challan.status && String(challan.status).toLowerCase() !== 'rejected'
      ? challan.status
      : 'Dispatched';

  await runAccountingTransaction(
    { operationType: 'delivery_challan_reject', workspaceId: cid },
    async () => {
      const meta: RejectionHistoryMeta = {
        ...actor,
        rejectedAt: nowIso,
        previousStatus,
        recordType: 'delivery_challan',
        recordId: String(challan.id),
        recordNumber: challan.challan_number || challan.invoice_number || challan.bill_number || '',
        partyName: challan.customer_name || challan.vendor_name || ''
      };

      const updatedItems = buildRejectedItemsPayload(challan, meta);

      try {
        await supabase
          .from('delivery_challans')
          .update({ status: 'Rejected', items: updatedItems })
          .eq('id', challan.id);
      } catch {
        // Record might only exist in sales_invoices fallback
      }

      try {
        await supabase
          .from('sales_invoices')
          .update({ status: 'Rejected', items: updatedItems })
          .eq('id', challan.id);
      } catch {
        // Record might only exist in delivery_challans
      }

      saveRejectionHistoryEntry(cid, 'delivery_challans', String(challan.id), meta);
      await unsyncTransactionFromCashbook(challan).catch(() => {});
    }
  );

  dispatchRejectionEvents();
}

export async function restoreRejectedSalesInvoice(invoice: any, explicitCid?: string) {
  const cid = explicitCid || invoice?.company_id || getActiveCompanyId();
  if (!cid || !invoice?.id) return;

  await runAccountingTransaction(
    { operationType: 'sales_invoice_restore_rejection', workspaceId: cid },
    async () => {
      const { data: latestRow } = await supabase
        .from('sales_invoices')
        .select('*')
        .eq('id', invoice.id)
        .maybeSingle();

      const sourceRecord = latestRow || invoice;
      const history = getRejectionHistory(sourceRecord, cid, 'sales_invoices');
      const restoredStatus =
        history.previousStatus && history.previousStatus !== 'Rejected'
          ? history.previousStatus
          : 'Pending';

      const restoredItems = buildRestoredItemsPayload(sourceRecord, restoredStatus);

      const { error } = await supabase
        .from('sales_invoices')
        .update({ status: restoredStatus, items: restoredItems })
        .eq('id', invoice.id);
      if (error) throw error;

      if (
        (history.meta?.wasDirectCashbookUnsynced || hasDirectSettlement(sourceRecord)) &&
        restoredStatus === 'Paid'
      ) {
        await syncTransactionToCashbook({
          ...sourceRecord,
          status: 'Paid',
          items: restoredItems,
          type: 'Sale'
        }).catch(() => {});
      }

      await restoreLinkedPaymentVouchers({
        table: 'sales_invoices',
        targetRecordId: String(invoice.id),
        cid,
        meta: history.meta
      });

      removeRejectionHistoryEntry(cid, 'sales_invoices', String(invoice.id));
    }
  );

  dispatchRejectionEvents();
}

export async function restoreRejectedPurchaseBill(
  bill: any,
  explicitCid?: string,
  options?: { skipPoId?: string }
) {
  const cid = explicitCid || bill?.company_id || getActiveCompanyId();
  if (!cid || !bill?.id) return;

  await runAccountingTransaction(
    { operationType: 'purchase_bill_restore_rejection', workspaceId: cid },
    async () => {
      const { data: latestRow } = await supabase
        .from('purchase_bills')
        .select('*')
        .eq('id', bill.id)
        .maybeSingle();

      const sourceRecord = latestRow || bill;
      const history = getRejectionHistory(sourceRecord, cid, 'purchase_bills');
      const restoredStatus =
        history.previousStatus && history.previousStatus !== 'Rejected'
          ? history.previousStatus
          : 'Pending';

      const restoredItems = buildRestoredItemsPayload(sourceRecord, restoredStatus);

      const { error } = await supabase
        .from('purchase_bills')
        .update({ status: restoredStatus, items: restoredItems })
        .eq('id', bill.id);
      if (error) throw error;

      if (
        (history.meta?.wasDirectCashbookUnsynced || hasDirectSettlement(sourceRecord)) &&
        restoredStatus === 'Paid'
      ) {
        await syncTransactionToCashbook({
          ...sourceRecord,
          status: 'Paid',
          items: restoredItems,
          type: 'Purchase'
        }).catch(() => {});
      }

      await restoreLinkedPaymentVouchers({
        table: 'purchase_bills',
        targetRecordId: String(bill.id),
        cid,
        meta: history.meta
      });

      // Restore connected Purchase Order(s)
      const norm = normalizeBill(sourceRecord);
      const linkedPoId =
        sourceRecord.purchase_order_id ||
        norm?.purchase_order_id ||
        norm?.items_raw?.purchase_order_id ||
        null;
      const linkedPoNumber = String(
        sourceRecord.po_number || norm?.po_number || norm?.items_raw?.po_number || ''
      )
        .trim()
        .toUpperCase();
      const billNoNorm = String(sourceRecord.bill_number || '').trim().toUpperCase();

      const cascadedPoIds = new Set(
        (history.meta?.cascadedPurchaseOrders || []).map((p) => String(p.id))
      );

      if (linkedPoId || linkedPoNumber) {
        removeRejectedOrderCache(cid, linkedPoId, linkedPoNumber || null);
      }

      const { data: remoteOrders } = await supabase
        .from('purchase_orders')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      let localOrders: any[] = [];
      try {
        localOrders = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]').filter(
          (o: any) => !o.is_deleted
        );
      } catch {
        localOrders = [];
      }

      const orderMap = new Map<string, any>();
      [...(remoteOrders || []), ...localOrders].forEach((o: any) => {
        if (o?.id && !orderMap.has(String(o.id))) {
          orderMap.set(String(o.id), o);
        }
      });

      const billedCache = getBilledOrdersCache(cid);

      for (const order of orderMap.values()) {
        if (options?.skipPoId && String(order.id) === String(options.skipPoId)) continue;

        const orderNoNorm = String(order.order_number || '').trim().toUpperCase();
        const cacheEntry =
          billedCache.byId[String(order.id)] ||
          (orderNoNorm ? billedCache.byOrderNumber[orderNoNorm] : undefined);

        const matchesCascaded = cascadedPoIds.has(String(order.id));
        const matchesPoId = linkedPoId && String(order.id) === String(linkedPoId);
        const matchesPoNumber = linkedPoNumber && orderNoNorm && orderNoNorm === linkedPoNumber;
        const matchesConvertedId =
          (order.converted_bill_id && String(order.converted_bill_id) === String(sourceRecord.id)) ||
          (cacheEntry?.billId && String(cacheEntry.billId) === String(sourceRecord.id));
        const matchesConvertedNo =
          billNoNorm &&
          ((order.converted_bill_number &&
            String(order.converted_bill_number).trim().toUpperCase() === billNoNorm) ||
            (cacheEntry?.billNumber &&
              String(cacheEntry.billNumber).trim().toUpperCase() === billNoNorm));

        if (
          matchesCascaded ||
          matchesPoId ||
          matchesPoNumber ||
          matchesConvertedId ||
          matchesConvertedNo
        ) {
          removeRejectedOrderCache(cid, String(order.id), order.order_number);
          saveBilledOrderCacheEntry(
            cid,
            String(order.id),
            order.order_number,
            String(sourceRecord.id),
            sourceRecord.bill_number || null
          );
          await persistPurchaseOrderFields(String(order.id), {
            status: 'Billed',
            converted_bill_id: sourceRecord.id,
            converted_bill_number: sourceRecord.bill_number || null,
            updated_at: new Date().toISOString()
          });

          try {
            const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
            if (Array.isArray(local) && local.length > 0) {
              const updated = local.map((row: any) =>
                String(row.id) === String(order.id)
                  ? {
                      ...row,
                      status: 'Billed',
                      converted_bill_id: sourceRecord.id,
                      converted_bill_number: sourceRecord.bill_number || null,
                      updated_at: new Date().toISOString()
                    }
                  : row
              );
              localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
            }
          } catch {
            // ignore
          }
          removeRejectionHistoryEntry(cid, 'purchase_orders', String(order.id));
        }
      }

      removeRejectionHistoryEntry(cid, 'purchase_bills', String(bill.id));
    }
  );

  dispatchRejectionEvents();
}

export async function restoreRejectedPurchaseOrder(order: any, explicitCid?: string) {
  const cid = explicitCid || order?.company_id || getActiveCompanyId();
  if (!cid || !order?.id) return;

  await runAccountingTransaction(
    { operationType: 'purchase_order_restore_rejection', workspaceId: cid },
    async () => {
      const history = getRejectionHistory(order, cid, 'purchase_orders');
      removeRejectedOrderCache(cid, String(order.id), order.order_number);

      const billedCache = getBilledOrdersCache(cid);
      const orderNoNorm = String(order.order_number || '').trim().toUpperCase();
      const cacheEntry =
        billedCache.byId[String(order.id)] ||
        (orderNoNorm ? billedCache.byOrderNumber[orderNoNorm] : undefined);

      const targetBillId = order.converted_bill_id || cacheEntry?.billId || null;
      const targetBillNumber = String(order.converted_bill_number || cacheEntry?.billNumber || '')
        .trim()
        .toUpperCase();
      const cascadedBillIds = new Set(
        (history.meta?.cascadedPurchaseBills || []).map((b) => String(b.id))
      );

      const { data: bills } = await supabase
        .from('purchase_bills')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      const connectedBills = (bills || []).filter((b: any) => {
        const meta = parseRawObject(b.items);
        if (meta?.is_payment_voucher === true) return false;

        if (cascadedBillIds.has(String(b.id))) return true;
        if (
          meta?.rejection_meta?.cascadedVia?.id &&
          String(meta.rejection_meta.cascadedVia.id) === String(order.id)
        ) {
          return true;
        }
        if (targetBillId && String(b.id) === String(targetBillId)) return true;
        if (
          targetBillNumber &&
          String(b.bill_number || '').trim().toUpperCase() === targetBillNumber
        ) {
          return true;
        }
        if (meta?.purchase_order_id && String(meta.purchase_order_id) === String(order.id)) {
          return true;
        }
        if (
          orderNoNorm &&
          meta?.po_number &&
          String(meta.po_number).trim().toUpperCase() === orderNoNorm
        ) {
          return true;
        }
        return false;
      });

      let firstRestoredBill: any = null;
      for (const connectedBill of connectedBills) {
        if (isRejectedRecord(connectedBill)) {
          await restoreRejectedPurchaseBill(connectedBill, cid, { skipPoId: String(order.id) });
        }
        if (!firstRestoredBill) {
          firstRestoredBill = connectedBill;
        }
      }

      const hasActiveConnectedBill = Boolean(firstRestoredBill || targetBillId || targetBillNumber);
      const nextStatus = hasActiveConnectedBill
        ? 'Billed'
        : history.previousStatus &&
          history.previousStatus !== 'Rejected' &&
          history.previousStatus !== 'Billed'
        ? history.previousStatus
        : 'Open';

      const restoredBillId = firstRestoredBill?.id || targetBillId || null;
      const restoredBillNumber =
        firstRestoredBill?.bill_number || order.converted_bill_number || cacheEntry?.billNumber || null;

      if (hasActiveConnectedBill) {
        saveBilledOrderCacheEntry(
          cid,
          String(order.id),
          order.order_number,
          restoredBillId,
          restoredBillNumber
        );
      }

      await persistPurchaseOrderFields(String(order.id), {
        status: nextStatus,
        ...(hasActiveConnectedBill
          ? {
              converted_bill_id: restoredBillId,
              converted_bill_number: restoredBillNumber
            }
          : {}),
        updated_at: new Date().toISOString()
      });

      try {
        const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
        if (Array.isArray(local) && local.length > 0) {
          const updated = local.map((row: any) =>
            String(row.id) === String(order.id)
              ? {
                  ...row,
                  status: nextStatus,
                  ...(hasActiveConnectedBill
                    ? {
                        converted_bill_id: restoredBillId,
                        converted_bill_number: restoredBillNumber
                      }
                    : {}),
                  updated_at: new Date().toISOString()
                }
              : row
          );
          localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
        }
      } catch {
        // ignore storage errors
      }

      removeRejectionHistoryEntry(cid, 'purchase_orders', String(order.id));
    }
  );

  dispatchRejectionEvents();
}

export async function restoreRejectedDeliveryChallan(challan: any, explicitCid?: string) {
  const cid = explicitCid || challan?.company_id || getActiveCompanyId();
  if (!cid || !challan?.id) return;

  await runAccountingTransaction(
    { operationType: 'delivery_challan_restore_rejection', workspaceId: cid },
    async () => {
      const history = getRejectionHistory(challan, cid, 'delivery_challans');
      const restoredStatus =
        history.previousStatus && history.previousStatus !== 'Rejected'
          ? history.previousStatus
          : 'Dispatched';

      const restoredItems = buildRestoredItemsPayload(challan, restoredStatus);

      try {
        await supabase
          .from('delivery_challans')
          .update({ status: restoredStatus, items: restoredItems })
          .eq('id', challan.id);
      } catch {
        // might exist only in sales_invoices fallback
      }

      try {
        await supabase
          .from('sales_invoices')
          .update({ status: restoredStatus, items: restoredItems })
          .eq('id', challan.id);
      } catch {
        // might exist only in delivery_challans
      }

      removeRejectionHistoryEntry(cid, 'delivery_challans', String(challan.id));
    }
  );

  dispatchRejectionEvents();
}

export async function restoreRejectedPaymentVoucher(
  voucher: any,
  table: 'sales_invoices' | 'purchase_bills',
  explicitCid?: string
) {
  const cid = explicitCid || voucher?.company_id || getActiveCompanyId();
  if (!cid || !voucher?.id) return;

  await runAccountingTransaction(
    { operationType: 'payment_voucher_restore_rejection', workspaceId: cid },
    async () => {
      const { data: latestRow } = await supabase
        .from(table)
        .select('*')
        .eq('id', voucher.id)
        .maybeSingle();

      const sourceRecord = latestRow || voucher;
      const history = getRejectionHistory(sourceRecord, cid, table);
      const restoredStatus =
        history.previousStatus && history.previousStatus !== 'Rejected'
          ? history.previousStatus
          : 'Paid';

      const itemsObj = parseRawObject(sourceRecord.items) || {};
      const cleanedItems: Record<string, any> = { ...itemsObj };
      if (String(cleanedItems.status || '').toLowerCase() === 'rejected') {
        cleanedItems.status = restoredStatus;
      }
      delete cleanedItems.rejection_meta;

      const { error } = await supabase
        .from(table)
        .update({ status: restoredStatus, items: cleanedItems })
        .eq('id', voucher.id);
      if (error) throw error;

      removeRejectionHistoryEntry(cid, table, String(voucher.id));
      await syncTransactionToCashbook({
        ...sourceRecord,
        status: restoredStatus,
        items: cleanedItems,
        type: table === 'sales_invoices' ? 'Sale' : 'Purchase'
      }).catch(() => {});
    }
  );

  dispatchRejectionEvents();
}

export async function moveRejectedToRecycleBin(params: {
  table: 'sales_invoices' | 'purchase_bills' | 'purchase_orders' | 'delivery_challans';
  record: any;
  explicitCid?: string;
}) {
  const { table, record, explicitCid } = params;
  const cid = explicitCid || record?.company_id || getActiveCompanyId();
  if (!cid || !record?.id) return;

  await runAccountingTransaction(
    { operationType: 'move_rejected_to_recycle_bin', workspaceId: cid },
    async () => {
      if (table === 'delivery_challans') {
        try {
          await supabase
            .from('delivery_challans')
            .update({ is_deleted: true })
            .eq('id', record.id);
        } catch {
          // ignore if only in sales_invoices fallback
        }
        try {
          await supabase
            .from('sales_invoices')
            .update({ is_deleted: true })
            .eq('id', record.id);
        } catch {
          // ignore
        }
        return;
      }

      if (table === 'purchase_orders') {
        await persistPurchaseOrderFields(String(record.id), {
          is_deleted: true,
          updated_at: new Date().toISOString()
        });

        try {
          const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
          if (Array.isArray(local) && local.length > 0) {
            const updated = local.map((row: any) =>
              String(row.id) === String(record.id)
                ? { ...row, is_deleted: true, updated_at: new Date().toISOString() }
                : row
            );
            localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
          }
        } catch {
          // ignore
        }
        return;
      }

      const { error } = await supabase
        .from(table)
        .update({ is_deleted: true })
        .eq('id', record.id);
      if (error) throw error;
    }
  );

  dispatchRejectionEvents();
}
