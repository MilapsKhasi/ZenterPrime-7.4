import React from 'react';
import {
  Eye,
  History,
  RotateCcw,
  Trash2,
  User,
  Calendar,
  Clock,
  FileText,
  GitBranch,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import Modal from './Modal';
import { ActionMenuItem } from './ActionMenu';
import { formatCurrency, formatDate, getActiveCompanyId, normalizeBill } from '../utils/helpers';
import { getRejectionHistory } from '../utils/rejectionHelper';
import { getCachedPurchaseOrderItems } from './PurchaseOrderForm';

export type RejectedRecordType =
  | 'invoice'
  | 'bill'
  | 'purchase_order'
  | 'delivery_challan'
  | 'voucher';

export function buildRejectedActionMenuItems(params: {
  onViewDetails: () => void;
  onViewHistory: () => void;
  onRestoreRejection: () => void;
  onMoveToRecycleBin: () => void;
  isReadOnly?: boolean;
}): ActionMenuItem[] {
  const {
    onViewDetails,
    onViewHistory,
    onRestoreRejection,
    onMoveToRecycleBin,
    isReadOnly = false
  } = params;

  return [
    {
      label: 'View Details',
      icon: Eye,
      onClick: onViewDetails
    },
    {
      label: 'View History',
      icon: History,
      onClick: onViewHistory
    },
    {
      label: 'Restore Rejection',
      icon: RotateCcw,
      variant: 'success',
      disabled: isReadOnly,
      onClick: onRestoreRejection
    },
    {
      label: 'Move to Recycle Bin',
      icon: Trash2,
      variant: 'danger',
      disabled: isReadOnly,
      onClick: onMoveToRecycleBin
    }
  ];
}

function getTypeDisplayInfo(recordType: RejectedRecordType, record: any) {
  switch (recordType) {
    case 'invoice':
      return {
        label: 'Sales Invoice',
        docNo: record?.invoice_number || record?.bill_number || '—',
        partyLabel: 'Customer',
        partyName: record?.customer_name || record?.vendor_name || '—',
        tableHint: 'sales_invoices'
      };
    case 'bill':
      return {
        label: 'Purchase Bill',
        docNo: record?.bill_number || record?.invoice_number || '—',
        partyLabel: 'Vendor',
        partyName: record?.vendor_name || record?.customer_name || '—',
        tableHint: 'purchase_bills'
      };
    case 'purchase_order':
      return {
        label: 'Purchase Order',
        docNo: record?.order_number || '—',
        partyLabel: 'Supplier',
        partyName: record?.supplier_name || '—',
        tableHint: 'purchase_orders'
      };
    case 'delivery_challan':
      return {
        label: 'Delivery Challan',
        docNo: record?.challan_number || record?.invoice_number || record?.bill_number || '—',
        partyLabel: 'Customer',
        partyName: record?.customer_name || record?.vendor_name || '—',
        tableHint: 'delivery_challans'
      };
    case 'voucher':
      return {
        label: `${record?.type || 'Payment'} Voucher`,
        docNo:
          record?.voucher_no ||
          record?.invoice_number ||
          record?.bill_number ||
          record?.raw?.invoice_number ||
          record?.raw?.bill_number ||
          '—',
        partyLabel: 'Party',
        partyName:
          record?.party_name ||
          record?.customer_name ||
          record?.vendor_name ||
          record?.raw?.customer_name ||
          record?.raw?.vendor_name ||
          '—',
        tableHint: record?.type === 'Receipt' ? 'sales_invoices' : 'purchase_bills'
      };
  }
}

function formatDateTime(iso?: string | null): { date: string; time: string } {
  if (!iso) return { date: 'Not recorded', time: '' };
  const parsed = new Date(iso);
  if (isNaN(parsed.getTime())) return { date: String(iso), time: '' };
  return {
    date: parsed.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }),
    time: parsed.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    })
  };
}

interface RejectedModalProps {
  isOpen: boolean;
  onClose: () => void;
  record: any | null;
  recordType: RejectedRecordType;
}

