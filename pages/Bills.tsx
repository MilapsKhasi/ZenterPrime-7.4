
import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Loader2, Edit, XCircle, Plus, ReceiptText, Lock, ArrowUpCircle } from 'lucide-react';
import { formatDate, formatCurrency, getActiveCompanyId, normalizeBill, isRejectedRecord, getLinkedPaymentStatus, sortTransactionsNewestFirst } from '../utils/helpers';
import { rejectPurchaseBill, restoreRejectedPurchaseBill, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import BillForm from '../components/BillForm';
import ConfirmDialog from '../components/ConfirmDialog';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import ExportModal from '../components/ExportModal';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/PageHeader';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { PaymentVoucherModal } from '../components/PaymentVoucherModal';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

const Bills = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [bills, setBills] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [settlePayment, setSettlePayment] = useState<{
    isOpen: boolean;
    partyName: string;
    billId: string;
    amount: number;
  } | null>(null);
  const [dateRange, setDateRange] = useState<{ startDate: string | null, endDate: string | null }>({ startDate: null, endDate: null });

  useEffect(() => {
    if (location.state?.highlightedId || location.state?.searchKey || location.state?.selectedItem) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const targetNo = location.state.selectedItem?.bill_number;
      if (targetNo) {
        setSearchQuery(targetNo);
      } else if (location.state.searchKey) {
        setSearchQuery(location.state.searchKey);
      }
      if (targetId) {
        setHighlightedId(targetId);
      }
    }
  }, [location.state]);

  // Automatically open the target bill modal when loaded (never for rejected entries)
  useEffect(() => {
    if (!loading && bills.length > 0 && (location.state?.highlightedId || location.state?.selectedItem?.id)) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const found = bills.find(b => b.id === targetId);
      if (found) {
        if (!isRejectedRecord(found)) {
          setEditingBill(found);
          setIsModalOpen(true);
        }
      } else if (location.state.selectedItem) {
        const normalized = normalizeBill(location.state.selectedItem);
        if (normalized && !isRejectedRecord(normalized)) {
          setEditingBill(normalized);
          setIsModalOpen(true);
        }
      }
    }
  }, [loading, bills, location.state]);
  
  const [headerFocusIdx, setHeaderFocusIdx] = useState<number | null>(0); 
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const [lastShiftNTime, setLastShiftNTime] = useState(0);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateFilterRef = useRef<DateFilterHandle>(null);
  const newEntryBtnRef = useRef<HTMLButtonElement>(null);
  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen || Boolean(settlePayment?.isOpen);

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

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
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

      const allRows = (data || [])
        .map((b: any) => {
          const norm = normalizeBill(b);
          return norm ? { ...norm, type: 'Purchase' } : null;
        })
        .filter(Boolean) as any[];

      const activePaymentVouchers = allRows.filter(
        (row: any) => !isRejectedRecord(row) && row.items_raw?.is_payment_voucher === true
      );

      const dateFilteredBills = allRows.filter((b: any) => {
        if (b.items_raw?.is_payment_voucher) return false;
        if (dateRange.startDate && dateRange.endDate) {
          return b.date >= dateRange.startDate && b.date <= dateRange.endDate;
        }
        return true;
      });

      const computedBills = dateFilteredBills.map((bill: any) => {
        const paymentStatus = getLinkedPaymentStatus(bill, activePaymentVouchers);
        return {
          ...bill,
          totalPaid: paymentStatus.totalPaid,
          outstanding: paymentStatus.outstanding,
          status: paymentStatus.status
        };
      });

      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setBills(sortTransactionsNewestFirst(computedBills));
    } catch (err: any) {
      console.error("Error loading bills:", err.message || err);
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

  useEffect(() => {
    if (headerFocusIdx === 0) dateFilterRef.current?.focusYear();
    if (headerFocusIdx === 1) dateFilterRef.current?.focusMonth();
    if (headerFocusIdx === 2) newEntryBtnRef.current?.focus();
  }, [headerFocusIdx]);

  useEffect(() => {
    const handleKeys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteDialog.isOpen) {
          e.preventDefault();
          setDeleteDialog({ isOpen: false, bill: null });
        } else if (isExportModalOpen) {
          e.preventDefault();
          setIsExportModalOpen(false);
        } else if (selectedRowIdx !== null) {
          setSelectedRowIdx(null);
        }
        return;
      }

      const activeEl = document.activeElement;
      const isFocusedInInput = (activeEl?.tagName === 'INPUT' || activeEl?.tagName === 'TEXTAREA' || activeEl?.tagName === 'SELECT') && activeEl !== searchInputRef.current;
      if (isFocusedInInput || isModalOpen || isExportModalOpen) return;

      if (selectedRowIdx !== null) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedRowIdx(prev => Math.min((prev || 0) + 1, filtered.length - 1));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedRowIdx(prev => Math.max((prev || 0) - 1, 0));
        }
      }

      if (e.shiftKey) {
        if (e.key === 'N' || e.key === 'n') setLastShiftNTime(Date.now());
        if ((e.key === 'P' || e.key === 'p') && (Date.now() - lastShiftNTime < 1000)) {
            e.preventDefault(); setEditingBill(null); setIsModalOpen(true); setLastShiftNTime(0); return;
        }

        if (e.key === 'X' || e.key === 'x') {
            e.preventDefault(); setIsExportModalOpen(true); return;
        }

        if (e.key === 'ArrowRight') {
            e.preventDefault(); setHeaderFocusIdx(prev => (prev === null ? 0 : (prev + 1) % 3)); setSelectedRowIdx(null);
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault(); setHeaderFocusIdx(prev => (prev === null ? 2 : (prev - 1 + 3) % 3)); setSelectedRowIdx(null);
        }

        if (e.key === 'Enter') {
            e.preventDefault();
            if (activeEl !== searchInputRef.current) {
                searchInputRef.current?.focus();
                setSelectedRowIdx(null); setHeaderFocusIdx(null);
            } else {
                if (filtered.length > 0) {
                    setSelectedRowIdx(0); searchInputRef.current?.blur();
                }
            }
        }

        if (selectedRowIdx !== null && filtered[selectedRowIdx]) {
            if (e.key === 'E' || e.key === 'e') {
                e.preventDefault();
                if (!isRejectedRecord(filtered[selectedRowIdx]) && !isReadOnly) {
                  setEditingBill(filtered[selectedRowIdx]);
                  setIsModalOpen(true);
                }
            } else if (e.key === 'D' || e.key === 'd') {
                e.preventDefault();
                const targetBill = filtered[selectedRowIdx];
                if (isRejectedRecord(targetBill) || isReadOnly) return;
                if (!deleteDialog.isOpen) setDeleteDialog({ isOpen: true, bill: targetBill });
                else confirmReject();
            }
        }
      }
    };

    window.addEventListener('keydown', handleKeys);
    return () => window.removeEventListener('keydown', handleKeys);
  }, [bills, selectedRowIdx, headerFocusIdx, isModalOpen, isExportModalOpen, deleteDialog, lastShiftNTime, isReadOnly]);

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
      } catch (err) {
        console.error('Error rejecting purchase bill:', err);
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
      } catch (err) {
        console.error('Error restoring rejected purchase bill:', err);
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
      } catch (err) {
        console.error('Error moving purchase bill to recycle bin:', err);
      }
    });
  };

  const filtered = bills.filter(b => {
    const search = searchQuery.toLowerCase();
    return b.bill_number?.toLowerCase().includes(search) || b.vendor_name?.toLowerCase().includes(search);
  });

  const totalPurchase = filtered.filter(b => !isRejectedRecord(b)).reduce((acc, b) => acc + Number(b.grand_total || 0), 0);

  return (
    <div className="space-y-6">
      <Modal isOpen={isModalOpen} onClose={() => { setIsModalOpen(false); setEditingBill(null); }} title={editingBill ? "Edit Purchase Bill" : "Register Purchase Bill"} maxWidth="max-w-7xl">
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

      <ExportModal isOpen={isExportModalOpen} onClose={() => setIsExportModalOpen(false)} onExport={() => {}} reportName="Purchase Bills Ledger" />

      <ConfirmDialog isOpen={deleteDialog.isOpen} onClose={() => setDeleteDialog({ isOpen: false, bill: null })} onConfirm={confirmReject} title="Reject Purchase Bill" confirmLabel="Reject" message={`Reject purchase bill ${deleteDialog.bill?.bill_number}? It will remain in the list as Rejected, lock edits/payments, reverse stock quantities & linked payments, and reject any linked Purchase Order. (Press Shift + D again to confirm)`} />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, bill: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Purchase Bill"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore purchase bill ${restoreDialog.bill?.bill_number}? This will reverse the rejection, re-apply stock inward quantities, and restore linked payment vouchers, cashbook entries, and any connected Purchase Order.`}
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
        title="Purchase Bills Ledger"
        subtitle="Register purchase invoices, track vendor liabilities, and manage stock receipts"
        actions={
          <button
            ref={newEntryBtnRef}
            disabled={isReadOnly}
            onClick={() => {
              if (!isReadOnly) {
                verifyAction('Create Purchase Bill', () => {
                  setEditingBill(null);
                  setIsModalOpen(true);
                });
              }
            }}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Entry'}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Entry
          </button>
        }
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden p-4 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="relative w-full md:max-w-xs shrink-0">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input 
              ref={searchInputRef}
              type="text" 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search bill or vendor..." 
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
          <DateFilter ref={dateFilterRef} onFilterChange={setDateRange} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Purchase</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                {formatCurrency(totalPurchase)}
              </p>
            </div>
            <SectionIcon icon={ReceiptText} className="text-indigo-600 dark:text-indigo-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState 
            title="No Purchase Bills Found" 
            message="Keep track of your supply chain by registering your first purchase invoice today!" 
            actionLabel="New Purchase Entry" 
            onAction={() => { setEditingBill(null); setIsModalOpen(true); }} 
          />
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[800px]">
               <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6">Date</th>
                  <th className="py-3.5 px-6">Bill No</th>
                  <th className="py-3.5 px-6">Vendor</th>
                  <th className="py-3.5 px-6 text-right">Without GST</th>
                  <th className="py-3.5 px-6 text-right">GST</th>
                  <th className="py-3.5 px-6 text-right">With GST</th>
                  <th className="py-3.5 px-6 text-center">Status</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((b, i) => {
                  const isHighlighted = b.id === highlightedId;
                  const c1 = rowAnim.getColRecord(b, 1);
                  const c2 = rowAnim.getColRecord(b, 2);
                  const c3 = rowAnim.getColRecord(b, 3);
                  const c4 = rowAnim.getColRecord(b, 4);
                  const c5 = rowAnim.getColRecord(b, 5);
                  const c6 = rowAnim.getColRecord(b, 6);
                  const c7 = rowAnim.getColRecord(b, 7);
                  const isRejected = c7.status === 'Rejected' || isRejectedRecord(c7);
                  const isPaid = !isRejected && c7.status === 'Paid';
                  return (
                    <tr 
                      key={b.id} 
                      ref={(el) => {
                        rowAnim.registerRowRef(b.id, el);
                        if (el && isHighlighted) {
                          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }}
                      className={`border-b border-slate-100 dark:border-slate-800/80 transition-colors cursor-pointer ${
                        isRejected
                          ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                          : isHighlighted || selectedRowIdx === i
                          ? 'bg-blue-50/60 dark:bg-blue-950/30 text-slate-900 dark:text-white font-semibold'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      } ${rowAnim.getRowClassName(b.id, i, isRejected)}`}
                      onClick={() => { setSelectedRowIdx(i); setHighlightedId(b.id); }}
                    >
                      <td className={`py-4 px-6 text-center font-mono text-xs border-r border-slate-100 dark:border-slate-800 ${
                        isRejected
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : isHighlighted || selectedRowIdx === i
                          ? 'text-blue-600 dark:text-blue-400 font-bold bg-blue-100/50 dark:bg-blue-900/40'
                          : 'text-slate-400'
                      }`}>{rowAnim.getDisplaySr(i)}</td>
                      <td className={`py-4 px-6 font-mono text-sm ${rowAnim.getColCellClass(b.id, 1)}`}>{formatDate(c1.date)}</td>
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(b.id, 2)}`}>{c2.bill_number || c2.invoice_number || '-'}</td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white capitalize text-sm ${rowAnim.getColCellClass(b.id, 3)}`}>{c3.vendor_name || c3.customer_name || '-'}</td>
                      <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(b.id, 4)}`}>{formatCurrency(c4.total_without_gst)}</td>
                      <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(b.id, 5)}`}>{formatCurrency(c5.total_gst)}</td>
                      <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(b.id, 6)}`}>{formatCurrency(c6.grand_total)}</td>
                      <td className={`py-4 px-6 text-center whitespace-nowrap ${rowAnim.getColCellClass(b.id, 7)}`}>
                        {isRejected ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
                            Rejected
                          </span>
                        ) : isPaid ? (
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
                                      verifyAction('Reject Bill', () => setDeleteDialog({ isOpen: true, bill: b }));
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

export default Bills;
