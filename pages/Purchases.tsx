import React, { useState, useEffect } from 'react';
import { Search, Edit, XCircle, Filter, ChevronDown, Loader2, ReceiptText, Plus, CheckCircle2, Clock, ArrowUpCircle } from 'lucide-react';
import { formatCurrency, formatDate, getActiveCompanyId, normalizeBill, isRejectedRecord, getLinkedPaymentStatus, sortTransactionsNewestFirst } from '../utils/helpers';
import { rejectPurchaseBill, restoreRejectedPurchaseBill, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import BillForm from '../components/BillForm';
import ConfirmDialog from '../components/ConfirmDialog';
import PageHeader from '../components/PageHeader';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { useLicense } from '../context/LicenseContext';
import { PaymentVoucherModal } from '../components/PaymentVoucherModal';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

const Purchases = () => {
  const { verifyAction } = useSecurityDemo();
  const { isReadOnly } = useLicense();
  const [bills, setBills] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('All');
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [settlePayment, setSettlePayment] = useState<{
    isOpen: boolean;
    partyName: string;
    billId: string;
    amount: number;
  } | null>(null);
  
  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; bill: any | null }>({
    isOpen: false,
    bill: null
  });
  const [restoreDialog, setRestoreDialog] = useState<{ isOpen: boolean; bill: any | null }>({
    isOpen: false,
    bill: null
  });
  const [recycleDialog, setRecycleDialog] = useState<{ isOpen: boolean; bill: any | null }>({
    isOpen: false,
    bill: null
  });
  const [detailsModalBill, setDetailsModalBill] = useState<any | null>(null);
  const [historyModalBill, setHistoryModalBill] = useState<any | null>(null);

  const modalBusyRef = React.useRef(false);
  modalBusyRef.current = isModalOpen || Boolean(settlePayment?.isOpen);

  const loadDataRef = React.useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<any>({
    setItems: setBills,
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
      const { data, error } = await supabase
        .from('purchase_bills')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('created_at', { ascending: false })
        .order('date', { ascending: false });

      if (error) throw error;

      const normalized = (data || []).map((b: any) => {
        const norm = normalizeBill(b);
        return norm ? { ...norm, type: 'Purchase' } : null;
      }).filter(Boolean) as any[];
      const paymentVouchers = normalized.filter((b: any) => b?.items_raw?.is_payment_voucher === true && !isRejectedRecord(b));
      const actualBills = normalized.filter((b: any) => b && !b.items_raw?.is_payment_voucher);

      const computedBills = actualBills.map((bill: any) => {
        const paymentStatus = getLinkedPaymentStatus(bill, paymentVouchers);
        return {
          ...bill,
          totalPaid: paymentStatus.totalPaid,
          outstanding: paymentStatus.outstanding,
          status: paymentStatus.status,
          type: 'Purchase'
        };
      });

      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setBills(sortTransactionsNewestFirst(computedBills));
    } catch (err: any) {
      console.error("Error loading purchases:", err.message || err);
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
    if (!deleteDialog.bill) return;
    const bill = deleteDialog.bill;
    setDeleteDialog({ isOpen: false, bill: null });
    if (isRejectedRecord(bill)) return;

    verifyAction('Reject Purchase Bill', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await rejectPurchaseBill(bill, getActiveCompanyId());
          rowAnim.triggerReject(bill.id, {
            status: 'Rejected',
            items_raw: {
              ...(bill.items_raw || {}),
              status: 'Rejected',
              rejection_meta: {
                ...(bill.items_raw?.rejection_meta || {}),
                rejectedAt: new Date().toISOString(),
                previousStatus: bill.status || 'Pending',
              },
            },
          });
        });
      } catch (err: any) {
        alert('Error rejecting: ' + (err?.message || err));
      }
    });
  };

  const confirmRestoreRejection = async () => {
    if (isReadOnly || !restoreDialog.bill) return;
    const bill = restoreDialog.bill;
    setRestoreDialog({ isOpen: false, bill: null });

    verifyAction('Restore Rejected Purchase Bill', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await restoreRejectedPurchaseBill(bill, getActiveCompanyId());
          const prevStatus = bill.items_raw?.rejection_meta?.previousStatus;
          const nextStatus = prevStatus && prevStatus !== 'Rejected' ? prevStatus : 'Pending';
          const cleanedRaw = { ...(bill.items_raw || {}) };
          delete cleanedRaw.rejection_meta;
          if (String(cleanedRaw.status || '').toLowerCase() === 'rejected') {
            cleanedRaw.status = nextStatus;
          }
          rowAnim.triggerEdit(bill.id, bill, {
            ...bill,
            status: nextStatus,
            items_raw: cleanedRaw,
          });
        });
      } catch (err: any) {
        alert('Error restoring rejection: ' + (err?.message || err));
      }
    });
  };

  const confirmMoveToRecycleBin = async () => {
    if (isReadOnly || !recycleDialog.bill) return;
    const bill = recycleDialog.bill;
    setRecycleDialog({ isOpen: false, bill: null });

    verifyAction('Move Purchase Bill to Recycle Bin', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await moveRejectedToRecycleBin({
            table: 'purchase_bills',
            record: bill,
            explicitCid: getActiveCompanyId()
          });
          rowAnim.triggerDelete(bill.id, filtered);
        });
      } catch (err: any) {
        alert('Error moving to recycle bin: ' + (err?.message || err));
      }
    });
  };

  const filtered = bills.filter(b => {
    const matchesStatus = statusFilter === 'All' ? true : b.status === statusFilter;
    const matchesSearch = b.bill_number?.toLowerCase().includes(searchQuery.toLowerCase()) || 
                          b.vendor_name?.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  return (
    <div className="space-y-6">
      <Modal isOpen={isModalOpen} onClose={() => { setIsModalOpen(false); setEditingBill(null); }} title={editingBill ? "Edit Purchase Bill" : "New Purchase Bill"} maxWidth="max-w-7xl">
        <BillForm
          initialData={editingBill}
          onSubmit={(savedBill, _shouldPrint, isSaveAndNew) => {
            const targetEditing = editingBill;
            if (!isSaveAndNew) {
              setIsModalOpen(false);
              setEditingBill(null);
            }
            rowAnim.markMutationSuppress(1500);
            const normalized = normalizeBill({ ...savedBill, type: 'Purchase' });
            if (normalized) {
              const grandTotal = Number(normalized.grand_total || 0);
              const totalPaid = normalized.status === 'Paid' ? grandTotal : Number(targetEditing?.totalPaid || 0);
              const outstanding = normalized.status === 'Paid' ? 0 : Math.max(0, grandTotal - totalPaid);
              const fullRow = { ...normalized, type: 'Purchase', totalPaid, outstanding };
              if (targetEditing?.id) {
                const prevRow = bills.find((r) => String(r.id) === String(targetEditing.id)) || targetEditing;
                rowAnim.triggerEdit(fullRow.id, prevRow, fullRow);
              } else {
                rowAnim.triggerAdd(fullRow);
              }
            }
          }}
          onCancel={() => { setIsModalOpen(false); setEditingBill(null); }}
        />
      </Modal>

      <ConfirmDialog 
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, bill: null })}
        onConfirm={confirmReject}
        title="Reject Purchase Bill"
        confirmLabel="Reject"
        message={`Reject purchase entry ${deleteDialog.bill?.bill_number}? It will remain in the list as Rejected, lock edits/payments, reverse stock quantities & linked payments, and reject any linked Purchase Order.`}
      />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, bill: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Purchase Bill"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore purchase entry ${restoreDialog.bill?.bill_number}? This will reverse the rejection, re-apply stock inward quantities, and restore linked payment vouchers, cashbook entries, and any connected Purchase Order.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, bill: null })}
        onConfirm={confirmMoveToRecycleBin}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected purchase bill ${recycleDialog.bill?.bill_number} to the Recycle Bin? You can recover it later from Settings → Recycle Bin.`}
      />

      <RejectedEntryDetailsModal
        isOpen={!!detailsModalBill}
        onClose={() => setDetailsModalBill(null)}
        record={detailsModalBill}
        recordType="bill"
      />

      <RejectedEntryHistoryModal
        isOpen={!!historyModalBill}
        onClose={() => setHistoryModalBill(null)}
        record={historyModalBill}
        recordType="bill"
      />

      <PageHeader
        icon={ReceiptText}
        iconColor="text-violet-600 dark:text-violet-400"
        title="Purchase Register"
        subtitle="Manage and track all vendor purchase invoices and bills"
        actions={
          <button
            onClick={() => verifyAction('Create Purchase Bill', () => { setEditingBill(null); setIsModalOpen(true); })}
            className="w-full sm:w-auto bg-primary text-white px-5 py-2.5 rounded-md font-medium text-sm hover:bg-primary-dark flex items-center justify-center shadow-sm cursor-pointer"
          >
            <Plus className="w-4 h-4 mr-2" /> New Purchase
          </button>
        }
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden p-4 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="relative w-full md:max-w-xs shrink-0">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input 
              type="text" 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search bill or vendor..." 
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>

          <div className="relative">
            <button 
              onClick={() => setIsMenuOpen(!isMenuOpen)}
              className="flex items-center space-x-2 px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/50 cursor-pointer"
            >
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <span>Status: {statusFilter}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>
            {isMenuOpen && (
              <div className="absolute top-full right-0 mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg z-50 py-1 min-w-[130px]">
                {['All', 'Paid', 'Pending', 'Rejected'].map(opt => (
                  <button 
                    key={opt} 
                    onClick={() => { setStatusFilter(opt); setIsMenuOpen(false); }} 
                    className={`w-full text-left px-4 py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-700/50 ${statusFilter === opt ? 'bg-primary/10 text-primary font-bold' : 'text-slate-600 dark:text-slate-300'}`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Gross Purchase</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                {formatCurrency(filtered.filter(b => b.status !== 'Rejected').reduce((acc, b) => acc + Number(b.grand_total || 0), 0))}
              </p>
            </div>
            <SectionIcon icon={ReceiptText} className="text-indigo-600 dark:text-indigo-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[800px]">
              <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6">Date</th>
                  <th className="py-3.5 px-6">Bill No</th>
                  <th className="py-3.5 px-6">Vendor Name</th>
                  <th className="py-3.5 px-6 text-right">Taxable</th>
                  <th className="py-3.5 px-6 text-right">Grand Total</th>
                  <th className="py-3.5 px-6 text-center">Status</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((b, idx) => {
                  const c0 = rowAnim.getColRecord(b, 0);
                  const c1 = rowAnim.getColRecord(b, 1);
                  const c2 = rowAnim.getColRecord(b, 2);
                  const c3 = rowAnim.getColRecord(b, 3);
                  const c4 = rowAnim.getColRecord(b, 4);
                  const c5 = rowAnim.getColRecord(b, 5);
                  const isRejected = c5.status === 'Rejected' || isRejectedRecord(c5);
                  return (
                  <tr
                    key={b.id}
                    ref={(el) => rowAnim.registerRowRef(b.id, el)}
                    className={`border-b border-slate-100 dark:border-slate-800/80 transition-colors ${
                      isRejected
                        ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    } ${rowAnim.getRowClassName(b.id, idx, isRejected)}`}
                  >
                    <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(b.id, 0)}`}>{formatDate(c0.date)}</td>
                    <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(b.id, 1)}`}>{c1.bill_number}</td>
                    <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white capitalize text-sm ${rowAnim.getColCellClass(b.id, 2)}`}>{c2.vendor_name}</td>
                    <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(b.id, 3)}`}>{formatCurrency(c3.total_without_gst)}</td>
                    <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(b.id, 4)}`}>{formatCurrency(c4.grand_total)}</td>
                    <td className={`py-4 px-6 text-center whitespace-nowrap ${rowAnim.getColCellClass(b.id, 5)}`}>
                      {isRejected ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
                          <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                          Rejected
                        </span>
                      ) : c5.status === 'Paid' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-xs font-semibold border border-emerald-200/60 dark:border-emerald-900/40">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          Paid
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 text-xs font-semibold border border-amber-200/60 dark:border-amber-900/40">
                          <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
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
                                onViewDetails: () => setDetailsModalBill(b),
                                onViewHistory: () => setHistoryModalBill(b),
                                onRestoreRejection: () => setRestoreDialog({ isOpen: true, bill: b }),
                                onMoveToRecycleBin: () => setRecycleDialog({ isOpen: true, bill: b })
                              })
                            : [
                                {
                                  label: 'Settle Payment',
                                  icon: ArrowUpCircle,
                                  variant: 'success',
                                  disabled: isReadOnly,
                                  onClick: () => {
                                    setSettlePayment({
                                      isOpen: true,
                                      partyName: b.vendor_name || b.customer_name || '',
                                      billId: b.id,
                                      amount: Number(b.outstanding ?? b.grand_total ?? 0)
                                    });
                                  }
                                },
                                {
                                  label: 'Edit Bill',
                                  icon: Edit,
                                  disabled: isReadOnly,
                                  onClick: () => {
                                    setEditingBill(b);
                                    setIsModalOpen(true);
                                  }
                                },
                                {
                                  label: 'Reject Bill',
                                  icon: XCircle,
                                  variant: 'danger',
                                  disabled: isReadOnly,
                                  onClick: () => {
                                    setDeleteDialog({ isOpen: true, bill: b });
                                  }
                                }
                              ]
                        }
                      />
                    </td>
                  </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan={7} className="py-16 text-center text-slate-400 italic">No purchase entries found matching filters.</td></tr>
                )}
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

      {settlePayment?.isOpen && (
        <PaymentVoucherModal
          isOpen={settlePayment.isOpen}
          onClose={() => setSettlePayment(null)}
          initialType="Payment"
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
              const row = bills.find((r) => String(r.id) === String(bid));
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

export default Purchases;