import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Plus, Printer, Edit, XCircle, Truck, Loader2, Lock } from 'lucide-react';
import { formatDate, formatCurrency, getActiveCompanyId, normalizeBill, isRejectedRecord, sortTransactionsNewestFirst } from '../utils/helpers';
import { rejectDeliveryChallan, restoreRejectedDeliveryChallan, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import Modal from '../components/Modal';
import DeliveryChallanForm from '../components/DeliveryChallanForm';
import ConfirmDialog from '../components/ConfirmDialog';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/PageHeader';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { InvoicePrintModal } from '../components/InvoicePrintModal';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

export const DeliveryChallans = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [challans, setChallans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingChallan, setEditingChallan] = useState<any | null>(null);
  const [printModalChallan, setPrintModalChallan] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateRange, setDateRange] = useState<{ startDate: string | null; endDate: string | null }>({
    startDate: null,
    endDate: null
  });

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; challan: any | null }>({
    isOpen: false,
    challan: null
  });
  const [restoreDialog, setRestoreDialog] = useState<{ isOpen: boolean; challan: any | null }>({
    isOpen: false,
    challan: null
  });
  const [recycleDialog, setRecycleDialog] = useState<{ isOpen: boolean; challan: any | null }>({
    isOpen: false,
    challan: null
  });
  const [detailsModalChallan, setDetailsModalChallan] = useState<any | null>(null);
  const [historyModalChallan, setHistoryModalChallan] = useState<any | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateFilterRef = useRef<DateFilterHandle>(null);
  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen;

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<any>({
    setItems: setChallans,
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
      // 1. Fetch from delivery_challans table
      let dcQuery = supabase
        .from('delivery_challans')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      if (dateRange.startDate && dateRange.endDate) {
        dcQuery = dcQuery.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
      }

      const { data: dcRes } = await dcQuery.order('date', { ascending: false });

      // 2. Fetch legacy from sales_invoices table
      let salesQuery = supabase
        .from('sales_invoices')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      if (dateRange.startDate && dateRange.endDate) {
        salesQuery = salesQuery.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
      }

      const { data: salesRes } = await salesQuery.order('created_at', { ascending: false }).order('date', { ascending: false });

      const dcMapped = (dcRes || []).map((item: any) => ({
        ...item,
        invoice_number: item.challan_number || item.invoice_number,
        bill_number: item.challan_number || item.invoice_number,
        grand_total: item.total_goods_value ?? item.grand_total ?? item.total_without_gst ?? 0,
        total_without_gst: item.total_goods_value ?? item.total_without_gst ?? 0
      })).map(normalizeBill);

      const legacyDcMapped = (salesRes || [])
        .map(normalizeBill)
        .filter((b: any) => b && (b.items_raw?.is_delivery_challan === true || b.invoice_number?.startsWith('DC-')));

      const mergedMap = new Map();
      dcMapped.forEach((item: any) => mergedMap.set(item.id, item));
      legacyDcMapped.forEach((item: any) => {
        if (!mergedMap.has(item.id)) {
          mergedMap.set(item.id, item);
        }
      });

      const finalChallans = sortTransactionsNewestFirst(Array.from(mergedMap.values()));

      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setChallans(finalChallans);
    } catch (err: any) {
      console.error('Error loading delivery challans:', err.message || err);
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

  // Open modal if state contains flag or selected item
  useEffect(() => {
    if (location.state?.createNew) {
      if (!isReadOnly) {
        setEditingChallan(null);
        setIsModalOpen(true);
      }
    }
  }, [location.state, isReadOnly]);

  const filtered = challans.filter(c => {
    const search = searchQuery.toLowerCase();
    const customer = c.customer_name?.toLowerCase() || '';
    const num = c.invoice_number?.toLowerCase() || c.bill_number?.toLowerCase() || c.challan_number?.toLowerCase() || '';
    const veh = c.items_raw?.vehicle_no?.toLowerCase() || '';
    return customer.includes(search) || num.includes(search) || veh.includes(search);
  });

  const confirmReject = async () => {
    if (isReadOnly || !deleteDialog.challan) return;
    const item = deleteDialog.challan;
    setDeleteDialog({ isOpen: false, challan: null });
    if (isRejectedRecord(item)) return;

    verifyAction('Reject Delivery Challan', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await rejectDeliveryChallan(item, getActiveCompanyId());
          rowAnim.triggerReject(item.id, {
            status: 'Rejected',
            items_raw: {
              ...(item.items_raw || {}),
              status: 'Rejected',
              rejection_meta: {
                ...(item.items_raw?.rejection_meta || {}),
                rejectedAt: new Date().toISOString(),
                previousStatus: item.status || 'Dispatched',
              },
            },
          });
        });
      } catch (err) {
        console.error('Error rejecting delivery challan:', err);
      }
    });
  };

  const confirmRestoreRejection = async () => {
    if (isReadOnly || !restoreDialog.challan) return;
    const item = restoreDialog.challan;
    setRestoreDialog({ isOpen: false, challan: null });

    verifyAction('Restore Rejected Delivery Challan', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await restoreRejectedDeliveryChallan(item, getActiveCompanyId());
          const prevStatus = item.items_raw?.rejection_meta?.previousStatus;
          const nextStatus = prevStatus && prevStatus !== 'Rejected' ? prevStatus : 'Dispatched';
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
        console.error('Error restoring rejected delivery challan:', err);
      }
    });
  };

  const confirmMoveToRecycleBin = async () => {
    if (isReadOnly || !recycleDialog.challan) return;
    const item = recycleDialog.challan;
    setRecycleDialog({ isOpen: false, challan: null });

    verifyAction('Move Delivery Challan to Recycle Bin', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          await moveRejectedToRecycleBin({
            table: 'delivery_challans',
            record: item,
            explicitCid: getActiveCompanyId()
          });
          rowAnim.triggerDelete(item.id, filtered);
        });
      } catch (err) {
        console.error('Error moving delivery challan to recycle bin:', err);
      }
    });
  };

  const activeChallans = filtered.filter(c => !isRejectedRecord(c));
  const totalDispatchedValue = activeChallans.reduce(
    (acc, c) => acc + Number(c.grand_total || c.total_without_gst || 0),
    0
  );

  return (
    <div className="space-y-6">
      {/* Creation / Edit Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingChallan(null);
        }}
        title={editingChallan ? 'Update Delivery Challan' : 'New Delivery Challan'}
        maxWidth="max-w-7xl"
      >
        <DeliveryChallanForm
          initialData={editingChallan}
          onSubmit={(challan, shouldPrint, isSaveAndNew) => {
            const targetEditing = editingChallan;
            if (!isSaveAndNew) {
              setIsModalOpen(false);
              setEditingChallan(null);
            }
            rowAnim.markMutationSuppress(1500);
            if (challan) {
              const normalized = {
                ...challan,
                invoice_number: challan.challan_number || challan.invoice_number || challan.bill_number,
                bill_number: challan.challan_number || challan.bill_number || challan.invoice_number,
                grand_total: challan.total_goods_value ?? challan.grand_total ?? challan.total_without_gst ?? 0,
                total_without_gst: challan.total_goods_value ?? challan.total_without_gst ?? 0,
              };
              if (targetEditing?.id) {
                const prevRow = challans.find((r) => String(r.id) === String(targetEditing.id)) || targetEditing;
                rowAnim.triggerEdit(normalized.id || targetEditing.id, prevRow, { ...prevRow, ...normalized });
              } else {
                rowAnim.triggerAdd(normalized);
              }
            }
            if (shouldPrint && challan) {
              setPrintModalChallan(challan);
            }
          }}
          onCancel={() => {
            setIsModalOpen(false);
            setEditingChallan(null);
          }}
        />
      </Modal>

      {/* Reject Confirmation */}
      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, challan: null })}
        onConfirm={confirmReject}
        title="Reject Delivery Challan"
        confirmLabel="Reject"
        message={`Reject delivery challan ${deleteDialog.challan?.invoice_number}? It will remain in the list with Rejected status and cannot be edited or printed.`}
      />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, challan: null })}
        onConfirm={confirmRestoreRejection}
        title="Restore Rejected Delivery Challan"
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore delivery challan ${restoreDialog.challan?.invoice_number}? This will reverse the rejection and restore its Dispatched status.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, challan: null })}
        onConfirm={confirmMoveToRecycleBin}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected delivery challan ${recycleDialog.challan?.invoice_number} to the Recycle Bin? You can recover it later from Settings → Recycle Bin.`}
      />

      <RejectedEntryDetailsModal
        isOpen={!!detailsModalChallan}
        onClose={() => setDetailsModalChallan(null)}
        record={detailsModalChallan}
        recordType="delivery_challan"
      />

      <RejectedEntryHistoryModal
        isOpen={!!historyModalChallan}
        onClose={() => setHistoryModalChallan(null)}
        record={historyModalChallan}
        recordType="delivery_challan"
      />

      {/* Header Bar */}
      <PageHeader
        icon={Truck}
        iconColor="text-emerald-600 dark:text-emerald-400"
        title="Delivery Challan Ledger"
        subtitle="Manage goods transport, dispatch notes, and delivery challans"
        actions={
          <button
            disabled={isReadOnly}
            onClick={() => {
              if (!isReadOnly) {
                verifyAction('Create Delivery Challan', () => {
                  setEditingChallan(null);
                  setIsModalOpen(true);
                });
              }
            }}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Delivery Challan'}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Delivery Challan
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
              placeholder="Search challan, customer, or vehicle..." 
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
          <DateFilter ref={dateFilterRef} onFilterChange={setDateRange} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Challans</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{activeChallans.length}</p>
            </div>
            <SectionIcon icon={Truck} className="text-blue-600 dark:text-blue-400" size={20} />
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Dispatched Goods Value</p>
              <p className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">{formatCurrency(totalDispatchedValue)}</p>
            </div>
            <SectionIcon icon={Truck} className="text-blue-600 dark:text-blue-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No Delivery Challans"
            message="Issue delivery challans to track goods dispatched to customers before invoicing."
            actionLabel={isReadOnly ? undefined : "Create Delivery Challan"}
            onAction={() => {
              if (!isReadOnly) {
                setEditingChallan(null);
                setIsModalOpen(true);
              }
            }}
          />
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[850px]">
              <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6">Date</th>
                  <th className="py-3.5 px-6">Challan #</th>
                  <th className="py-3.5 px-6">Customer Name</th>
                  <th className="py-3.5 px-6">Vehicle / Transport</th>
                  <th className="py-3.5 px-6 text-right">Subtotal</th>
                  <th className="py-3.5 px-6 text-right">Total Value</th>
                  <th className="py-3.5 px-6 text-center">Status</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((c, i) => {
                  const c1 = rowAnim.getColRecord(c, 1);
                  const c2 = rowAnim.getColRecord(c, 2);
                  const c3 = rowAnim.getColRecord(c, 3);
                  const c4 = rowAnim.getColRecord(c, 4);
                  const c5 = rowAnim.getColRecord(c, 5);
                  const c6 = rowAnim.getColRecord(c, 6);
                  const c7 = rowAnim.getColRecord(c, 7);
                  const veh = c4.items_raw?.vehicle_no || '—';
                  const isRejected = c7.status === 'Rejected' || isRejectedRecord(c7);
                  return (
                    <tr
                      key={c.id}
                      ref={(el) => rowAnim.registerRowRef(c.id, el)}
                      className={`border-b border-slate-100 dark:border-slate-800/80 transition-colors cursor-pointer ${
                        isRejected
                          ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      } ${rowAnim.getRowClassName(c.id, i, isRejected)}`}
                    >
                      <td className={`py-4 px-6 text-center font-mono text-xs border-r border-slate-100 dark:border-slate-800 ${isRejected ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-400'}`}>{rowAnim.getDisplaySr(i)}</td>
                      <td className={`py-4 px-6 font-mono text-sm ${rowAnim.getColCellClass(c.id, 1)}`}>{formatDate(c1.date)}</td>
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(c.id, 2)}`}>
                        {c2.invoice_number || c2.bill_number}
                      </td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white capitalize text-sm ${rowAnim.getColCellClass(c.id, 3)}`}>
                        {c3.customer_name || c3.vendor_name}
                      </td>
                      <td className={`py-4 px-6 font-mono text-xs text-slate-600 dark:text-slate-400 ${rowAnim.getColCellClass(c.id, 4)}`}>
                        {veh}
                      </td>
                      <td className={`py-4 px-6 text-right font-mono text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(c.id, 5)}`}>
                        {formatCurrency(c5.total_without_gst)}
                      </td>
                      <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(c.id, 6)}`}>
                        {formatCurrency(c6.grand_total)}
                      </td>
                      <td className={`py-4 px-6 text-center whitespace-nowrap ${rowAnim.getColCellClass(c.id, 7)}`}>
                        {isRejected ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold border border-rose-200 dark:border-rose-800">
                            Rejected
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-xs font-semibold border border-emerald-200/60 dark:border-emerald-900/40">
                            {c7.status || 'Dispatched'}
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                        <ActionMenu
                          items={
                            isRejected
                              ? buildRejectedActionMenuItems({
                                  isReadOnly,
                                  onViewDetails: () => setDetailsModalChallan(c),
                                  onViewHistory: () => setHistoryModalChallan(c),
                                  onRestoreRejection: () => setRestoreDialog({ isOpen: true, challan: c }),
                                  onMoveToRecycleBin: () => setRecycleDialog({ isOpen: true, challan: c })
                                })
                              : [
                                  {
                                    label: 'Print Challan',
                                    icon: Printer,
                                    onClick: () => {
                                      verifyAction('Print Delivery Challan', () => setPrintModalChallan(c));
                                    }
                                  },
                                  {
                                    label: 'Edit Challan',
                                    icon: Edit,
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      setEditingChallan(c);
                                      setIsModalOpen(true);
                                    }
                                  },
                                  {
                                    label: 'Reject Challan',
                                    icon: XCircle,
                                    variant: 'danger',
                                    disabled: isReadOnly,
                                    onClick: () => {
                                      verifyAction('Reject Challan', () => setDeleteDialog({ isOpen: true, challan: c }));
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

      {/* Print Modal */}
      <InvoicePrintModal
        isOpen={!!printModalChallan}
        onClose={() => setPrintModalChallan(null)}
        invoice={printModalChallan}
      />
    </div>
  );
};

export default DeliveryChallans;
