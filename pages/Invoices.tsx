
import React, { useState, useEffect } from 'react';
import { Search, Edit, XCircle, Loader2, ReceiptText, Plus, Printer, ArrowDownCircle } from 'lucide-react';
import { formatCurrency, formatDate, getActiveCompanyId, normalizeBill, enrichTransactionsWithMasterData, syncInvoiceItemsToItemsTable, isRejectedRecord, getLinkedPaymentStatus, sortTransactionsNewestFirst } from '../utils/helpers';
import { rejectSalesInvoice, restoreRejectedSalesInvoice, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import SalesInvoiceForm from '../components/SalesInvoiceForm';
import ConfirmDialog from '../components/ConfirmDialog';
import { supabase } from '../lib/supabase';
import { InvoicePrintModal } from '../components/InvoicePrintModal';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { ActionMenu } from '../components/ActionMenu';
import { PaymentVoucherModal } from '../components/PaymentVoucherModal';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useLicense } from '../context/LicenseContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

const Invoices = () => {
  const { verifyAction } = useSecurityDemo();
  const { isReadOnly } = useLicense();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<any | null>(null);
  const [printModalInvoice, setPrintModalInvoice] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settlePayment, setSettlePayment] = useState<{
    isOpen: boolean;
    partyName: string;
    billId: string;
    amount: number;
  } | null>(null);
  
  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; invoice: any | null }>({
    isOpen: false,
    invoice: null
  });
  const [restoreDialog, setRestoreDialog] = useState<{ isOpen: boolean; invoice: any | null }>({
    isOpen: false,
    invoice: null
  });
  const [recycleDialog, setRecycleDialog] = useState<{ isOpen: boolean; invoice: any | null }>({
    isOpen: false,
    invoice: null
  });
  const [detailsModalInvoice, setDetailsModalInvoice] = useState<any | null>(null);
  const [historyModalInvoice, setHistoryModalInvoice] = useState<any | null>(null);

  const modalBusyRef = React.useRef(false);
  modalBusyRef.current = isModalOpen || Boolean(settlePayment?.isOpen);

  const loadDataRef = React.useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<any>({
    setItems: setInvoices,
    onSilentSync: () => loadDataRef.current({ silent: true }),
  });

  const loadData = async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true);
    }
    const cid = getActiveCompanyId();
    if (!cid) {
      if (!options?.silent) setLoading(false);
      return;
    }
    
    try {
      const [{ data }, { data: partyList }, { data: stockList }] = await Promise.all([
        supabase
          .from('sales_invoices')
          .select('*')
          .eq('company_id', cid)
          .eq('is_deleted', false)
          .order('created_at', { ascending: false })
          .order('date', { ascending: false }),
        supabase.from('vendors').select('*').eq('company_id', cid),
        supabase.from('stock_items').select('*').eq('company_id', cid)
      ]);

      if (data && data.length > 0) {
        syncInvoiceItemsToItemsTable(data, cid).catch(err => {
          console.warn('Failed to sync invoice items to stock_items:', err);
        });
      }

      const normalizedRows = (data || [])
        .map((item: any) => {
          const norm = normalizeBill(item);
          return norm ? { ...norm, type: 'Sale' } : null;
        })
        .filter(Boolean) as any[];

      const activePaymentVouchers = normalizedRows.filter(
        (item: any) => !isRejectedRecord(item) && item.items_raw?.is_payment_voucher === true
      );

      const mappedData = normalizedRows
        .filter((item: any) => item && !item.items_raw?.is_payment_voucher)
        .map((inv: any) => {
          const paymentStatus = getLinkedPaymentStatus(inv, activePaymentVouchers);
          return {
            ...inv,
            totalPaid: paymentStatus.totalPaid,
            outstanding: paymentStatus.outstanding,
            status: paymentStatus.status
          };
        });

      const enriched = enrichTransactionsWithMasterData(mappedData, partyList || [], stockList || []);
      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }
      setInvoices(sortTransactionsNewestFirst(enriched));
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
  }, []);

  const confirmReject = async () => {
    if (!deleteDialog.invoice) return;
    const inv = deleteDialog.invoice;
    setDeleteDialog({ isOpen: false, invoice: null });
    if (isRejectedRecord(inv)) return;

    verifyAction('Reject Sales Invoice', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await rejectSalesInvoice(inv, getActiveCompanyId());
          rowAnim.triggerReject(inv.id, {
            status: 'Rejected',
            items_raw: {
              ...(inv.items_raw || {}),
              status: 'Rejected',
              rejection_meta: {
                ...(inv.items_raw?.rejection_meta || {}),
                rejectedAt: new Date().toISOString(),
                previousStatus: inv.status || 'Pending',
              },
            },
          });
        });
      } catch (err) {
        console.error('Error rejecting invoice:', err);
      }
    });
  };

  const confirmRestoreRejection = async () => {
    if (isReadOnly || !restoreDialog.invoice) return;
    const inv = restoreDialog.invoice;
    setRestoreDialog({ isOpen: false, invoice: null });

    verifyAction('Restore Rejected Invoice', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await restoreRejectedSalesInvoice(inv, getActiveCompanyId());
          const prevStatus = inv.items_raw?.rejection_meta?.previousStatus;
          const nextStatus = prevStatus && prevStatus !== 'Rejected' ? prevStatus : 'Pending';
          const cleanedRaw = { ...(inv.items_raw || {}) };
          delete cleanedRaw.rejection_meta;
          if (String(cleanedRaw.status || '').toLowerCase() === 'rejected') {
            cleanedRaw.status = nextStatus;
          }
          rowAnim.triggerEdit(inv.id, inv, {
            ...inv,
            status: nextStatus,
            items_raw: cleanedRaw,
          });
        });
      } catch (err) {
        console.error('Error restoring rejected invoice:', err);
      }
    });
  };

  const confirmMoveToRecycleBin = async () => {
    if (isReadOnly || !recycleDialog.invoice) return;
    const inv = recycleDialog.invoice;
    setRecycleDialog({ isOpen: false, invoice: null });

    verifyAction('Move Invoice to Recycle Bin', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await moveRejectedToRecycleBin({
            table: 'sales_invoices',
            record: inv,
            explicitCid: getActiveCompanyId()
          });
          rowAnim.triggerDelete(inv.id, filtered);
        });
      } catch (err) {
        console.error('Error moving invoice to recycle bin:', err);
      }
    });
  };

  const filtered = invoices.filter(i => {
    return i.invoice_number?.toLowerCase().includes(searchQuery.toLowerCase()) || i.customer_name?.toLowerCase().includes(searchQuery.toLowerCase());
  });

  return (
    <div className="space-y-10">
      <Modal isOpen={isModalOpen} onClose={() => { setIsModalOpen(false); setEditingInvoice(null); }} title={editingInvoice ? "Edit Sales Invoice" : "Generate Sales Invoice"} maxWidth="max-w-7xl">
        <SalesInvoiceForm
          initialData={editingInvoice}
          onSubmit={(inv, shouldPrint, isSaveAndNew) => {
            const targetEditing = editingInvoice;
            if (!isSaveAndNew) {
              setIsModalOpen(false);
              setEditingInvoice(null);
            }
            rowAnim.markMutationSuppress(1500);
            const normalized = normalizeBill({ ...inv, type: 'Sale' });
            if (normalized) {
              const grandTotal = Number(normalized.grand_total || 0);
              const totalPaid = normalized.status === 'Paid' ? grandTotal : Number(targetEditing?.totalPaid || 0);
              const outstanding = normalized.status === 'Paid' ? 0 : Math.max(0, grandTotal - totalPaid);
              const fullRow = { ...normalized, type: 'Sale', totalPaid, outstanding };
              if (targetEditing?.id) {
                const prevRow = invoices.find((r) => String(r.id) === String(targetEditing.id)) || targetEditing;
                rowAnim.triggerEdit(fullRow.id, prevRow, fullRow);
              } else {
                rowAnim.triggerAdd(fullRow);
              }
            }
            if (shouldPrint && inv) setPrintModalInvoice(inv);
          }}
          onCancel={() => { setIsModalOpen(false); setEditingInvoice(null); }}
        />
      </Modal>

      <ConfirmDialog isOpen={deleteDialog.isOpen} onClose={() => setDeleteDialog({ isOpen: false, invoice: null })} onConfirm={confirmReject} title="Reject Invoice" confirmLabel="Reject" message={`Reject invoice ${deleteDialog.invoice?.invoice_number}? It will remain in the list as Rejected, lock edits/printing/payments, and reverse stock quantities and linked receipts.`} />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, invoice: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Invoice"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore sale invoice ${restoreDialog.invoice?.invoice_number}? This will reverse the rejection, re-apply stock outward quantities, and restore linked receipt vouchers & cashbook entries.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, invoice: null })}
        onConfirm={confirmMoveToRecycleBin}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected invoice ${recycleDialog.invoice?.invoice_number} to the Recycle Bin? You can recover it later from Settings → Recycle Bin.`}
      />

      <RejectedEntryDetailsModal
        isOpen={!!detailsModalInvoice}
        onClose={() => setDetailsModalInvoice(null)}
        record={detailsModalInvoice}
        recordType="invoice"
      />

      <RejectedEntryHistoryModal
        isOpen={!!historyModalInvoice}
        onClose={() => setHistoryModalInvoice(null)}
        record={historyModalInvoice}
        recordType="invoice"
      />

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-center space-x-4">
          <div className="w-10 h-10 sm:w-12 sm:h-12 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl flex items-center justify-center shadow-sm shrink-0">
            <ReceiptText className="w-5 h-5 sm:w-6 sm:h-6 text-emerald-600 dark:text-emerald-400" />
          </div>
          <h1 
            style={{ fontFamily: 'Ubuntu', fontWeight: 'normal', lineHeight: '30px' }}
            className="text-xl sm:text-3xl font-normal text-slate-900 dark:text-white tracking-tight"
          >
            Sales Invoice Register
          </h1>
        </div>
        <div className="flex items-center">
          <button onClick={() => verifyAction('Create Sales Invoice', () => { setEditingInvoice(null); setIsModalOpen(true); })} className="bg-primary text-white px-6 sm:px-8 py-3 rounded-lg font-bold text-sm border border-primary hover:bg-primary-dark shadow-md transition-all active:scale-95 flex items-center justify-center w-full sm:w-auto cursor-pointer">
            <Plus className="w-4 h-4 sm:w-4.5 sm:h-4.5 mr-2" /> Generate Sales Invoice
          </button>
        </div>
      </div>

      <div className="space-y-6">
        <div className="relative">
          <Search className="absolute left-4 sm:left-5 top-1/2 -translate-y-1/2 text-slate-300 dark:text-slate-600 w-4 h-4 sm:w-5 sm:h-5" />
          <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search by Invoice Number or Customer Name..." className="w-full pl-12 sm:pl-14 pr-4 sm:pr-6 py-3 sm:py-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-base outline-none focus:border-slate-400 dark:focus:border-slate-600 shadow-sm transition-all text-slate-900 dark:text-slate-100" />
        </div>
        
        <div ref={rowAnim.wrapperRef} className="relative border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm bg-white dark:bg-slate-900 overflow-x-auto">
          {loading ? (
            <div className="py-40 flex flex-col items-center justify-center"><Loader2 className="w-10 h-10 animate-spin text-primary mb-4" /><p className="text-slate-400 dark:text-slate-500 font-bold uppercase tracking-widest text-[10px]">Loading Register...</p></div>
          ) : (
            <table ref={rowAnim.tableRef} className="w-full text-left text-sm border-collapse min-w-[800px]">
              <thead className={`bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 ${rowAnim.getTheadClassName()}`}>
                <tr className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-4 px-6 border-r border-slate-200 dark:border-slate-800">Invoice Date</th>
                  <th className="py-4 px-6 border-r border-slate-200 dark:border-slate-800">Invoice No</th>
                  <th className="py-4 px-6 border-r border-slate-200 dark:border-slate-800">Customer / Party Name</th>
                  <th className="py-4 px-6 border-r border-slate-200 dark:border-slate-800 text-right">Net Receivable</th>
                  <th className="py-4 px-6 border-r border-slate-200 dark:border-slate-800 text-center">Status</th>
                  <th className="py-4 px-6 text-center">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filtered.map((inv, idx) => {
                  const isSelected = selectedId === inv.id;
                  const c0 = rowAnim.getColRecord(inv, 0);
                  const c1 = rowAnim.getColRecord(inv, 1);
                  const c2 = rowAnim.getColRecord(inv, 2);
                  const c3 = rowAnim.getColRecord(inv, 3);
                  const c4 = rowAnim.getColRecord(inv, 4);
                  const isRejected = isRejectedRecord(c4);
                  return (
                    <tr 
                      key={inv.id} 
                      ref={(el) => rowAnim.registerRowRef(inv.id, el)}
                      onClick={() => setSelectedId(isSelected ? null : inv.id)}
                      className={`group transition-all duration-200 cursor-pointer ${
                        isRejected
                          ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                          : isSelected 
                          ? 'bg-blue-50/60 dark:bg-blue-950/30 text-slate-900 dark:text-white font-semibold shadow-2xs' 
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      } ${rowAnim.getRowClassName(inv.id, idx, isRejected)}`}
                    >
                      <td className={`py-4 px-6 border-r border-slate-100 dark:border-slate-800 font-mono text-sm font-medium ${
                        isRejected ? 'text-rose-600 dark:text-rose-400' : isSelected ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-slate-700 dark:text-slate-300'
                      } ${rowAnim.getColCellClass(inv.id, 0)}`}>{formatDate(c0.date)}</td>
                      <td className={`py-4 px-6 border-r border-slate-100 dark:border-slate-800 font-mono font-bold ${
                        isRejected ? 'text-rose-700 dark:text-rose-300' : isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-slate-900 dark:text-slate-100'
                      } ${rowAnim.getColCellClass(inv.id, 1)}`}>{c1.invoice_number}</td>
                      <td className={`py-4 px-6 border-r border-slate-100 dark:border-slate-800 font-bold truncate max-w-[300px] ${
                        isSelected ? 'text-slate-900 dark:text-white' : 'text-slate-900 dark:text-slate-100'
                      } ${rowAnim.getColCellClass(inv.id, 2)}`}>{c2.customer_name}</td>
                      <td className={`py-4 px-6 border-r border-slate-100 dark:border-slate-800 text-right font-mono font-bold text-base tabular-nums ${
                        isSelected ? 'text-slate-900 dark:text-white' : 'text-slate-900 dark:text-slate-100'
                      } ${rowAnim.getColCellClass(inv.id, 3)}`}>{formatCurrency(c3.grand_total)}</td>
                      <td className={`py-4 px-6 border-r border-slate-100 dark:border-slate-800 text-center whitespace-nowrap ${rowAnim.getColCellClass(inv.id, 4)}`}>
                        {isRejected ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
                            Rejected
                          </span>
                        ) : c4.status === 'Paid' ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-xs font-semibold border border-emerald-200/60 dark:border-emerald-900/40">
                            Paid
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
                            isRejected
                              ? buildRejectedActionMenuItems({
                                  isReadOnly,
                                  onViewDetails: () => setDetailsModalInvoice(inv),
                                  onViewHistory: () => setHistoryModalInvoice(inv),
                                  onRestoreRejection: () => setRestoreDialog({ isOpen: true, invoice: inv }),
                                  onMoveToRecycleBin: () => setRecycleDialog({ isOpen: true, invoice: inv })
                                })
                              : [
                                  {
                                    label: 'Settle Payment',
                                    icon: ArrowDownCircle,
                                    variant: 'success',
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      setSettlePayment({
                                        isOpen: true,
                                        partyName: inv.customer_name || inv.vendor_name || '',
                                        billId: inv.id,
                                        amount: Number(inv.outstanding ?? inv.grand_total ?? 0)
                                      });
                                    }
                                  },
                                  {
                                    label: 'Print Invoice',
                                    icon: Printer,
                                    onClick: () => {
                                      verifyAction('Print Invoice', () => setPrintModalInvoice(inv));
                                    }
                                  },
                                  {
                                    label: 'Edit Invoice',
                                    icon: Edit,
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      setEditingInvoice(inv);
                                      setIsModalOpen(true);
                                    }
                                  },
                                  {
                                    label: 'Reject Invoice',
                                    icon: XCircle,
                                    variant: 'danger',
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      verifyAction('Reject Invoice', () => setDeleteDialog({ isOpen: true, invoice: inv }));
                                    }
                                  }
                                ]
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && <tr><td colSpan={6} className="py-40 text-center"><ReceiptText className="w-16 h-16 text-slate-100 dark:text-slate-800 mx-auto mb-4" /><p className="text-slate-300 dark:text-slate-700 italic font-medium">No sales invoices found.</p></td></tr>}
              </tbody>
            </table>
          )}
          <TableAnimationOverlay
            wrapperRef={rowAnim.wrapperRef}
            tableRef={rowAnim.tableRef}
            rowRefs={rowAnim.rowRefs}
            animMap={rowAnim.animMap}
          />
        </div>
      </div>

      <InvoicePrintModal 
        isOpen={!!printModalInvoice} 
        onClose={() => setPrintModalInvoice(null)} 
        invoice={printModalInvoice} 
      />

      {settlePayment?.isOpen && (
        <PaymentVoucherModal
          isOpen={settlePayment.isOpen}
          onClose={() => setSettlePayment(null)}
          initialType="Receipt"
          initialPartyName={settlePayment.partyName}
          initialBillId={settlePayment.billId}
          initialAmount={settlePayment.amount}
          onSuccess={(result) => {
            const targetId = settlePayment.billId;
            setSettlePayment(null);
            rowAnim.markMutationSuppress(2300);
            const affectedIds = (result?.linkedBillIds && result.linkedBillIds.length > 0)
              ? result.linkedBillIds
              : [targetId];
            affectedIds.forEach((bid) => {
              const row = invoices.find((r) => String(r.id) === String(bid));
              if (!row) return;
              const info = result?.updatedStatuses?.[bid];
              const nextStatus = info?.status || 'Paid';
              const nextPaid = info?.totalPaid ?? Number(row.grand_total || 0);
              const nextOut = info?.outstanding ?? 0;
              if (nextStatus === 'Paid') {
                rowAnim.triggerSettle(bid, { status: 'Paid', totalPaid: nextPaid, outstanding: nextOut });
              } else {
                rowAnim.triggerEdit(bid, row, { ...row, status: nextStatus, totalPaid: nextPaid, outstanding: nextOut });
              }
            });
          }}
        />
      )}
    </div>
  );
};

export default Invoices;
