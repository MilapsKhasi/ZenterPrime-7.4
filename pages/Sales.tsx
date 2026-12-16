
import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Loader2, Edit, XCircle, Plus, Printer, FileText, Lock, ArrowDownCircle, Palette } from 'lucide-react';
import { formatDate, formatCurrency, getActiveCompanyId, normalizeBill, syncInvoiceItemsToItemsTable, isRejectedRecord, getLinkedPaymentStatus, sortTransactionsNewestFirst } from '../utils/helpers';
import { rejectSalesInvoice, restoreRejectedSalesInvoice, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import SalesInvoiceForm from '../components/SalesInvoiceForm';
import ConfirmDialog from '../components/ConfirmDialog';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/PageHeader';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { InvoicePrintModal } from '../components/InvoicePrintModal';
import { InvoiceThemeCustomizerModal } from '../components/InvoiceThemeCustomizerModal';
import { PaymentVoucherModal } from '../components/PaymentVoucherModal';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

const Sales = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<any | null>(null);
  const [printModalInvoice, setPrintModalInvoice] = useState<any | null>(null);
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [settlePayment, setSettlePayment] = useState<{
    isOpen: boolean;
    partyName: string;
    billId: string;
    amount: number;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState<{ startDate: string | null, endDate: string | null }>({ startDate: null, endDate: null });

  useEffect(() => {
    if (location.state?.highlightedId || location.state?.searchKey || location.state?.selectedItem) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const targetNo = location.state.selectedItem?.invoice_number || location.state.selectedItem?.bill_number;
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

  // Automatically open the target invoice modal when loaded (never for rejected entries)
  useEffect(() => {
    if (!loading && invoices.length > 0 && (location.state?.highlightedId || location.state?.selectedItem?.id)) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const found = invoices.find(inv => inv.id === targetId);
      if (found) {
        if (!isRejectedRecord(found)) {
          setEditingInvoice(found);
          setIsModalOpen(true);
        }
      } else if (location.state.selectedItem) {
        const normalized = normalizeBill(location.state.selectedItem);
        if (normalized && !isRejectedRecord(normalized)) {
          setEditingInvoice(normalized);
          setIsModalOpen(true);
        }
      }
    }
  }, [loading, invoices, location.state]);
  
  const [headerFocusIdx, setHeaderFocusIdx] = useState<number | null>(0); 
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const [lastShiftNTime, setLastShiftNTime] = useState<number>(0);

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

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateFilterRef = useRef<DateFilterHandle>(null);
  const newSaleBtnRef = useRef<HTMLButtonElement>(null);
  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen || Boolean(settlePayment?.isOpen);

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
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
      const { data, error } = await supabase
        .from('sales_invoices')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('created_at', { ascending: false })
        .order('date', { ascending: false });

      if (error) throw error;

      const allRows = (data || []).map((row: any) => {
        const norm = normalizeBill(row);
        return norm ? { ...norm, type: 'Sale' } : null;
      }).filter(Boolean) as any[];

      const activePaymentVouchers = allRows.filter(
        (row: any) => !isRejectedRecord(row) && row.items_raw?.is_payment_voucher === true
      );

      const dateFilteredInvoices = allRows.filter((b: any) => {
        if (b.items_raw?.is_payment_voucher) return false;
        if (dateRange.startDate && dateRange.endDate) {
          return b.date >= dateRange.startDate && b.date <= dateRange.endDate;
        }
        return true;
      });

      const computedInvoices = dateFilteredInvoices.map((inv: any) => {
        const paymentStatus = getLinkedPaymentStatus(inv, activePaymentVouchers);
        return {
          ...inv,
          totalPaid: paymentStatus.totalPaid,
          outstanding: paymentStatus.outstanding,
          status: paymentStatus.status
        };
      });

      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setInvoices(sortTransactionsNewestFirst(computedInvoices));

      // Sync items from sales_invoices into the stock_items table once per invoice
      syncInvoiceItemsToItemsTable(data || [], cid).catch(err => {
        console.warn('Failed to sync invoice items to stock_items:', err);
      });
    } catch (err: any) {
      console.error("Error loading sales:", err.message || err);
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

  const filtered = invoices.filter(i => {
    const search = searchQuery.toLowerCase();
    return i.invoice_number?.toLowerCase().includes(search) || i.customer_name?.toLowerCase().includes(search);
  });

  useEffect(() => {
    if (headerFocusIdx === 0) dateFilterRef.current?.focusYear();
    if (headerFocusIdx === 1) dateFilterRef.current?.focusMonth();
    if (headerFocusIdx === 2) newSaleBtnRef.current?.focus();
  }, [headerFocusIdx]);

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
        console.error('Error rejecting sales invoice:', err);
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
        console.error('Error moving rejected invoice to recycle bin:', err);
      }
    });
  };

  useEffect(() => {
    const handleKeys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteDialog.isOpen) {
          e.preventDefault();
          setDeleteDialog({ isOpen: false, invoice: null });
        } else if (selectedRowIdx !== null) {
          setSelectedRowIdx(null);
        }
        return;
      }

      const activeEl = document.activeElement;
      const isFocusedInInput = (activeEl?.tagName === 'INPUT' || activeEl?.tagName === 'TEXTAREA' || activeEl?.tagName === 'SELECT') && activeEl !== searchInputRef.current;
      if (isFocusedInInput || isModalOpen) return;

      if (selectedRowIdx !== null) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedRowIdx(prev => (prev === null ? 0 : Math.min(prev + 1, filtered.length - 1)));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedRowIdx(prev => (prev === null ? 0 : Math.max(prev - 1, 0)));
        }
      }

      if (e.shiftKey) {
        if (e.key === 'N' || e.key === 'n') {
          setLastShiftNTime(Date.now());
        }
        if ((e.key === 'S' || e.key === 's') && (Date.now() - lastShiftNTime < 1000)) {
          e.preventDefault();
          setEditingInvoice(null);
          setIsModalOpen(true);
          setLastShiftNTime(0);
          return;
        }

        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setHeaderFocusIdx(prev => (prev === null ? 0 : (prev + 1) % 3));
          setSelectedRowIdx(null);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setHeaderFocusIdx(prev => (prev === null ? 2 : (prev - 1 + 3) % 3));
          setSelectedRowIdx(null);
        } 
        else if (e.key === 'Enter') {
          e.preventDefault();
          if (activeEl !== searchInputRef.current) {
            searchInputRef.current?.focus();
            setSelectedRowIdx(null);
            setHeaderFocusIdx(null);
          } else {
            if (filtered.length > 0) {
              setSelectedRowIdx(0);
              searchInputRef.current?.blur();
            }
          }
        } 
        else if (e.key === 'E' || e.key === 'e') {
          if (selectedRowIdx !== null && filtered[selectedRowIdx]) {
            e.preventDefault();
            if (!isRejectedRecord(filtered[selectedRowIdx]) && !isReadOnly) {
              setEditingInvoice(filtered[selectedRowIdx]);
              setIsModalOpen(true);
            }
          }
        } 
        else if (e.key === 'D' || e.key === 'd') {
          if (selectedRowIdx !== null && filtered[selectedRowIdx]) {
            e.preventDefault();
            const inv = filtered[selectedRowIdx];
            if (isRejectedRecord(inv) || isReadOnly) return;
            if (!deleteDialog.isOpen) {
              setDeleteDialog({ isOpen: true, invoice: inv });
            } else {
              confirmReject();
            }
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeys);
    return () => window.removeEventListener('keydown', handleKeys);
  }, [filtered, selectedRowIdx, deleteDialog, headerFocusIdx, isModalOpen, lastShiftNTime, isReadOnly]);

  return (
    <div className="space-y-6">
      <Modal isOpen={isModalOpen} onClose={() => { setIsModalOpen(false); setEditingInvoice(null); }} title={editingInvoice ? "Update Sale Invoice" : "Generate Sale Invoice"} maxWidth="max-w-7xl">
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

      <ConfirmDialog 
        isOpen={deleteDialog.isOpen} 
        onClose={() => setDeleteDialog({ isOpen: false, invoice: null })} 
        onConfirm={confirmReject} 
        title="Reject Invoice" 
        confirmLabel="Reject"
        message={`Reject sale invoice ${deleteDialog.invoice?.invoice_number}? It will remain in the list as Rejected, lock edits/printing/payments, and reverse stock quantities and linked receipts. (Press Shift + D again to confirm, or Esc to cancel)`} 
      />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, invoice: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Invoice"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore sale invoice ${restoreDialog.invoice?.invoice_number}? This will reverse the rejection, re-apply invoice stock outward quantities, and restore any linked receipt vouchers & cashbook entries.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, invoice: null })}
        onConfirm={confirmMoveToRecycleBin}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected invoice ${recycleDialog.invoice?.invoice_number} to the Recycle Bin? You can still recover it later from Settings → Recycle Bin.`}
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

      <PageHeader
        icon={FileText}
        iconColor="text-emerald-600 dark:text-emerald-400"
        title="Sales Ledger"
        subtitle="Generate sales invoices, track revenue, and manage customer accounts"
        actions={
          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setIsThemeModalOpen(true)}
              className="w-full sm:w-auto px-4 py-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Palette className="w-4 h-4 text-primary" />
              <span>Change template theme</span>
            </button>
            <button
              ref={newSaleBtnRef}
              disabled={isReadOnly}
              onClick={() => {
                if (!isReadOnly) {
                  verifyAction('Create Sales Invoice', () => {
                    setEditingInvoice(null);
                    setIsModalOpen(true);
                  });
                }
              }}
              className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
                isReadOnly
                  ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                  : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
              }`}
              title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Sale'}
            >
              {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Sale
            </button>
          </div>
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
              placeholder="Search invoice or customer..." 
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
          <DateFilter ref={dateFilterRef} onFilterChange={setDateRange} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Revenue</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                {formatCurrency(filtered.filter(i => !isRejectedRecord(i)).reduce((acc, i) => acc + Number(i.grand_total || 0), 0))}
              </p>
            </div>
            <SectionIcon icon={FileText} className="text-emerald-600 dark:text-emerald-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState 
            title="No Sales Invoices" 
            message="Start generating revenue records by creating your first sales invoice. Track payments and customer history efficiently!" 
            actionLabel="Generate New Sale" 
            onAction={() => { setEditingInvoice(null); setIsModalOpen(true); }} 
          />
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[800px]">
               <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6">Date</th>
                  <th className="py-3.5 px-6">Invoice #</th>
                  <th className="py-3.5 px-6">Customer</th>
                  <th className="py-3.5 px-6 text-right">Taxable</th>
                  <th className="py-3.5 px-6 text-right">GST</th>
                  <th className="py-3.5 px-6 text-right">Net Total</th>
                  <th className="py-3.5 px-6 text-center">Status</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((inv, i) => {
                  const isHighlighted = inv.id === highlightedId;
                  const c1 = rowAnim.getColRecord(inv, 1);
                  const c2 = rowAnim.getColRecord(inv, 2);
                  const c3 = rowAnim.getColRecord(inv, 3);
                  const c4 = rowAnim.getColRecord(inv, 4);
                  const c5 = rowAnim.getColRecord(inv, 5);
                  const c6 = rowAnim.getColRecord(inv, 6);
                  const c7 = rowAnim.getColRecord(inv, 7);
                  const isRejected = c7.status === 'Rejected' || isRejectedRecord(c7);
                  const isPaid = !isRejected && c7.status === 'Paid';
                  return (
                    <tr 
                      key={inv.id} 
                      ref={(el) => {
                        rowAnim.registerRowRef(inv.id, el);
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
                      } ${rowAnim.getRowClassName(inv.id, i, isRejected)}`}
                      onClick={() => { setSelectedRowIdx(i); setHighlightedId(inv.id); }}
                    >
                      <td className={`py-4 px-6 text-center font-mono text-xs border-r border-slate-100 dark:border-slate-800 ${
                        isRejected
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : isHighlighted || selectedRowIdx === i
                          ? 'text-blue-600 dark:text-blue-400 font-bold bg-blue-100/50 dark:bg-blue-900/40'
                          : 'text-slate-400'
                      }`}>{rowAnim.getDisplaySr(i)}</td>
                      <td className={`py-4 px-6 font-mono text-sm ${rowAnim.getColCellClass(inv.id, 1)}`}>{formatDate(c1.date)}</td>
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(inv.id, 2)}`}>{c2.invoice_number || c2.bill_number || '-'}</td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white capitalize text-sm ${rowAnim.getColCellClass(inv.id, 3)}`}>{c3.customer_name || c3.vendor_name || '-'}</td>
                      <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(inv.id, 4)}`}>{formatCurrency(c4.total_without_gst)}</td>
                      <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(inv.id, 5)}`}>{formatCurrency(c5.total_gst)}</td>
                      <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(inv.id, 6)}`}>{formatCurrency(c6.grand_total)}</td>
                      <td className={`py-4 px-6 text-center whitespace-nowrap ${rowAnim.getColCellClass(inv.id, 7)}`}>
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
                                        partyName: inv.vendor_name || inv.customer_name || '',
                                        billId: inv.id,
                                        amount: Number(inv.outstanding ?? inv.grand_total ?? 0)
                                      });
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
                                    label: 'Print Invoice',
                                    icon: Printer,
                                    onClick: () => {
                                      verifyAction('Print Invoice', () => setPrintModalInvoice(inv));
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

      <InvoicePrintModal 
        isOpen={!!printModalInvoice} 
        onClose={() => setPrintModalInvoice(null)} 
        invoice={printModalInvoice} 
      />

      <InvoiceThemeCustomizerModal
        isOpen={isThemeModalOpen}
        onClose={() => setIsThemeModalOpen(false)}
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

export default Sales;