export const RejectedEntryDetailsModal: React.FC<RejectedModalProps> = ({
  isOpen,
  onClose,
  record,
  recordType
}) => {
  if (!isOpen || !record) return null;

  const cid = record?.company_id || getActiveCompanyId();
  const typeInfo = getTypeDisplayInfo(recordType, record);
  const rawRecord = recordType === 'voucher' && record.raw ? record.raw : record;
  const normalized = recordType === 'purchase_order' ? null : normalizeBill(rawRecord);

  let lineItems: any[] = [];
  if (recordType === 'purchase_order') {
    if (Array.isArray(record.items) && record.items.length > 0) {
      lineItems = record.items;
    } else if (cid) {
      lineItems = getCachedPurchaseOrderItems(cid, record.id, record.order_number) || [];
    }
  } else if (recordType !== 'voucher') {
    lineItems = normalized?.items || [];
  }

  const itemsRaw = normalized?.items_raw || rawRecord?.items || {};
  const chargesList: any[] = Array.isArray(itemsRaw?.charges)
    ? itemsRaw.charges
    : Array.isArray(itemsRaw?.additional_charges)
    ? itemsRaw.additional_charges
    : [];

  const subtotal =
    recordType === 'purchase_order'
      ? Number(record.amount || 0)
      : Number(
          normalized?.total_without_gst ??
            rawRecord?.total_without_gst ??
            rawRecord?.total_goods_value ??
            0
        );
  const totalGst =
    recordType === 'purchase_order'
      ? 0
      : Number(normalized?.total_gst ?? rawRecord?.total_gst ?? 0);
  const roundOff = Number(normalized?.round_off ?? rawRecord?.round_off ?? 0);
  const grandTotal =
    recordType === 'purchase_order'
      ? Number(record.amount || 0)
      : recordType === 'voucher'
      ? Number(record.amount ?? rawRecord?.grand_total ?? 0)
      : Number(
          normalized?.grand_total ??
            rawRecord?.grand_total ??
            rawRecord?.total_goods_value ??
            subtotal
        );

  const notesText =
    record.notes ||
    record.description ||
    normalized?.description ||
    record.items_description ||
    '';

  const paymentDetailsRaw = itemsRaw?.payment_details || rawRecord?.payment_details;
  const paymentDetails = Array.isArray(paymentDetailsRaw)
    ? paymentDetailsRaw
    : paymentDetailsRaw
    ? [paymentDetailsRaw]
    : [];

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${typeInfo.label} Details — ${typeInfo.docNo}`}
      maxWidth="max-w-3xl"
      skipEscWarning={true}
    >
      <div className="p-6 space-y-5">
        {/* Top Metadata Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Document #
            </p>
            <p className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-0.5">
              {typeInfo.docNo}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Date</p>
            <p className="text-sm font-mono font-semibold text-slate-800 dark:text-slate-200 mt-0.5">
              {formatDate(record.date || rawRecord?.date)}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {typeInfo.partyLabel}
            </p>
            <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 uppercase truncate">
              {typeInfo.partyName}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Status</p>
            <span className="inline-flex items-center gap-1 mt-1 px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
              <XCircle className="w-3 h-3" />
              Rejected
            </span>
          </div>
        </div>

        {/* Optional Reference Chips (PO, Vehicle, E-Way, Destination, Account) */}
        {(normalized?.po_number ||
          itemsRaw?.vehicle_no ||
          itemsRaw?.driver_name ||
          itemsRaw?.eway_bill_no ||
          itemsRaw?.dispatch_destination ||
          record.account) && (
          <div className="flex flex-wrap gap-2 text-xs">
            {normalized?.po_number && (
              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 font-medium">
                PO Ref: <span className="font-mono font-bold">{normalized.po_number}</span>
              </span>
            )}
            {itemsRaw?.vehicle_no && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                Vehicle: <span className="font-mono font-bold">{itemsRaw.vehicle_no}</span>
              </span>
            )}
            {itemsRaw?.driver_name && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                Driver: {itemsRaw.driver_name}
              </span>
            )}
            {itemsRaw?.eway_bill_no && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                E-Way Bill: <span className="font-mono font-bold">{itemsRaw.eway_bill_no}</span>
              </span>
            )}
            {itemsRaw?.dispatch_destination && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                Destination: {itemsRaw.dispatch_destination}
              </span>
            )}
            {record.account && (
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium capitalize">
                Account: {record.account}
              </span>
            )}
          </div>
        )}

        {/* Line Items Table (for Invoices, Bills, Purchase Orders, Delivery Challans) */}
        {recordType !== 'voucher' ? (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="bg-slate-50 dark:bg-slate-800/70 px-4 py-2.5 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Original Line Items ({lineItems.length})
              </span>
            </div>
            {lineItems.length === 0 ? (
              <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                {record.items_description || notesText || 'No line items recorded on this entry.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-200 dark:border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-3 w-10 text-center">#</th>
                      <th className="py-2.5 px-3">Particulars</th>
                      <th className="py-2.5 px-3 w-24">HSN</th>
                      <th className="py-2.5 px-3 text-right w-20">Qty</th>
                      <th className="py-2.5 px-3 text-right w-28">Rate</th>
                      {recordType !== 'purchase_order' && recordType !== 'delivery_challan' && (
                        <th className="py-2.5 px-3 text-right w-20">Tax %</th>
                      )}
                      <th className="py-2.5 px-3 text-right w-28">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                    {lineItems.map((it: any, idx: number) => {
                      const itemName =
                        it.particulars || it.itemName || it.item_name || it.name || 'Item';
                      const qty = Number(it.qty ?? it.quantity ?? 0);
                      const rate = Number(it.rate ?? it.price ?? 0);
                      const tax = Number(it.tax ?? it.tax_rate ?? it.gst ?? 0);
                      const lineAmount = Number(
                        it.total ?? it.itemTotal ?? it.subtotal ?? it.amount ?? qty * rate
                      );
                      return (
                        <tr key={it.id || idx}>
                          <td className="py-2.5 px-3 text-center font-mono text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {itemName}
                            </div>
                            {it.alias && (
                              <div className="text-[11px] text-slate-400">{it.alias}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-500">
                            {it.hsn || it.hsnCode || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            {qty} {it.unit || ''}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            {formatCurrency(rate)}
                          </td>
                          {recordType !== 'purchase_order' && recordType !== 'delivery_challan' && (
                            <td className="py-2.5 px-3 text-right font-mono">{tax}%</td>
                          )}
                          <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 dark:text-white">
                            {formatCurrency(lineAmount)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Payment Split Details
            </p>
            {paymentDetails.length > 0 ? (
              <div className="space-y-2">
                {paymentDetails.map((p: any, idx: number) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between text-xs bg-slate-50 dark:bg-slate-800/50 px-3 py-2 rounded-lg"
                  >
                    <span className="font-semibold text-slate-700 dark:text-slate-200 capitalize">
                      {p.payment_method || record.account || 'Cash'}
                    </span>
                    <span className="font-mono font-bold text-slate-900 dark:text-white">
                      {formatCurrency(Number(p.payment_amount || 0))}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No split payment lines recorded.</p>
            )}
          </div>
        )}

        {/* Totals & Remarks */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5" /> Notes / Narration
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
              {notesText || 'No additional notes or remarks recorded.'}
            </p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2 text-xs">
            {recordType !== 'voucher' && recordType !== 'purchase_order' && (
              <>
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Taxable / Subtotal</span>
                  <span className="font-mono font-semibold">{formatCurrency(subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Total GST</span>
                  <span className="font-mono font-semibold">{formatCurrency(totalGst)}</span>
                </div>
                {chargesList.map((ch: any, idx: number) => (
                  <div key={idx} className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>{ch.name || ch.label || 'Additional Charge'}</span>
                    <span className="font-mono font-semibold">
                      {formatCurrency(Number(ch.amount || ch.calculatedAmount || 0))}
                    </span>
                  </div>
                ))}
                {Math.abs(roundOff) > 0 && (
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Round Off</span>
                    <span className="font-mono font-semibold">{formatCurrency(roundOff)}</span>
                  </div>
                )}
              </>
            )}
            <div className="flex justify-between items-center pt-2 border-t border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-900 dark:text-white">
              <span>Original Transaction Total</span>
              <span className="font-mono text-base">{formatCurrency(grandTotal)}</span>
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold uppercase tracking-wider rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
};

export const RejectedEntryHistoryModal: React.FC<RejectedModalProps> = ({
  isOpen,
  onClose,
  record,
  recordType
}) => {
  if (!isOpen || !record) return null;

  const cid = record?.company_id || getActiveCompanyId();
  const typeInfo = getTypeDisplayInfo(recordType, record);
  const rawRecord = recordType === 'voucher' && record.raw ? record.raw : record;
  const history = getRejectionHistory(rawRecord, cid, typeInfo.tableHint);
  const formattedTime = formatDateTime(history.rejectedAt);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Rejection History — ${typeInfo.docNo}`}
      maxWidth="max-w-lg"
      skipEscWarning={true}
    >
      <div className="p-6 space-y-5">
        <div className="flex items-center justify-between bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 rounded-xl p-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
              {typeInfo.label}
            </p>
            <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
              {typeInfo.docNo} • <span className="uppercase">{typeInfo.partyName}</span>
            </p>
          </div>
          <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
            Rejected
          </span>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-500" /> Rejected By
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {history.rejectedBy}
              </p>
              {history.rejectedByEmail && (
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {history.rejectedByEmail}
                </p>
              )}
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-slate-500" /> Rejected At
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1 font-mono">
                {formattedTime.date}
              </p>
              {formattedTime.time && (
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                  <Clock className="w-3 h-3" /> {formattedTime.time}
                </p>
              )}
            </div>
          </div>

          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Original Status Before Rejection
              </p>
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-0.5">
                Entry was marked <span className="font-bold">{history.previousStatus}</span> before
                rejection
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold">
              {history.previousStatus}
            </span>
          </div>

          {history.cascadedVia && (
            <div className="p-3.5 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 flex items-start gap-2.5">
              <GitBranch className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <span className="font-bold">Cascaded Rejection:</span> Automatically rejected when
                linked {history.cascadedVia.type}{' '}
                <span className="font-mono font-bold">
                  {history.cascadedVia.number || history.cascadedVia.id}
                </span>{' '}
                was rejected.
              </div>
            </div>
          )}

          {history.reversalSummary.length > 0 && (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Connected Reversals Applied
              </p>
              <ul className="space-y-1.5">
                {history.reversalSummary.map((line, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold uppercase tracking-wider rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
};
