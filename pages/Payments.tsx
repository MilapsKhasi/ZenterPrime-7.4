import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Loader2, Trash2, Plus, Wallet, CreditCard, ArrowDownCircle, ArrowUpCircle, Calendar, FileText, Edit, Lock } from 'lucide-react';
import { formatDate, getActiveCompanyId, normalizeBill, safeSupabaseSave, syncTransactionToCashbook, formatCurrency, unsyncTransactionFromCashbook, isRejectedRecord, getLinkedPaymentStatus, sortTransactionsNewestFirst } from '../utils/helpers';
import Modal from '../components/Modal';
import DateFilter, { DateFilterHandle } from '../components/DateFilter';
import EmptyState from '../components/EmptyState';
import ConfirmDialog from '../components/ConfirmDialog';
import PageHeader from '../components/PageHeader';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { RejectedEntryDetailsModal, RejectedEntryHistoryModal, buildRejectedActionMenuItems } from '../components/RejectedEntryModals';
import { restoreRejectedPaymentVoucher, moveRejectedToRecycleBin } from '../utils/rejectionHelper';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

interface Voucher {
  id: string;
  date: string;
  created_at?: string;
  voucher_no: string;
  type: 'Receipt' | 'Payment';
  party_name: string;
  account: string;
  amount: number;
  description: string;
  raw: any;
}

interface PaymentsProps {
  typeFilter?: 'Receipt' | 'Payment';
}

