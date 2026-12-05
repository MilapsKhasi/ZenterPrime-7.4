
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Trash2, Loader2, ChevronDown, UserPlus, UserRoundPen, Undo2, Redo2, ToggleLeft, ToggleRight, FileText, Lock, Building2, Handshake, Printer, Crown } from 'lucide-react';
import { getActiveCompanyId, formatDate, parseDateFromInput, safeSupabaseSave, getSelectedLedgerIds, syncTransactionToCashbook, ensureStockItems, ensureParty, normalizeBill, getAppSettings, formatCurrency, toDisplayValue, READONLY_LEDGERS, fetchStockItemsWithBalance, getEffectiveCompanyInfo, isRejectedRecord, getLinkedPaymentStatus } from '../utils/helpers';
import { supabase, getAuthUser } from '../lib/supabase';
import { runAccountingTransaction } from '../lib/offlineTransaction';
import Modal from './Modal';
import PartyForm from './PartyForm';
import StockForm from './StockForm';
import ItemSelectDropdown from './ItemSelectDropdown';
import PaymentModal from './PaymentModal';
import { recordActivity } from '../utils/activityTracker';
import { InvoicePrintModal } from './InvoicePrintModal';
import { getDraft, saveDraft, clearDraft } from '../utils/draftManager';
import { saveStockItemRecord } from '../utils/itemAlias';
import { useCompany } from '../context/CompanyContext';
import { useLicense } from '../context/LicenseContext';

interface BillFormProps {
  initialData?: any;
  onSubmit: (bill: any, shouldPrint?: boolean, isSaveAndNew?: boolean) => void;
  onCancel: () => void;
  focusQtyField?: boolean;
  focusBillNumberField?: boolean;
}

const BillForm: React.FC<BillFormProps> = ({ initialData, onSubmit, onCancel, focusQtyField, focusBillNumberField }) => {
  const { activeCompany } = useCompany();
  const { hasEntitlement } = useLicense();
  const cid = activeCompany?.id || getActiveCompanyId();
  const appSettings = getAppSettings();
  const effectiveCompany = getEffectiveCompanyInfo();
  const canUsePartnerGstInvoicing = hasEntitlement('gstPartnerInvoicing');
  const canUseGst = effectiveCompany.canUseGst && (!effectiveCompany.isUrd || canUsePartnerGstInvoicing);
  const today = new Date().toISOString().split('T')[0];
  const manualOverrides = useRef<Set<string>>(new Set());

  const getInitialState = () => ({
    party_id: null,
    vendor_id: null,
    vendor_name: '', 
    bill_number: '', 
    po_number: '',
    purchase_order_id: null,
    date: today, 
    displayDate: formatDate(today), 
    gst_type: appSettings.gstType === 'IGST' ? 'Inter-State' : 'Intra-State',
    items: [{ id: Date.now().toString(), item_id: null, itemId: null, itemName: '', alias: '', hsnCode: '', qty: '', rate: '', discount: 0, discount_type: 'Percentage', tax_rate: 0, taxableAmount: 0, itemTotal: 0 }],
    total_without_gst: 0, 
    total_gst: 0, 
    duties_and_taxes: [], 
    round_off: 0, 
    grand_total: 0, 
    status: 'Pending',
    description: '',
    payment_details: null
  });

  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState<any>(getInitialState());
  const [history, setHistory] = useState<any[]>([]);
  const [future, setFuture] = useState<any[]>([]);
  const [isGstEnabled, setIsGstEnabled] = useState(canUseGst && appSettings.gstEnabled);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isDraftRestored, setIsDraftRestored] = useState(false);

  const isFromPurchaseOrder = Boolean(initialData?.purchase_order_id || (!initialData?.id && initialData?.po_number));
  const draftKey = `bill_${cid}_${initialData?.id || (initialData?.purchase_order_id ? `po_${initialData.purchase_order_id}` : 'new')}`;

  // Auto-save draft on form changes (skip auto-drafting when converting from a PO so PO prefill always stays fresh)
  useEffect(() => {
    if (!cid || isFromPurchaseOrder) return;
    const isMeaningful = formData.vendor_name?.trim() || 
      formData.bill_number?.trim() ||
      formData.items?.some((it: any) => it.itemName?.trim() || it.alias?.trim() || it.qty || it.rate) || 
      formData.description?.trim();
    if (isMeaningful) {
      saveDraft(draftKey, formData);
    }
  }, [formData, draftKey, cid, isFromPurchaseOrder]);

  const updateFormData = useCallback((next: any, skipHistory = false) => {
    if (!skipHistory) {
      setHistory(prev => [...prev, formData].slice(-50));
      setFuture([]);
    }
    setFormData(next);
  }, [formData]);

  const undo = useCallback(() => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setFuture(f => [formData, ...f]);
    setHistory(h => h.slice(0, -1));
    setFormData(prev);
  }, [history, formData]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setHistory(h => [...h, formData]);
    setFuture(f => f.slice(1));
    setFormData(next);
  }, [future, formData]);

  const formRef = useRef<HTMLFormElement>(null);

  const [vendors, setVendors] = useState<any[]>([]);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [vendorModal, setVendorModal] = useState({ isOpen: false, initialData: null, prefilledName: '' });
  const [itemModal, setItemModal] = useState<{ isOpen: boolean; rowIdx: number | null; initialData?: any }>({ isOpen: false, rowIdx: null });
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const shouldPrintRef = useRef(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (vendorModal.isOpen || itemModal.isOpen) return;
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
            else formRef.current.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, vendorModal.isOpen, itemModal.isOpen]);

  // Auto focus & select bill number, qty field, or first field on mount
  useEffect(() => {
    const timer = setTimeout(() => {
      if (formRef.current) {
        if (focusBillNumberField) {
          const billNoInp = formRef.current.querySelector<HTMLInputElement>('[data-focus="bill-number-input"]');
          if (billNoInp) {
            billNoInp.focus();
            billNoInp.select();
            return;
          }
        }

        if (focusQtyField) {
          const qtyInp = formRef.current.querySelector<HTMLInputElement>('[data-focus="qty-input"]');
          if (qtyInp) {
            qtyInp.focus();
            qtyInp.select();
            return;
          }
        }

        const focusableInputs = formRef.current.querySelectorAll<
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');

        if (focusableInputs.length > 0) {
          const firstInput = focusableInputs[0];
          firstInput.focus();
          if (
            'select' in firstInput &&
            typeof (firstInput as HTMLInputElement).select === 'function' &&
            !['date', 'checkbox', 'radio', 'file'].includes(firstInput.type)
          ) {
            (firstInput as HTMLInputElement).select();
          }
        }
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [focusQtyField, focusBillNumberField]);

  const parseNumber = (val: string) => {
    if (!val) return 0;
    const clean = val.toString().replace(/[^0-9.-]/g, '');
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  };

  const formatWhileTyping = (val: string) => {
    if (val === '') return '';
    const clean = val.replace(/[^0-9.]/g, '');
    if (clean === '') return '';
    const parts = clean.split('.');
    let formatted = new Intl.NumberFormat('en-IN').format(parseFloat(parts[0]));
    if (parts.length > 1) formatted += `.${parts[1].slice(0, 2)}`;
    return val.startsWith('-') ? `-${formatted}` : formatted;
  };

  const recalculate = (state: any, sourceField?: string, sourceDutyId?: string, sourceVal?: any, overrideGstEnabled?: boolean) => {
    const currentGstEnabled = canUseGst && (overrideGstEnabled !== undefined ? overrideGstEnabled : isGstEnabled);
    let taxable = state.total_without_gst;
    let gst = state.total_gst;
    let autoGstSum = gst;

    if (sourceDutyId) manualOverrides.current.add(sourceDutyId);

    if (sourceField === 'total_without_gst') {
      taxable = parseNumber(sourceVal);
    } else if (sourceField === 'total_gst') {
      gst = parseNumber(sourceVal);
      autoGstSum = gst;
    } else if (!sourceDutyId) {
      taxable = 0;
      gst = 0;
      autoGstSum = 0;
      const updatedItems = (state.items || []).map((item: any) => {
        const q = parseNumber(item.qty.toString());
        const r = parseNumber(item.rate.toString());
        const d = parseFloat(item.discount) || 0;
        const dt = item.discount_type || 'Percentage';
        const t = parseFloat(item.tax_rate) || 0;
        
        const baseAmount = q * r;
        let discountAmount = 0;
        if (dt === 'Percentage') {
          discountAmount = baseAmount * (d / 100);
        } else {
          discountAmount = d;
        }
        
        // Ensure discount does not exceed baseAmount
        discountAmount = Math.min(discountAmount, baseAmount);
        
        const taxableVal = baseAmount - discountAmount;
        const gstAmt = currentGstEnabled ? taxableVal * (t / 100) : 0;
        const itemSubtotal = taxableVal + gstAmt; 
        
        taxable += taxableVal;
        autoGstSum += gstAmt;
        gst += gstAmt;
        return { ...item, taxableAmount: taxableVal, itemTotal: itemSubtotal };
      });
      state.items = updatedItems;
    }

    // Dynamic injection/correction of CGST, SGST, IGST in duties_and_taxes if they are missing
    let duties = [...(state.duties_and_taxes || [])];
    
    // Always filter out existing CGST, SGST, IGST to prevent double calculation or duplicate items
    duties = duties.filter((d: any) => !['CGST', 'SGST', 'IGST'].includes(d.name));

    if (currentGstEnabled && appSettings.gstEnabled) {
      // Determine required GST ledgers based on state.gst_type (default to Intra-State mappings if not set)
      const currentGstType = state.gst_type || (appSettings.gstType === 'IGST' ? 'Inter-State' : 'Intra-State');
      const requiredNames = currentGstType === 'Inter-State' ? ['IGST'] : ['CGST', 'SGST'];
      
      requiredNames.forEach(name => {
        duties.push({
          id: 'virtual_' + name + '_' + Date.now(),
          name: name,
          amount: 0,
          type: 'Charge',
          calc_method: 'Fixed',
          fixed_amount: 0,
          rate: 0,
          apply_on: 'Subtotal',
          is_default: true,
          is_deleted: false
        });
      });
    }
    state.duties_and_taxes = duties;

    let runningTotal = taxable;
    // If GST is enabled locally, but NOT globally, add gst directly to runningTotal
    if (currentGstEnabled && !appSettings.gstEnabled) {
      runningTotal += gst;
    }

    const updatedDuties = (state.duties_and_taxes || []).map((d: any) => {
      let calcAmt = d.amount || 0;
      if (sourceDutyId === d.id) {
        calcAmt = parseNumber(sourceVal);
      } else if (currentGstEnabled && appSettings.gstEnabled && (d.name === 'CGST' || d.name === 'SGST' || d.name === 'IGST')) {
          const currentGstType = state.gst_type || (appSettings.gstType === 'IGST' ? 'Inter-State' : 'Intra-State');
          if (currentGstType === 'Intra-State') {
              if (d.name === 'CGST' || d.name === 'SGST') calcAmt = autoGstSum / 2;
          } else if (currentGstType === 'Inter-State') {
              if (d.name === 'IGST') calcAmt = autoGstSum;
          }
      } else if (!manualOverrides.current.has(d.id)) {
        const base = d.apply_on === 'Net Total' ? (taxable + gst) : taxable;
        const rate = parseFloat(d.bill_rate !== undefined ? d.bill_rate : d.rate) || 0;
        const fixed = parseFloat(d.bill_fixed_amount !== undefined ? d.bill_fixed_amount : d.fixed_amount) || 0;
        const val = d.calc_method === 'Percentage' ? base * (rate / 100) : fixed;
        calcAmt = d.type === 'Deduction' ? -Math.abs(val) : Math.abs(val);
      }

      // Ensure deduction is always treated as a negative adjustment (subtraction)
      if (d.type === 'Deduction' && calcAmt > 0) {
        calcAmt = -calcAmt;
      }

      runningTotal += calcAmt;
      return { ...d, amount: calcAmt };
    });

    const rounded = parseFloat(runningTotal.toFixed(2));
    const ro = 0; // Removing automatic rounding as per "exact logic" request

    return { ...state, total_without_gst: parseFloat(taxable.toFixed(2)), total_gst: parseFloat(gst.toFixed(2)), duties_and_taxes: updatedDuties, round_off: ro, grand_total: rounded };
  };

  const refreshMasterLists = useCallback(async () => {
    if (!cid) return;
    const { data: vendorData } = await supabase.from('vendors').select('*').eq('company_id', cid).eq('is_deleted', false).order('name');
    const { data: legacyCustomers } = await supabase.from('customers').select('*').eq('company_id', cid).eq('is_deleted', false).order('name');

    const partyMap = new Map();
    (legacyCustomers || []).forEach((c: any) => {
      const key = c.name ? c.name.trim().toUpperCase() : c.id;
      partyMap.set(key, { ...c, party_type: c.party_type || 'customer', is_customer: true });
    });
    (vendorData || []).forEach((p: any) => {
      const key = p.name ? p.name.trim().toUpperCase() : p.id;
      partyMap.set(key, p);
    });

    const allParties = Array.from(partyMap.values());
    const purchaseParties = allParties.filter((p: any) => {
      const pType = (p.party_type || '').toLowerCase();
      return pType === 'vendor' || pType === 'both' || (p.is_customer === false && pType !== 'customer');
    });

    const stockData = await fetchStockItemsWithBalance(cid);
    setVendors(purchaseParties);
    setStockItems(stockData || []);
    return stockData || [];
  }, [cid]);

  const loadDependencies = async () => {
    if (!cid) return;
    const loadedStockItems = await refreshMasterLists();
    
    const { data: allDuties } = await supabase.from('duties_taxes').select('*').eq('company_id', cid).eq('is_deleted', false);
    const selectedIds = getSelectedLedgerIds();
    // Filter out GST category ledgers from active/manual duties so users CANNOT select them in Purchase
    const isGstLedger = (name: string) => {
      const upper = name.toUpperCase();
      return upper.includes('CGST') || upper.includes('SGST') || upper.includes('IGST') || upper.includes('GST');
    };
    const isApplicableToPurchase = (d: any) => {
      if (!d.applicable_to) return true;
      const app = d.applicable_to.toLowerCase().trim();
      return app === 'purchase bills' || app === 'both' || app === 'purchase' || app === 'purchase bill';
    };
    const activeDuties = (allDuties || [])
      .filter((d: any) => !isGstLedger(d.name))
      .filter((d: any) => isApplicableToPurchase(d))
      .filter((d: any) => d.is_default || selectedIds.includes(d.id));

    const savedDraft = isFromPurchaseOrder ? null : getDraft(draftKey);
    if (savedDraft) {
      const pDetails = savedDraft.payment_details;
      const pArr = Array.isArray(pDetails) ? pDetails : (pDetails ? [pDetails] : []);
      const directPaid = pArr.reduce((sum: number, p: any) => sum + (Number(p?.payment_amount) || 0), 0);
      setFormData(!initialData?.id && directPaid <= 0 ? { ...savedDraft, status: 'Pending' } : savedDraft);
      setIsDraftRestored(true);
    } else if (!initialData) {
      setFormData((prev: any) => {
        if (prev.duties_and_taxes.length > 0) return prev;
        return recalculate({ ...prev, duties_and_taxes: activeDuties.map((d: any) => ({ ...d, amount: 0 }))});
      });
    } else {
        const normalized = normalizeBill(initialData);
        normalized.items_raw?.duties_and_taxes?.forEach((d:any) => { if(d.amount !== 0) manualOverrides.current.add(d.id); });

        // For Purchase Orders converted to Purchase Bill, hydrate default stock tax_rate if not specified
        const enrichedItems = (normalized.items || []).map((it: any) => {
          if (isFromPurchaseOrder && (!it.tax_rate || Number(it.tax_rate) === 0)) {
            const matchedStock = (loadedStockItems || []).find((s: any) =>
              (it.item_id && String(s.id) === String(it.item_id)) ||
              (it.itemName && s.name?.trim().toUpperCase() === it.itemName.trim().toUpperCase())
            );
            if (matchedStock && Number(matchedStock.tax_rate) > 0) {
              return { ...it, tax_rate: Number(matchedStock.tax_rate), tax: Number(matchedStock.tax_rate) };
            }
          }
          return it;
        });

        const hasGstInSavedItems = enrichedItems.some((it: any) => parseFloat(it.tax_rate) > 0) || normalized.total_gst > 0;
        const isGst = canUseGst && appSettings.gstEnabled && (hasGstInSavedItems || normalized.total_gst > 0 || isFromPurchaseOrder);
        setIsGstEnabled(isGst);

        // Map old or saved gst_type if they are in older formats like 'CGST - SGST' or 'IGST' to the new 'Intra-State' / 'Inter-State' modes
        let savedGstType = normalized?.items_raw?.gst_type || normalized?.gst_type;
        if (savedGstType === 'CGST - SGST') savedGstType = 'Intra-State';
        else if (savedGstType === 'IGST') savedGstType = 'Inter-State';
        if (!savedGstType) savedGstType = appSettings.gstType === 'IGST' ? 'Inter-State' : 'Intra-State';

        setFormData(recalculate({ 
          ...getInitialState(), 
          ...normalized,
          items: enrichedItems.length > 0 ? enrichedItems : getInitialState().items,
          po_number: initialData?.po_number || normalized.po_number || '',
          purchase_order_id: initialData?.purchase_order_id || normalized.purchase_order_id || null,
          description: normalized.description || '', 
          displayDate: formatDate(normalized.date), 
          gst_type: savedGstType,
          duties_and_taxes: initialData?.id
            ? (normalized.items_raw?.duties_and_taxes || [])
            : activeDuties.map((d: any) => ({ ...d, amount: 0 })),
          payment_details: normalized.items_raw?.payment_details || null
        }, undefined, undefined, undefined, isGst));
    }
  };

  useEffect(() => { loadDependencies(); }, [initialData, cid]);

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

  const selectStockItemForBillRow = (idx: number, selected: any) => {
    const newItems = [...formData.items];
    let purchaseRate = '0';
    if (selected && selected.rate !== undefined && selected.rate !== null && selected.rate !== '') {
      const numericRate = Number(selected.rate);
      if (!isNaN(numericRate) && numericRate > 0) {
        purchaseRate = selected.rate.toString();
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
      rate: purchaseRate,
      tax_rate: selected.tax_rate || 0
    };
    setFormData(recalculate({ ...formData, items: newItems }));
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
        selectStockItemForBillRow(itemModal.rowIdx, insertedItem);
      }

      setItemModal({ isOpen: false, rowIdx: null });
    } catch (err: any) {
      alert("Error saving stock item: " + err.message);
    }
  };

  const updateItemRow = (idx: number, field: string, val: any) => {
    const newItems = [...formData.items];
    newItems[idx] = { ...newItems[idx], [field]: val };
    if (field === 'itemName') {
      const selected = stockItems.find(s => s.name.toLowerCase().trim() === val.toLowerCase().trim());
      if (selected) {
        selectStockItemForBillRow(idx, selected);
        return;
      }
    }
    setFormData(recalculate({ ...formData, items: newItems }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (isRejectedRecord(initialData)) {
      return alert('This purchase bill is Rejected and cannot be edited.');
    }
    if (!formData.vendor_name || !formData.bill_number) return alert("Required: Vendor and Bill No");
    if (!canUseGst && (isGstEnabled || formData.total_gst > 0)) {
      alert("Notice: As an Unregistered (URD) firm without a registered partner, you cannot enter purchase bills enabled with GST. Please partner with a registered firm in Settings or enter a GSTIN.");
      return;
    }
    setLoading(true);
    try {
      const user = await getAuthUser();
      if (user) recordActivity(user.id, user.email || '');

      const trimmedVendorName = (formData.vendor_name || '').trim().toUpperCase();
      const selectedParty = vendors.find(v => 
        v.name?.trim().toUpperCase() === trimmedVendorName || 
        (formData.vendor_id && String(v.id) === String(formData.vendor_id))
      );
      const resolvedPartyId = formData.vendor_id || selectedParty?.id || null;

      const normalizedLineItems = formData.items.map((it: any) => {
        const matchingStock = stockItems.find(s => 
          s.name?.trim().toUpperCase() === (it.itemName || '').trim().toUpperCase() || 
          (it.item_id && String(s.id) === String(it.item_id))
        );
        const itemId = it.item_id || it.itemId || matchingStock?.id || null;
        return {
          ...it,
          item_id: itemId,
          itemId: itemId,
          stock_item_id: itemId
        };
      });

      const pArr = Array.isArray(formData.payment_details)
        ? formData.payment_details
        : (formData.payment_details ? [formData.payment_details] : []);
      const directPaid = pArr.reduce((sum: number, p: any) => sum + (Number(p?.payment_amount) || 0), 0);
      const grandTotalVal = Number(formData.grand_total || 0);

      let resolvedStatus: string = (directPaid > 0 && grandTotalVal > 0 && directPaid >= grandTotalVal - 0.01)
        ? 'Paid'
        : 'Pending';

      const itemsMeta = {
          party_id: resolvedPartyId,
          vendor_id: resolvedPartyId,
          po_number: (formData.po_number || '').trim().toUpperCase(),
          purchase_order_id: formData.purchase_order_id || null,
          line_items: normalizedLineItems,
          duties_and_taxes: formData.duties_and_taxes,
          gst_type: formData.gst_type,
          payment_details: formData.payment_details,
          partner_company: effectiveCompany.partnerCompany
      };

      if (initialData?.id) {
        try {
          const { data: allPurchaseRows } = await supabase
            .from('purchase_bills')
            .select('*')
            .eq('company_id', cid)
            .eq('is_deleted', false);
          const activeVouchers = (allPurchaseRows || [])
            .map((row: any) => {
              const norm = normalizeBill(row);
              return norm ? { ...norm, type: 'Purchase' } : null;
            })
            .filter((row: any) => row && !isRejectedRecord(row) && row.items_raw?.is_payment_voucher === true);
          resolvedStatus = getLinkedPaymentStatus(
            {
              id: initialData.id,
              type: 'Purchase',
              vendor_name: trimmedVendorName,
              bill_number: formData.bill_number,
              grand_total: grandTotalVal,
              items: itemsMeta,
              items_raw: itemsMeta
            },
            activeVouchers
          ).status;
        } catch {
          // Keep direct-payment resolved status if offline
        }
      }

      const payload: any = {
          party_id: resolvedPartyId,
          vendor_id: resolvedPartyId,
          vendor_name: trimmedVendorName,
          bill_number: formData.bill_number,
          date: formData.date,
          total_without_gst: formData.total_without_gst,
          total_gst: formData.total_gst,
          grand_total: formData.grand_total,
          status: resolvedStatus,
          is_deleted: false,
          description: formData.description,
          round_off: formData.round_off,
          items: itemsMeta
      };
      
      const savedRes = await runAccountingTransaction(
        {
          operationType: initialData?.id ? 'purchase_bill_update' : 'purchase_bill_create',
          workspaceId: cid,
          userId: user?.id
        },
        async () => {
          const res = await safeSupabaseSave('purchase_bills', payload, initialData?.id);
          await ensureStockItems(normalizedLineItems, cid);
          await ensureParty(trimmedVendorName, 'vendor', cid, resolvedPartyId || undefined);
          if (directPaid > 0 && payload.status === 'Paid' && res.data) {
            await syncTransactionToCashbook(res.data[0]);
          }
          return res;
        }
      );
      clearDraft(draftKey);
      setIsDraftRestored(false);
      window.dispatchEvent(new Event('appSettingsChanged'));
      window.dispatchEvent(new Event('partiesUpdated'));
      window.dispatchEvent(new Event('stockUpdated'));
      const shouldPrint = shouldPrintRef.current;
      const finalBill = (savedRes?.data && savedRes.data[0]) ? savedRes.data[0] : payload;
      onSubmit(finalBill, shouldPrint, isSaveAndNew);
      if (isSaveAndNew) {
        setFormData(getInitialState());
        setIsGstEnabled(canUseGst && appSettings.gstEnabled);
        manualOverrides.current = new Set();
        loadDependencies();
      }
    } catch (err: any) { alert("Error: " + err.message); } finally { setLoading(false); }
  };

  const handleDiscardDraft = () => {
    clearDraft(draftKey);
    setIsDraftRestored(false);
    manualOverrides.current = new Set();
    if (initialData) {
      const normalized = normalizeBill(initialData);
      setFormData(recalculate({ ...getInitialState(), ...normalized }));
    } else {
      setFormData(getInitialState());
      loadDependencies();
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 w-full flex flex-col">
      <Modal isOpen={vendorModal.isOpen} onClose={() => setVendorModal({ ...vendorModal, isOpen: false })} title="Party Master" maxWidth="max-w-5xl">
        <PartyForm defaultType="vendor" initialData={vendorModal.initialData} prefilledName={vendorModal.prefilledName} onSubmit={(v) => { setVendorModal({ ...vendorModal, isOpen: false }); refreshMasterLists(); }} onCancel={() => setVendorModal({ ...vendorModal, isOpen: false })} />
      </Modal>

      <Modal isOpen={itemModal.isOpen} onClose={() => setItemModal({ isOpen: false, rowIdx: null })} title={itemModal.initialData ? "Edit Stock Item" : "Create New Item"} maxWidth="max-w-5xl">
        <StockForm initialData={itemModal.initialData} onSubmit={handleSaveNewStockItem} onCancel={() => setItemModal({ isOpen: false, rowIdx: null })} />
      </Modal>

      <PaymentModal 
        isOpen={showPaymentModal} 
        onClose={() => {
          setShowPaymentModal(false);
          if (!formData.payment_details || formData.payment_details.length === 0) setFormData({ ...formData, status: 'Pending' });
        }} 
        onSubmit={(payments) => {
          const paidSum = (Array.isArray(payments) ? payments : []).reduce((s: number, p: any) => s + (Number(p?.payment_amount) || 0), 0);
          const isFullyPaid = Number(formData.grand_total || 0) > 0 && paidSum >= Number(formData.grand_total || 0) - 0.01;
          setFormData({ ...formData, payment_details: payments, status: isFullyPaid ? 'Paid' : 'Pending' });
          setShowPaymentModal(false);
        }}
        billNumber={formData.bill_number || 'New'}
        totalAmount={formData.grand_total}
        initialPayments={Array.isArray(formData.payment_details) ? formData.payment_details : (formData.payment_details ? [formData.payment_details] : [])}
      />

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
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center space-x-3 flex-wrap gap-y-2">
            {!canUseGst ? (
              <>
                <div className="flex items-center space-x-1.5 px-3 py-1.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-300" title="This company is an Unregistered (URD) firm. Bills are entered without GST.">
                  <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Non-GST Purchase Bill (URD Firm)</span>
                </div>
                {effectiveCompany.isUrd && !canUsePartnerGstInvoicing && (
                  <div
                    className="flex items-center space-x-2 px-3 py-1.5 bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 text-xs font-medium text-slate-400 dark:text-slate-500 cursor-not-allowed select-none"
                    title="Partner GST invoicing in an unregistered workspace requires Professional Plan"
                  >
                    <ToggleLeft className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    <span>Partner GST Mode</span>
                    <Crown className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                  </div>
                )}
              </>
            ) : effectiveCompany.isPartnered ? (
              <div className="flex items-center space-x-2 px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300" title="Connected with Registered Partner firm">
                <Building2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>RD Partner: <strong>{effectiveCompany.partnerCompany?.name}</strong> (GSTIN: {effectiveCompany.partnerCompany?.gstin})</span>
              </div>
            ) : null}

            {canUseGst && appSettings.gstEnabled && (
              <>
                <button type="button" onClick={() => {
                  const nextVal = !isGstEnabled;
                  setIsGstEnabled(nextVal);
                  setFormData(recalculate({ ...formData }, undefined, undefined, undefined, nextVal));
                }} className="flex items-center space-x-2 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors">
                  {isGstEnabled ? <ToggleRight className="w-5 h-5 text-primary" /> : <ToggleLeft className="w-5 h-5 text-slate-400" />}
                  <span>Enable GST</span>
                </button>
                <div className="h-4 w-[1px] bg-slate-200 dark:bg-slate-700" />
              </>
            )}
            <button type="button" onClick={undo} disabled={history.length === 0} className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors cursor-pointer" title="Undo (Ctrl+Z)">
              <Undo2 className="w-4 h-4" />
            </button>
            <button type="button" onClick={redo} disabled={future.length === 0} className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors cursor-pointer" title="Redo (Ctrl+Y)">
              <Redo2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Voucher Header Info: Date, Voucher Number, GST Mode, Party Name */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Date</label>
            <input 
              required 
              type="date" 
              value={formData.date || ''} 
              onChange={e => { const d = e.target.value; updateFormData({...formData, date: d, displayDate: formatDate(d)}); }} 
              className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs focus:border-primary" 
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Voucher Number</label>
            <input 
              required 
              data-focus="bill-number-input"
              value={toDisplayValue(formData.bill_number)} 
              onChange={e => updateFormData({...formData, bill_number: e.target.value})} 
              placeholder={focusBillNumberField ? 'Enter purchase bill number' : undefined}
              className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs uppercase font-medium focus:border-primary" 
            />
          </div>

          {canUseGst && appSettings.gstEnabled && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">GST Mode</label>
              <div className="relative">
                <select 
                  value={formData.gst_type || 'Intra-State'} 
                  onChange={e => {
                    const nextGstType = e.target.value;
                    updateFormData(recalculate({ ...formData, gst_type: nextGstType }));
                  }} 
                  className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs appearance-none cursor-pointer focus:border-primary"
                >
                  <option value="Intra-State" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">Intra-State (CGST + SGST)</option>
                  <option value="Inter-State" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">Inter-State (IGST)</option>
                </select>
                <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>
          )}

          <div className={`space-y-1.5 ${canUseGst && appSettings.gstEnabled ? '' : 'sm:col-span-2'}`}>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Party Name</label>
            <div className="flex gap-2">
              <input 
                required 
                list="vlist" 
                value={toDisplayValue(formData.vendor_name)} 
                onChange={e => updateFormData({...formData, vendor_name: e.target.value.toUpperCase()})} 
                placeholder="Select or enter vendor"
                className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs uppercase font-medium focus:border-primary" 
              />
              <button 
                type="button" 
                onClick={() => setVendorModal({ isOpen: true, initialData: vendors.find(v=>v.name===formData.vendor_name), prefilledName: formData.vendor_name })} 
                className="h-10 w-10 shrink-0 flex items-center justify-center border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                title="Add or Edit Party"
              >
                <UserRoundPen className="w-4 h-4" />
              </button>
            </div>
            <datalist id="vlist">{vendors.map(v => <option key={v.id} value={v.name} />)}</datalist>
          </div>
        </div>

        {(formData.po_number || formData.purchase_order_id) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Purchase Order Reference</label>
              <input 
                type="text"
                value={toDisplayValue(formData.po_number)} 
                onChange={e => updateFormData({...formData, po_number: e.target.value.toUpperCase()})} 
                placeholder="#PO-001"
                className="w-full h-10 px-3 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white outline-none text-xs uppercase font-semibold focus:border-primary" 
              />
            </div>
          </div>
        )}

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
                <th className="p-3 text-left w-24 border-r border-slate-200 dark:border-slate-700">HSN Code</th>
                <th className="p-3 text-right w-32 border-r border-slate-200 dark:border-slate-700">Rate</th>
                <th className="p-3 text-center w-24 border-r border-slate-200 dark:border-slate-700">Quantity</th>
                <th className="p-3 text-center w-40 border-r border-slate-200 dark:border-slate-700">Discount</th>
                {isGstEnabled && canUseGst && appSettings.gstEnabled && <th className="p-3 text-center w-24 border-r border-slate-200 dark:border-slate-700">GST %</th>}
                <th className="p-3 text-right w-32">Subtotal</th>
                <th className="w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {formData.items.map((it: any, idx: number) => {
                const base = parseNumber(it.qty) * parseNumber(it.rate);
                const discVal = parseFloat(it.discount) || 0;
                const isPerc = it.discount_type === 'Percentage';
                const equiv = isPerc ? (base * (discVal / 100)) : (base > 0 ? (discVal / base) * 100 : 0);

                return (
                  <tr key={it.id}>
                    <td className="p-0 border-r border-slate-100 dark:border-slate-800 min-w-[260px] sm:min-w-[380px]">
                      <ItemSelectDropdown
                        value={it.itemName}
                        itemId={it.item_id || it.itemId}
                        aliasValue={it.alias || ''}
                        onAliasChange={(val) => updateItemRow(idx, 'alias', val)}
                        stockItems={stockItems}
                        onSelect={(selectedItem) => selectStockItemForBillRow(idx, selectedItem)}
                        onAddNewItem={() => setItemModal({ isOpen: true, rowIdx: idx, initialData: null })}
                        onEditItem={(itemToEdit) => setItemModal({ isOpen: true, rowIdx: idx, initialData: itemToEdit })}
                        placeholder="Select Item"
                      />
                    </td>
                    <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                      <input 
                        value={toDisplayValue(it.hsnCode)} 
                        onChange={e => updateItemRow(idx, 'hsnCode', e.target.value)} 
                        className="w-full h-10 px-3 outline-none bg-transparent text-slate-500 dark:text-slate-400" 
                      />
                    </td>
                    <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                      <input 
                        value={toDisplayValue(it.rate)} 
                        onChange={e => updateItemRow(idx, 'rate', e.target.value)} 
                        className="w-full h-10 px-2 text-right outline-none font-semibold dark:text-white bg-transparent" 
                      />
                    </td>
                    <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                      <input 
                        data-focus={idx === 0 ? "qty-input" : undefined} 
                        value={toDisplayValue(it.qty)} 
                        onChange={e => updateItemRow(idx, 'qty', e.target.value)} 
                        className="w-full h-10 px-2 text-center outline-none font-semibold dark:text-white bg-transparent" 
                      />
                    </td>
                    <td className="p-0 border-r border-slate-100 dark:border-slate-800">
                      <div className="flex items-center h-10">
                        <input 
                          type="text" 
                          value={toDisplayValue(it.discount)} 
                          onChange={e => updateItemRow(idx, 'discount', e.target.value)} 
                          className="w-1/2 h-full px-2 text-right outline-none bg-transparent dark:text-white border-r border-slate-100 dark:border-slate-800" 
                        />
                        <select 
                          value={it.discount_type} 
                          onChange={e => updateItemRow(idx, 'discount_type', e.target.value)} 
                          className="w-1/2 h-full px-1 outline-none bg-transparent dark:text-white text-xs font-bold"
                        >
                          <option value="Percentage" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">%</option>
                          <option value="Amount" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">₹</option>
                        </select>
                      </div>
                      {discVal > 0 && (
                        <div className="px-2 pb-1 text-[10px] text-slate-400 text-right">
                          {isPerc ? `₹${equiv.toFixed(2)}` : `${equiv.toFixed(2)}%`}
                        </div>
                      )}
                    </td>
                    {isGstEnabled && canUseGst && appSettings.gstEnabled && (
                      <td className="p-0 border-r border-slate-100 dark:border-slate-800 text-center">
                        <select 
                          value={it.tax_rate} 
                          onChange={e => updateItemRow(idx, 'tax_rate', e.target.value)} 
                          className="w-full h-10 px-2 outline-none bg-transparent dark:text-white appearance-none text-center cursor-pointer"
                        >
                          <option value="0" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">0%</option>
                          <option value="5" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">5%</option>
                          <option value="12" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">12%</option>
                          <option value="18" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">18%</option>
                          <option value="28" className="bg-white dark:bg-slate-800 text-slate-900 dark:text-white">28%</option>
                        </select>
                      </td>
                    )}
                    <td className="p-3 text-right font-semibold text-slate-900 dark:text-slate-100">{formatCurrency(it.itemTotal, false)}</td>
                    <td className="text-center p-2">
                      <button 
                        type="button" 
                        onClick={() => updateFormData(recalculate({...formData, items: formData.items.filter((_: any, i: number) => i !== idx)}))} 
                        className="text-slate-400 hover:text-red-500 transition-colors cursor-pointer"
                        title="Remove Item"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button 
            type="button" 
            onClick={() => updateFormData(recalculate({...formData, items: [...formData.items, { id: Date.now().toString(), item_id: null, itemId: null, itemName: '', alias: '', hsnCode: '', qty: '', rate: '', discount: 0, discount_type: 'Percentage', tax_rate: 0, taxableAmount: 0, itemTotal: 0 }]}))} 
            className="w-full py-2.5 bg-slate-50 dark:bg-slate-800/50 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider hover:bg-slate-100 dark:hover:bg-slate-800 border-t border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
          >
            + Add New Row
          </button>
        </div>

        {/* Bottom Section: Remark on Left, Amount Fields on Right */}
        <div className="flex flex-col lg:flex-row justify-between items-start pt-4 border-t border-slate-200 dark:border-slate-800 gap-8">
          <div className="w-full lg:w-1/2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Remark</label>
            <textarea 
              value={toDisplayValue(formData.description)} 
              onChange={e => updateFormData({...formData, description: e.target.value})} 
              placeholder="Enter transaction remarks or terms..."
              className="w-full p-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs resize-none h-40 focus:border-primary" 
            />
          </div>

          <div className="flex flex-col items-end space-y-3 w-full lg:w-1/2">
            <div className="flex items-center justify-between w-full max-w-sm text-xs">
              <span className="text-slate-600 dark:text-slate-400 font-medium">Taxable Amount (Without GST)</span>
              <input 
                type="text" 
                value={formatWhileTyping(formData.total_without_gst.toString())} 
                readOnly 
                className="px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-right w-44 outline-none cursor-default" 
              />
            </div>

            <div className="flex items-center justify-between w-full max-w-sm text-xs">
              <span className="text-slate-600 dark:text-slate-400 font-medium">GST Amount</span>
              <input 
                type="text" 
                value={formatWhileTyping(formData.total_gst.toString())} 
                readOnly 
                className="px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-right w-44 outline-none cursor-default" 
              />
            </div>

            {formData.duties_and_taxes.map((d: any) => (
              <div key={d.id} className="flex items-center justify-between w-full max-w-sm text-xs">
                <span className="text-slate-600 dark:text-slate-400 font-medium">{d.name}</span>
                <input 
                  type="text" 
                  value={formatWhileTyping(d.amount.toString())} 
                  onFocus={(e) => { e.target.value = d.amount.toString(); e.target.select(); }} 
                  onBlur={(e) => { e.target.value = formatWhileTyping(d.amount.toString()) }} 
                  onChange={e => updateFormData(recalculate({...formData}, undefined, d.id, e.target.value))} 
                  className={`px-3 py-2 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-right w-44 outline-none ${(d.is_readonly || (isGstEnabled && canUseGst && appSettings.gstEnabled && (d.name === 'CGST' || d.name === 'SGST' || d.name === 'IGST'))) ? 'bg-slate-50 dark:bg-slate-800 cursor-default' : 'bg-white dark:bg-slate-800'}`}
                  readOnly={d.is_readonly || (isGstEnabled && canUseGst && appSettings.gstEnabled && (d.name === 'CGST' || d.name === 'SGST' || d.name === 'IGST'))}
                />
              </div>
            ))}

            <div className="flex items-center justify-between w-full max-w-sm text-xs border-t border-slate-200 dark:border-slate-800 pt-3">
              <span className="text-slate-900 dark:text-slate-100 font-bold text-sm">Net Total Bill</span>
              <span className="font-bold text-xl text-primary">{formatCurrency(formData.grand_total)}</span>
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
            type="button" 
            onClick={() => setShowPrintModal(true)} 
            disabled={loading} 
            className="h-10 px-5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Printer className="w-4 h-4 text-slate-600 dark:text-slate-400" />
            <span>Print Preview</span>
          </button>
          <button 
            type="submit" 
            onClick={() => { shouldPrintRef.current = false; setIsSaveAndNew(false); }} 
            disabled={loading} 
            className="h-10 px-5 bg-primary text-white hover:bg-primary-dark text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading && !shouldPrintRef.current && !isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{initialData?.id ? 'Update Bill' : 'Save'}</span>
          </button>
          <button 
            type="submit" 
            onClick={() => { shouldPrintRef.current = false; setIsSaveAndNew(true); }} 
            disabled={loading} 
            className="h-10 px-5 bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-900 dark:hover:bg-slate-600 text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading && isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Save & New</span>
          </button>
          <button 
            type="submit" 
            onClick={() => { shouldPrintRef.current = true; setIsSaveAndNew(false); }} 
            disabled={loading} 
            className="h-10 px-5 bg-primary text-white hover:bg-primary-dark text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading && shouldPrintRef.current && <Loader2 className="w-4 h-4 animate-spin" />}
            <Printer className="w-4 h-4" />
            <span>{initialData?.id ? 'Update & Print' : 'Save & Print'}</span>
          </button>
        </div>
      </form>

      <InvoicePrintModal 
        isOpen={showPrintModal} 
        onClose={() => setShowPrintModal(false)} 
        invoice={{
          ...formData,
          invoice_number: formData.bill_number || 'DRAFT',
          items: formData.items,
          items_raw: {
            line_items: formData.items,
            duties_and_taxes: formData.duties_and_taxes,
            payment_details: formData.payment_details
          }
        }} 
      />
    </div>
  );
};

export default BillForm;