const Payments: React.FC<PaymentsProps> = ({ typeFilter }) => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [loading, setLoading] = useState(true);
  const [totalReceivables, setTotalReceivables] = useState(0);
  const [totalPayables, setTotalPayables] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; voucher: Voucher | null }>({ isOpen: false, voucher: null });
  const [restoreDialog, setRestoreDialog] = useState<{ isOpen: boolean; voucher: Voucher | null }>({ isOpen: false, voucher: null });
  const [recycleDialog, setRecycleDialog] = useState<{ isOpen: boolean; voucher: Voucher | null }>({ isOpen: false, voucher: null });
  const [detailsModalVoucher, setDetailsModalVoucher] = useState<Voucher | null>(null);
  const [historyModalVoucher, setHistoryModalVoucher] = useState<Voucher | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState<{ startDate: string | null, endDate: string | null }>({ startDate: null, endDate: null });

  useEffect(() => {
    if (location.state?.highlightedId || location.state?.searchKey || location.state?.selectedItem) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const voucherNo = location.state.selectedItem?.invoice_number || location.state.selectedItem?.bill_number || location.state.selectedItem?.voucher_no;
      if (voucherNo) {
        setSearchQuery(voucherNo);
      } else if (location.state.searchKey) {
        setSearchQuery(location.state.searchKey);
      }
      if (targetId) {
        setHighlightedId(targetId);
      }
    }
  }, [location.state]);

  // Automatically open target voucher when loaded
  useEffect(() => {
    if (!loading && vouchers.length > 0 && (location.state?.highlightedId || location.state?.selectedItem?.id)) {
      const targetId = location.state.highlightedId || location.state.selectedItem?.id;
      const found = vouchers.find(v => v.id === targetId);
      if (found) {
        if (!isRejectedRecord(found.raw)) {
          handleEditVoucher(found);
        }
      } else if (location.state.selectedItem) {
        const raw = location.state.selectedItem;
        if (!isRejectedRecord(raw)) {
          handleEditVoucher({
            id: raw.id,
            date: raw.date || new Date().toISOString().split('T')[0],
            voucher_no: raw.invoice_number || raw.bill_number || raw.voucher_no || 'VCH',
            type: raw.type || (raw.invoice_number ? 'Receipt' : 'Payment'),
            party_name: raw.customer_name || raw.vendor_name || raw.party_name || '',
            amount: Number(raw.grand_total || raw.amount || 0),
            account: raw.account || 'Cash',
            description: raw.description || '',
            raw
          });
        }
      }
    }
  }, [loading, vouchers, location.state]);

  // Form states
  const [voucherType, setVoucherType] = useState<'Receipt' | 'Payment'>(typeFilter || 'Receipt');
  const [date, setDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [account, setAccount] = useState<string>('Cash');
  const [partyName, setPartyName] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [editingVoucher, setEditingVoucher] = useState<Voucher | null>(null);

  // Dropdown options
  const [customers, setCustomers] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);

  const [partyBills, setPartyBills] = useState<any[]>([]);
  const [alreadyPaidBillIds, setAlreadyPaidBillIds] = useState<string[]>([]);
  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);
  const [loadingBills, setLoadingBills] = useState(false);

  const dateFilterRef = useRef<DateFilterHandle>(null);
  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen;

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<Voucher>({
    setItems: setVouchers,
    onSilentSync: () => loadDataRef.current({ silent: true }),
  });

  // Sync voucherType with typeFilter when route changes
  useEffect(() => {
    if (typeFilter) {
      setVoucherType(typeFilter);
    }
  }, [typeFilter]);

  useEffect(() => {
    const fetchPartyBills = async () => {
      if (!partyName) {
        setPartyBills([]);
        setAlreadyPaidBillIds([]);
        setSelectedBillIds([]);
        return;
      }

      setLoadingBills(true);
      try {
        const cid = getActiveCompanyId();
        if (!cid) return;
        const table = voucherType === 'Receipt' ? 'sales_invoices' : 'purchase_bills';
        
        const { data, error } = await supabase
          .from(table)
          .select('*')
          .eq('company_id', cid)
          .eq('is_deleted', false);
        
        if (error) throw error;

        const activeVouchers = (data || [])
          .map((item: any) => {
            const norm = normalizeBill(item);
            return norm ? { ...norm, type: voucherType === 'Receipt' ? 'Sale' : 'Purchase' } : null;
          })
          .filter((item: any) => {
            if (!item || isRejectedRecord(item)) return false;
            return item.items_raw?.is_payment_voucher === true && (!editingVoucher || String(item.id) !== String(editingVoucher.id));
          });

        const paidIds = activeVouchers.flatMap((v: any) => v.items_raw?.linked_bills || []);
        setAlreadyPaidBillIds(paidIds);

        // Filter out standalone payment/receipt vouchers and rejected entries, match selected party name (case-insensitive)
        const pNameLower = partyName.trim().toLowerCase();
        const bills = (data || [])
          .filter((item: any) => {
            if (isRejectedRecord(item)) return false;
            const isVoucher = item.items && (item.items as any).is_payment_voucher === true;
            const itemParty = (voucherType === 'Receipt' ? item.customer_name : item.vendor_name) || '';
            const nameMatch = itemParty.trim().toLowerCase() === pNameLower;
            return !isVoucher && nameMatch;
          })
          .map((item: any) => {
            const norm = normalizeBill(item);
            const doc = { ...norm, type: voucherType === 'Receipt' ? 'Sale' : 'Purchase' };
            const ps = getLinkedPaymentStatus(doc, activeVouchers);
            return {
              ...doc,
              totalPaid: ps.totalPaid,
              outstanding: ps.outstanding,
              isPaid: ps.isPaid
            };
          });

        setPartyBills(bills);
        
        // If we are editing, restore selected bills if they match current party and type
        if (editingVoucher && editingVoucher.party_name?.trim().toLowerCase() === pNameLower && editingVoucher.type === voucherType) {
          const linked = editingVoucher.raw?.items?.linked_bills || [];
          setSelectedBillIds(linked);
        } else {
          setSelectedBillIds([]);
        }
      } catch (err) {
        console.error("Error fetching party bills:", err);
      } finally {
        setLoadingBills(false);
      }
    };

    fetchPartyBills();
  }, [partyName, voucherType, editingVoucher]);

  const handleBillToggle = (billId: string) => {
    setSelectedBillIds(prev => {
      const next = prev.includes(billId) 
        ? prev.filter(id => id !== billId) 
        : [...prev, billId];
      
      const total = partyBills
        .filter((b: any) => next.includes(b.id))
        .reduce((sum: number, b: any) => sum + Number(b.outstanding ?? b.grand_total ?? 0), 0);
      
      setAmount(total > 0 ? total.toFixed(2) : '');
      return next;
    });
  };

  const totalOutstanding = useMemo(() => {
    return partyBills.reduce((sum: number, b: any) => sum + Number(b.outstanding ?? 0), 0);
  }, [partyBills]);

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
      let receipts: Voucher[] = [];
      let payments: Voucher[] = [];

      let receiptsQuery = supabase
        .from('sales_invoices')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      let paymentsQuery = supabase
        .from('purchase_bills')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false);

      if (dateRange.startDate && dateRange.endDate) {
        receiptsQuery = receiptsQuery.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
        paymentsQuery = paymentsQuery.gte('date', dateRange.startDate).lte('date', dateRange.endDate);
      }

      const [{ data: receiptsData }, { data: paymentsData }] = await Promise.all([
        receiptsQuery,
        paymentsQuery
      ]);

      // Calculate Total Receivables and Payables (excluding rejected documents & rejected vouchers)
      const allPaymentVouchers = [
        ...(paymentsData || []).map((b: any) => normalizeBill(b)).filter((b: any) => !isRejectedRecord(b) && b?.items_raw?.is_payment_voucher === true),
        ...(receiptsData || []).map((s: any) => normalizeBill(s)).filter((s: any) => !isRejectedRecord(s) && s?.items_raw?.is_payment_voucher === true)
      ];

      const actualSales = (receiptsData || []).map((s: any) => normalizeBill(s)).filter((s: any) => s && !isRejectedRecord(s) && !s?.items_raw?.is_payment_voucher);
      const actualBills = (paymentsData || []).map((b: any) => normalizeBill(b)).filter((b: any) => b && !isRejectedRecord(b) && !b?.items_raw?.is_payment_voucher);

      const getInvoiceOutstanding = (inv: any, isSale: boolean) => {
        return getLinkedPaymentStatus(
          { ...inv, type: isSale ? 'Sale' : 'Purchase' },
          allPaymentVouchers
        ).outstanding;
      };

      setTotalReceivables(actualSales.reduce((sum: number, inv: any) => sum + getInvoiceOutstanding(inv, true), 0));
      setTotalPayables(actualBills.reduce((sum: number, inv: any) => sum + getInvoiceOutstanding(inv, false), 0));

      // 1. Process Receipts
      if (!typeFilter || typeFilter === 'Receipt') {
        receipts = (receiptsData || [])
          .filter((item: any) => item.items && (item.items as any).is_payment_voucher === true)
          .map((item: any) => {
            const norm = normalizeBill(item);
            const pDetails = norm?.items_raw?.payment_details;
            const pArray = Array.isArray(pDetails) ? pDetails : (pDetails ? [pDetails] : []);
            const firstPayment = pArray[0] || {};
            return {
              id: item.id,
              date: item.date,
              created_at: item.created_at,
              voucher_no: item.invoice_number,
              type: 'Receipt' as const,
              party_name: item.customer_name,
              account: firstPayment.payment_method || 'Cash',
              amount: Number(firstPayment.payment_amount) || 0,
              description: item.description || '',
              raw: item
            };
          });
      }

      // 2. Process Payments
      if (!typeFilter || typeFilter === 'Payment') {
        payments = (paymentsData || [])
          .filter((item: any) => item.items && (item.items as any).is_payment_voucher === true)
          .map((item: any) => {
            const norm = normalizeBill(item);
            const pDetails = norm?.items_raw?.payment_details;
            const pArray = Array.isArray(pDetails) ? pDetails : (pDetails ? [pDetails] : []);
            const firstPayment = pArray[0] || {};
            return {
              id: item.id,
              date: item.date,
              created_at: item.created_at,
              voucher_no: item.bill_number,
              type: 'Payment' as const,
              party_name: item.vendor_name,
              account: firstPayment.payment_method || 'Cash',
              amount: Number(firstPayment.payment_amount) || 0,
              description: item.description || '',
              raw: item
            };
          });
      }

      // Combine and sort newest created entries first so new entries stay above older existing ones
      const combined = sortTransactionsNewestFirst([...receipts, ...payments]);
      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }

      setVouchers(combined);

      // 3. Load Customers & Vendors with strict party filtering
      const { data: vends } = await supabase.from('vendors').select('*').eq('company_id', cid).eq('is_deleted', false).order('name');
      const { data: custs } = await supabase.from('customers').select('*').eq('company_id', cid).eq('is_deleted', false).order('name');

      const partyMap = new Map();
      (custs || []).forEach((c: any) => {
        const key = c.name ? c.name.trim().toUpperCase() : c.id;
        partyMap.set(key, { ...c, party_type: c.party_type || 'customer', is_customer: true });
      });
      (vends || []).forEach((v: any) => {
        const key = v.name ? v.name.trim().toUpperCase() : v.id;
        partyMap.set(key, v);
      });

      const allParties = Array.from(partyMap.values());

      // Receipt (Payment Received) -> Customer or Both
      const receiptParties = allParties.filter((p: any) => {
        const pType = (p.party_type || '').toLowerCase();
        return pType === 'customer' || pType === 'both' || (p.is_customer === true && pType !== 'vendor');
      });

      // Payment (Payment Given) -> Vendor or Both
      const paymentParties = allParties.filter((p: any) => {
        const pType = (p.party_type || '').toLowerCase();
        return pType === 'vendor' || pType === 'both' || (p.is_customer === false && pType !== 'customer');
      });

      setCustomers(receiptParties);
      setVendors(paymentParties);
    } catch (err: any) {
      console.error("Error loading payment vouchers:", err.message || err);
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
  }, [dateRange, typeFilter]);

  const resetForm = () => {
    setEditingVoucher(null);
    setVoucherType(typeFilter || 'Receipt');
    setDate(new Date().toISOString().split('T')[0]);
    setAccount('Cash');
    setPartyName('');
    setAmount('');
    setDescription('');
    setPartyBills([]);
    setSelectedBillIds([]);
  };

  const handleEditVoucher = (voucher: Voucher) => {
    if (isRejectedRecord(voucher.raw)) return;
    setEditingVoucher(voucher);
    setVoucherType(voucher.type);
    setDate(voucher.date);
    setAccount(voucher.account);
    setPartyName(voucher.party_name);
    setAmount(voucher.amount.toString());
    
    // Clean up Ref text from description to avoid duplicates
    const baseDesc = (voucher.description || '').replace(/\s*\(Ref:\s*[^)]+\)$/, '');
    setDescription(baseDesc);

    const linked = voucher.raw?.items?.linked_bills || [];
    setSelectedBillIds(linked);

    setIsModalOpen(true);
  };

  const handleSaveVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partyName) return alert("Please select a Party Name.");
    if (!account.trim()) return alert("Please specify an Account.");
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) return alert("Amount must be greater than 0.");

    setSaving(true);
    const cid = getActiveCompanyId();
    try {
      const isReceipt = voucherType === 'Receipt';
      const table = isReceipt ? 'sales_invoices' : 'purchase_bills';

      let generatedNo = '';
      if (editingVoucher && editingVoucher.type === voucherType) {
        // Preserve existing voucher number
        generatedNo = editingVoucher.voucher_no;
      } else {
        // Auto-generate voucher number (e.g. REC-001 / PAY-001)
        const { data: existingVVs } = await supabase
          .from(table)
          .select(isReceipt ? 'invoice_number' : 'bill_number')
          .eq('company_id', cid)
          .eq('is_deleted', false);

        const prefix = isReceipt ? 'REC-' : 'PAY-';
        let maxSeq = 0;
        if (existingVVs) {
          existingVVs.forEach((v: any) => {
            const no = isReceipt ? v.invoice_number : v.bill_number;
            if (no && no.startsWith(prefix)) {
              const numPart = no.substring(prefix.length);
              if (/^\d+$/.test(numPart)) {
                const parsed = parseInt(numPart, 10);
                if (!isNaN(parsed) && parsed > maxSeq) {
                  maxSeq = parsed;
                }
              }
            }
          });
        }

        const nextSeq = maxSeq + 1;
        generatedNo = `${prefix}${nextSeq.toString().padStart(3, '0')}`;
      }

      const paymentDetails = [{
        payment_amount: parsedAmount,
        payment_date: date,
        payment_method: account.trim()
      }];

      const selectedBills = partyBills.filter((b: any) => selectedBillIds.includes(b.id));
      const refText = selectedBills.length > 0 
        ? ` (Ref: ${selectedBills.map((b: any) => b.invoice_number || b.bill_number).join(', ')})`
        : '';
      const finalDesc = (description.trim() || `${voucherType} Voucher`) + refText;

      const payload: any = {
        company_id: cid,
        date: date,
        total_without_gst: 0,
        total_gst: 0,
        grand_total: 0,
        status: 'Paid',
        is_deleted: false,
        description: finalDesc,
        items: {
          line_items: [],
          is_payment_voucher: true,
          payment_details: paymentDetails,
          linked_bills: selectedBillIds
        }
      };

      if (isReceipt) {
        payload.customer_name = partyName;
        payload.invoice_number = generatedNo;
      } else {
        payload.vendor_name = partyName;
        payload.bill_number = generatedNo;
      }

      // 1. Unsync old version from cashbook
      if (editingVoucher) {
        await unsyncTransactionFromCashbook(editingVoucher.raw);
      }

      let res: any = null;
      if (editingVoucher && editingVoucher.type === voucherType) {
        // 2a. Update existing in place
        const { data, error } = await supabase
          .from(table)
          .update(payload)
          .eq('id', editingVoucher.id)
          .select();

        if (error) throw error;
        res = { data };
      } else {
        // 2b. If type changed, delete old one and create new one
        if (editingVoucher) {
          const oldTable = editingVoucher.type === 'Receipt' ? 'sales_invoices' : 'purchase_bills';
          const { error: delError } = await supabase
            .from(oldTable)
            .update({ is_deleted: true })
            .eq('id', editingVoucher.id);
          
          if (delError) throw delError;
        }

        res = await safeSupabaseSave(table, payload);
      }

      // 3. Sync updated version to cashbook
      if (res && res.data && res.data[0]) {
        await syncTransactionToCashbook(res.data[0]);
      }

      // Update linked bills status based on whether linked vouchers now settle the full bill
      const previouslyLinked = Array.isArray(editingVoucher?.raw?.items?.linked_bills)
        ? editingVoucher.raw.items.linked_bills.map(String)
        : [];
      const affectedIds = Array.from(new Set([...selectedBillIds.map(String), ...previouslyLinked]));

      if (affectedIds.length > 0) {
        const { data: tableRows } = await supabase
          .from(table)
          .select('*')
          .eq('company_id', cid)
          .eq('is_deleted', false);
        const activeVouchers = (tableRows || [])
          .map((r: any) => {
            const norm = normalizeBill(r);
            return norm ? { ...norm, type: isReceipt ? 'Sale' : 'Purchase' } : null;
          })
          .filter((r: any) => r && !isRejectedRecord(r) && r.items_raw?.is_payment_voucher === true);

        for (const billId of affectedIds) {
          const targetRow = (tableRows || []).find((r: any) => String(r.id) === billId);
          if (!targetRow || isRejectedRecord(targetRow)) continue;
          const norm = normalizeBill(targetRow);
          const nextStatus = getLinkedPaymentStatus(
            { ...norm, type: isReceipt ? 'Sale' : 'Purchase' },
            activeVouchers
          ).status;
          if (targetRow.status !== nextStatus) {
            await supabase.from(table).update({ status: nextStatus }).eq('id', billId);
          }
        }
      }

      const savedRow = (res && res.data && res.data[0]) ? res.data[0] : { ...payload, id: editingVoucher?.id || `vch_${Date.now()}` };
      const savedVoucherObj: Voucher = {
        id: savedRow.id,
        date: savedRow.date || date,
        created_at: savedRow.created_at,
        voucher_no: generatedNo,
        type: voucherType,
        party_name: partyName,
        account: account.trim(),
        amount: parsedAmount,
        description: finalDesc,
        raw: savedRow,
      };

      const targetEditing = editingVoucher;
      rowAnim.markMutationSuppress(1500);
      window.dispatchEvent(new Event('appSettingsChanged'));
      if (!isSaveAndNew) {
        setIsModalOpen(false);
      }
      resetForm();

      if (targetEditing && targetEditing.type === voucherType) {
        rowAnim.triggerEdit(savedVoucherObj.id, targetEditing, savedVoucherObj);
      } else if (targetEditing) {
        setVouchers((prev) => prev.filter((v) => String(v.id) !== String(targetEditing.id)));
        rowAnim.triggerAdd(savedVoucherObj);
      } else {
        rowAnim.triggerAdd(savedVoucherObj);
      }
    } catch (err: any) {
      alert("Error saving voucher: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVoucher = (voucher: Voucher) => {
    if (isRejectedRecord(voucher.raw)) return;
    verifyAction('Delete Voucher', () => {
      setDeleteDialog({ isOpen: true, voucher });
    });
  };

  const confirmDelete = async () => {
    const voucher = deleteDialog.voucher;
    if (!voucher) return;
    setDeleteDialog({ isOpen: false, voucher: null });

    try {
      await rowAnim.withLocalMutation(async () => {
        const table = voucher.type === 'Receipt' ? 'sales_invoices' : 'purchase_bills';
        const cid = getActiveCompanyId();
        const { error } = await supabase.from(table).update({ is_deleted: true }).eq('id', voucher.id);
        if (error) throw error;

        if (voucher.raw) {
          await unsyncTransactionFromCashbook(voucher.raw);

          const linked = Array.isArray(voucher.raw.items?.linked_bills)
            ? voucher.raw.items.linked_bills.map(String)
            : [];
          if (linked.length > 0 && cid) {
            const { data: tableRows } = await supabase
              .from(table)
              .select('*')
              .eq('company_id', cid)
              .eq('is_deleted', false);
            const activeVouchers = (tableRows || [])
              .map((r: any) => {
                const norm = normalizeBill(r);
                return norm ? { ...norm, type: voucher.type === 'Receipt' ? 'Sale' : 'Purchase' } : null;
              })
              .filter((r: any) => r && !isRejectedRecord(r) && r.items_raw?.is_payment_voucher === true);

            for (const billId of linked) {
              const targetRow = (tableRows || []).find((r: any) => String(r.id) === billId);
              if (!targetRow || isRejectedRecord(targetRow)) continue;
              const norm = normalizeBill(targetRow);
              const nextStatus = getLinkedPaymentStatus(
                { ...norm, type: voucher.type === 'Receipt' ? 'Sale' : 'Purchase' },
                activeVouchers
              ).status;
              if (targetRow.status !== nextStatus) {
                await supabase.from(table).update({ status: nextStatus }).eq('id', billId);
              }
            }
          }
        }

        window.dispatchEvent(new Event('appSettingsChanged'));
        rowAnim.triggerDelete(voucher.id, filteredVouchers);
      });
    } catch (err: any) {
      console.error("Error deleting voucher:", err);
    }
  };

  const confirmRestoreRejectedVoucher = async () => {
    const voucher = restoreDialog.voucher;
    if (isReadOnly || !voucher) return;
    setRestoreDialog({ isOpen: false, voucher: null });

    verifyAction('Restore Rejected Voucher', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          const table = voucher.type === 'Receipt' ? 'sales_invoices' : 'purchase_bills';
          await restoreRejectedPaymentVoucher(voucher.raw || voucher, table, getActiveCompanyId());
          const restoredRaw = {
            ...(voucher.raw || {}),
            status: 'Paid',
            items: { ...(voucher.raw?.items || {}) }
          };
          delete restoredRaw.items.rejection_meta;
          if (String(restoredRaw.items.status || '').toLowerCase() === 'rejected') {
            restoredRaw.items.status = 'Paid';
          }
          rowAnim.triggerEdit(voucher.id, voucher, { ...voucher, raw: restoredRaw });
        });
      } catch (err) {
        console.error('Error restoring rejected voucher:', err);
      }
    });
  };

  const confirmMoveRejectedVoucherToRecycle = async () => {
    const voucher = recycleDialog.voucher;
    if (isReadOnly || !voucher) return;
    setRecycleDialog({ isOpen: false, voucher: null });

    verifyAction('Move Voucher to Recycle Bin', async () => {
      try {
        await rowAnim.withLocalMutation(async () => {
          const table = voucher.type === 'Receipt' ? 'sales_invoices' : 'purchase_bills';
          await moveRejectedToRecycleBin({
            table,
            record: voucher.raw || voucher,
            explicitCid: getActiveCompanyId()
          });
          rowAnim.triggerDelete(voucher.id, filteredVouchers);
        });
      } catch (err) {
        console.error('Error moving voucher to recycle bin:', err);
      }
    });
  };

  const filteredVouchers = vouchers.filter((v: Voucher) => {
    const search = searchQuery.toLowerCase();
    return (
      v.party_name?.toLowerCase().includes(search) ||
      v.voucher_no?.toLowerCase().includes(search) ||
      v.account?.toLowerCase().includes(search) ||
      v.description?.toLowerCase().includes(search)
    );
  });

  const isReceiptMode = typeFilter === 'Receipt';
  const isPaymentMode = typeFilter === 'Payment';

  const pageTitle = isReceiptMode 
    ? 'Receive Payment' 
    : isPaymentMode 
      ? 'Pay Supplier' 
      : 'Payments & Receipts';

  const pageSubtitle = isReceiptMode
    ? 'Record and manage money received from customers'
    : isPaymentMode
      ? 'Record and manage money paid to vendors'
      : 'Record and manage standalone double-entry ledger transactions';

  const newButtonLabel = isReceiptMode
    ? 'Receive Payment'
    : isPaymentMode
      ? 'Pay Supplier'
      : 'New Voucher';

  const partyColumnHeader = isReceiptMode
    ? 'Customer Name'
    : isPaymentMode
      ? 'Vendor Name'
      : 'Party Name';

  const totalReceived = useMemo(() => {
    return filteredVouchers
      .filter(v => !isRejectedRecord(v.raw) && v.type === 'Receipt')
      .reduce((sum, v) => sum + Number(v.amount || 0), 0);
  }, [filteredVouchers]);

  const totalPaid = useMemo(() => {
    return filteredVouchers
      .filter(v => !isRejectedRecord(v.raw) && v.type === 'Payment')
      .reduce((sum, v) => sum + Number(v.amount || 0), 0);
  }, [filteredVouchers]);

  return (
    <div className="space-y-6">
      <PageHeader
        icon={isReceiptMode ? ArrowDownCircle : isPaymentMode ? ArrowUpCircle : Wallet}
        iconColor={isReceiptMode ? 'text-emerald-600 dark:text-emerald-400' : isPaymentMode ? 'text-violet-600 dark:text-violet-400' : 'text-blue-600 dark:text-blue-400'}
        title={pageTitle}
        subtitle={pageSubtitle}
        actions={
          <button
            disabled={isReadOnly}
            onClick={() => {
              if (!isReadOnly) {
                verifyAction('Create ' + newButtonLabel, () => {
                  resetForm();
                  setIsModalOpen(true);
                });
              }
            }}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : newButtonLabel}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} {newButtonLabel}
          </button>
        }
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden p-4 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="relative w-full md:max-w-xs shrink-0">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search party, voucher no..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
          <DateFilter ref={dateFilterRef} onFilterChange={setDateRange} />
        </div>

        {/* Summary Cards */}
        {isReceiptMode ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Received</p>
                <p className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                  {formatCurrency(totalReceived)}
                </p>
              </div>
              <SectionIcon icon={ArrowDownCircle} className="text-emerald-600 dark:text-emerald-400" size={20} />
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Receivables</p>
                <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                  {formatCurrency(totalReceivables)}
                </p>
              </div>
              <SectionIcon icon={CreditCard} className="text-emerald-600 dark:text-emerald-400" size={20} />
            </div>
          </div>
        ) : isPaymentMode ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Paid</p>
                <p className="text-xl font-bold font-mono text-rose-600 dark:text-rose-400 mt-1">
                  {formatCurrency(totalPaid)}
                </p>
              </div>
              <SectionIcon icon={ArrowUpCircle} className="text-rose-600 dark:text-rose-400" size={20} />
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Payables</p>
                <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                  {formatCurrency(totalPayables)}
                </p>
              </div>
              <SectionIcon icon={CreditCard} className="text-rose-600 dark:text-rose-400" size={20} />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Received</p>
                <p className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">{formatCurrency(totalReceived)}</p>
              </div>
              <SectionIcon icon={ArrowDownCircle} className="text-emerald-600 dark:text-emerald-400" size={20} />
            </div>
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Receivables</p>
                <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{formatCurrency(totalReceivables)}</p>
              </div>
              <SectionIcon icon={CreditCard} className="text-emerald-600 dark:text-emerald-400" size={20} />
            </div>
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Paid</p>
                <p className="text-xl font-bold font-mono text-rose-600 dark:text-rose-400 mt-1">{formatCurrency(totalPaid)}</p>
              </div>
              <SectionIcon icon={ArrowUpCircle} className="text-rose-600 dark:text-rose-400" size={20} />
            </div>
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Payables</p>
                <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{formatCurrency(totalPayables)}</p>
              </div>
              <SectionIcon icon={CreditCard} className="text-rose-600 dark:text-rose-400" size={20} />
            </div>
          </div>
        )}

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filteredVouchers.length === 0 ? (
          <EmptyState
            title={`No ${pageTitle} Vouchers Found`}
            message={
              searchQuery 
                ? `No vouchers match your search criteria.` 
                : isReceiptMode
                  ? "Create standalone receipt vouchers from customers to settle outstanding invoices or advance payments."
                  : isPaymentMode
                    ? "Create standalone payment vouchers to vendors to settle outstanding bills or advance payments."
                    : "Create standalone payments or receipts just like Tally Prime to settle outstanding balances."
            }
          />
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[850px]">
              <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6">Date</th>
                  <th className="py-3.5 px-6">Voucher No</th>
                  {!typeFilter && <th className="py-3.5 px-6">Type</th>}
                  <th className="py-3.5 px-6">Account (Bank/Cash)</th>
                  <th className="py-3.5 px-6">{partyColumnHeader}</th>
                  <th className="py-3.5 px-6 text-right">Amount</th>
                  <th className="py-3.5 px-6">Narration</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filteredVouchers.map((voucher, idx) => {
                  const isHighlighted = voucher.id === highlightedId;
                  const typeColOffset = !typeFilter ? 1 : 0;
                  const cDate = rowAnim.getColRecord(voucher, 0);
                  const cNo = rowAnim.getColRecord(voucher, 1);
                  const cType = rowAnim.getColRecord(voucher, 2);
                  const cAcc = rowAnim.getColRecord(voucher, 2 + typeColOffset);
                  const cParty = rowAnim.getColRecord(voucher, 3 + typeColOffset);
                  const cAmt = rowAnim.getColRecord(voucher, 4 + typeColOffset);
                  const cDesc = rowAnim.getColRecord(voucher, 5 + typeColOffset);
                  const isRejected = isRejectedRecord(cNo.raw);
                  return (
                    <tr 
                      key={voucher.id} 
                      ref={(el) => {
                        rowAnim.registerRowRef(voucher.id, el);
                        if (el && isHighlighted) {
                          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }}
                      className={`border-b border-slate-100 dark:border-slate-800/80 transition-colors cursor-pointer ${
                        isRejected
                          ? 'bg-rose-50/75 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/35'
                          : isHighlighted
                            ? 'bg-blue-50/60 dark:bg-blue-950/30 hover:bg-blue-50/80 dark:hover:bg-blue-950/40 text-slate-900 dark:text-white font-semibold'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      } ${rowAnim.getRowClassName(voucher.id, idx, isRejected)}`}
                      onClick={() => setHighlightedId(voucher.id)}
                    >
                      <td className={`py-4 px-6 font-mono text-sm text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(voucher.id, 0)}`}>{formatDate(cDate.date)}</td>
                      <td className={`py-4 px-6 font-semibold font-mono text-sm text-slate-900 dark:text-white ${rowAnim.getColCellClass(voucher.id, 1)}`}>
                        <div className="flex items-center gap-2">
                          <span>{cNo.voucher_no}</span>
                          {isRejected && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60">
                              Rejected
                            </span>
                          )}
                        </div>
                      </td>
                      {!typeFilter && (
                        <td className={`py-4 px-6 whitespace-nowrap ${rowAnim.getColCellClass(voucher.id, 2)}`}>
                          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${
                            cType.type === 'Receipt' 
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200/60 dark:border-emerald-900/40' 
                              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-200/60 dark:border-rose-900/40'
                          }`}>
                            {cType.type === 'Receipt' ? (
                              <ArrowDownCircle className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            ) : (
                              <ArrowUpCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                            )}
                            {cType.type}
                          </span>
                        </td>
                      )}
                      <td className={`py-4 px-6 capitalize text-slate-700 dark:text-slate-300 ${rowAnim.getColCellClass(voucher.id, 2 + typeColOffset)}`}>{cAcc.account}</td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white capitalize ${rowAnim.getColCellClass(voucher.id, 3 + typeColOffset)}`}>{cParty.party_name}</td>
                      <td className={`py-4 px-6 text-right font-mono font-bold text-slate-900 dark:text-white text-base tabular-nums ${rowAnim.getColCellClass(voucher.id, 4 + typeColOffset)}`}>
                        {formatCurrency(cAmt.amount)}
                      </td>
                      <td className={`py-4 px-6 text-slate-400 max-w-xs truncate text-xs ${rowAnim.getColCellClass(voucher.id, 5 + typeColOffset)}`} title={cDesc.description}>
                        {cDesc.description || '—'}
                      </td>
                      <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                        <ActionMenu
                          items={
                            isRejectedRecord(voucher.raw)
                              ? buildRejectedActionMenuItems({
                                  isReadOnly,
                                  onViewDetails: () => setDetailsModalVoucher(voucher),
                                  onViewHistory: () => setHistoryModalVoucher(voucher),
                                  onRestoreRejection: () => setRestoreDialog({ isOpen: true, voucher }),
                                  onMoveToRecycleBin: () => setRecycleDialog({ isOpen: true, voucher })
                                })
                              : [
                                  {
                                    label: 'Edit Voucher',
                                    icon: Edit,
                                    disabled: isReadOnly,
                                    onClick: () => handleEditVoucher(voucher)
                                  },
                                  {
                                    label: 'Delete Voucher',
                                    icon: Trash2,
                                    variant: 'danger',
                                    disabled: isReadOnly,
                                    onClick: () => handleDeleteVoucher(voucher)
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

      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={
          editingVoucher 
            ? `Edit ${editingVoucher.type} Voucher` 
            : isReceiptMode 
              ? "Receive Payment Entry" 
              : isPaymentMode 
                ? "Pay Supplier Entry" 
                : "Payment & Receipt Voucher Entry"
        }
        maxWidth="max-w-5xl"
      >
        <form onSubmit={handleSaveVoucher} className="p-6 space-y-4">
          {!typeFilter && (
            <div>
              <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block mb-2">Voucher Type</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => { setVoucherType('Receipt'); setPartyName(''); }}
                  className={`py-2.5 rounded-lg border text-xs font-bold transition-all flex items-center justify-center ${voucherType === 'Receipt' ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-500 text-emerald-700 dark:text-emerald-400' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'}`}
                >
                  <ArrowDownCircle className="w-4 h-4 mr-2" /> Receipt (Receive Money)
                </button>
                <button
                  type="button"
                  onClick={() => { setVoucherType('Payment'); setPartyName(''); }}
                  className={`py-2.5 rounded-lg border text-xs font-bold transition-all flex items-center justify-center ${voucherType === 'Payment' ? 'bg-rose-50 dark:bg-rose-950/20 border-rose-500 text-rose-700 dark:text-rose-400' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'}`}
                >
                  <ArrowUpCircle className="w-4 h-4 mr-2" /> Payment (Pay Money)
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Date</label>
              <div className="relative">
                <Calendar className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                <input
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg outline-none text-xs focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Account (Bank / Cash)</label>
              <div className="relative">
                <CreditCard className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  required
                  placeholder="e.g. Kotak Bank, SBI, Cash"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg outline-none text-xs focus:ring-2 focus:ring-primary/20 transition-all"
                  list="accounts-suggestions"
                />
                <datalist id="accounts-suggestions">
                  <option value="Cash" />
                  <option value="Kotak Bank" />
                  <option value="State Bank of India" />
                  <option value="HDFC Bank" />
                  <option value="ICICI Bank" />
                  <option value="Bank of Baroda" />
                </datalist>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">
                {voucherType === 'Receipt' ? 'Customer Name (Party)' : 'Vendor Name (Party)'}
              </label>
              <select
                required
                value={partyName}
                onChange={(e) => setPartyName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg outline-none text-xs focus:ring-2 focus:ring-primary/20 transition-all"
              >
                <option value="" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">Select Party</option>
                {voucherType === 'Receipt' ? (
                  customers.map((c: any) => <option key={c.id} value={c.name} className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">{c.name} {c.balance ? `(Bal: ${formatCurrency(c.balance)})` : ''}</option>)
                ) : (
                  vendors.map((v: any) => <option key={v.id} value={v.name} className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">{v.name} {v.balance ? `(Bal: ${formatCurrency(v.balance)})` : ''}</option>)
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Amount</label>
              <input
                type="number"
                step="0.01"
                required
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg outline-none text-xs focus:ring-2 focus:ring-primary/20 transition-all font-mono font-bold"
              />
            </div>
          </div>

          {partyName && (
            <div className="border border-slate-100 dark:border-slate-800 rounded-lg p-3.5 bg-slate-50/50 dark:bg-slate-900/50 space-y-2.5">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-1">
                <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">
                  {voucherType === 'Receipt' ? 'Pending Sales Invoices' : 'Pending Purchase Bills'}
                </span>
                <div className="flex items-center space-x-2 text-[10px] font-bold">
                  <span className="text-slate-500 dark:text-slate-400">
                    Outstanding: <span className="font-mono text-red-500 dark:text-red-400 font-bold">{formatCurrency(totalOutstanding)}</span>
                  </span>
                  {selectedBillIds.length > 0 && (
                    <span className="bg-primary/10 text-primary px-2 py-0.5 rounded">
                      {selectedBillIds.length} Selected
                    </span>
                  )}
                </div>
              </div>
              
              {loadingBills ? (
                <div className="py-4 flex items-center justify-center text-slate-400 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin mr-2 text-primary" /> Loading bills...
                </div>
              ) : partyBills.length === 0 ? (
                <div className="py-2 text-center text-xs text-slate-400 italic">
                  No previous pending bills found for this party.
                </div>
              ) : (
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1 divide-y divide-slate-100 dark:divide-slate-800">
                  {partyBills.map((b: any) => {
                    const isAlreadyPaid = Boolean(b.isPaid);
                    const isChecked = isAlreadyPaid || selectedBillIds.includes(b.id);
                    const billNo = b.invoice_number || b.bill_number;
                    const displayAmt = Number(b.outstanding ?? b.grand_total ?? 0);
                    return (
                      <label 
                        key={b.id} 
                        className={`flex items-center justify-between py-2 px-2.5 rounded-md text-[11px] transition-colors ${
                          isAlreadyPaid 
                            ? 'opacity-65 bg-slate-100/50 dark:bg-slate-800/20 cursor-not-allowed' 
                            : isChecked 
                              ? 'bg-primary/5 dark:bg-primary/10 cursor-pointer' 
                              : 'hover:bg-slate-100 dark:hover:bg-slate-800/50 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5">
                          <input 
                            type="checkbox" 
                            checked={isChecked}
                            disabled={isAlreadyPaid}
                            onChange={() => !isAlreadyPaid && handleBillToggle(b.id)}
                            className="w-3.5 h-3.5 rounded border-slate-300 text-primary focus:ring-primary dark:bg-slate-800 dark:border-slate-700 disabled:opacity-75 disabled:text-emerald-600"
                          />
                          <div className="flex flex-col">
                            <div className="flex items-center space-x-1.5">
                              <span className="font-semibold text-slate-900 dark:text-white font-mono">{billNo}</span>
                              {isAlreadyPaid && (
                                <span className="px-1.5 py-0.5 text-[8px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400 border border-emerald-200">
                                  Paid
                                </span>
                              )}
                            </div>
                            <span className="text-[9px] text-slate-400">{formatDate(b.date)}</span>
                          </div>
                        </div>
                        <span className="font-bold font-mono text-slate-950 dark:text-white">
                          {formatCurrency(isAlreadyPaid ? Number(b.grand_total || 0) : displayAmt)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Narration / Description</label>
            <div className="relative">
              <FileText className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <textarea
                placeholder="Enter transaction remarks..."
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full pl-9 pr-3 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg outline-none text-xs focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
          </div>

          <div className="flex justify-end space-x-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500 rounded-lg text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              Cancel
            </button>
            {!editingVoucher && (
              <button
                type="submit"
                onClick={() => setIsSaveAndNew(true)}
                disabled={saving}
                className="px-4 py-2 bg-emerald-600 text-white font-medium rounded-lg hover:bg-emerald-700 text-xs flex items-center shadow-sm disabled:opacity-50"
              >
                {saving && isSaveAndNew && <Loader2 className="w-3 h-3 animate-spin mr-1.5" />} Save & New
              </button>
            )}
            <button
              type="submit"
              onClick={() => setIsSaveAndNew(false)}
              disabled={saving}
              className="px-5 py-2 bg-primary text-white font-medium rounded-lg hover:bg-primary-dark text-xs flex items-center shadow-sm disabled:opacity-50"
            >
              {saving && !isSaveAndNew && <Loader2 className="w-3 h-3 animate-spin mr-1.5" />} {editingVoucher ? 'Save Changes' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, voucher: null })}
        onConfirm={confirmDelete}
        title={`Delete ${deleteDialog.voucher?.type || 'Voucher'}`}
        message={`Are you sure you want to permanently delete this ${deleteDialog.voucher?.type || 'voucher'}? This action is irreversible.`}
      />

      <ConfirmDialog
        isOpen={restoreDialog.isOpen}
        onClose={() => setRestoreDialog({ isOpen: false, voucher: null })}
        onConfirm={confirmRestoreRejectedVoucher}
        title={`Restore Rejected ${restoreDialog.voucher?.type || 'Voucher'}`}
        confirmLabel="Restore Rejection"
        variant="success"
        message={`Restore ${restoreDialog.voucher?.voucher_no}? This will re-activate the voucher and re-sync it to the Cashbook.`}
      />

      <ConfirmDialog
        isOpen={recycleDialog.isOpen}
        onClose={() => setRecycleDialog({ isOpen: false, voucher: null })}
        onConfirm={confirmMoveRejectedVoucherToRecycle}
        title="Move to Recycle Bin"
        confirmLabel="Move to Recycle Bin"
        variant="danger"
        message={`Move rejected voucher ${recycleDialog.voucher?.voucher_no} to the Recycle Bin? You can recover it later from Settings → Recycle Bin.`}
      />

      <RejectedEntryDetailsModal
        isOpen={!!detailsModalVoucher}
        onClose={() => setDetailsModalVoucher(null)}
        record={detailsModalVoucher}
        recordType="voucher"
      />

      <RejectedEntryHistoryModal
        isOpen={!!historyModalVoucher}
        onClose={() => setHistoryModalVoucher(null)}
        record={historyModalVoucher}
        recordType="voucher"
      />
    </div>
  );
};

export default Payments;
