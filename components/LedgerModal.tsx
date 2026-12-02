import React, { useState, useEffect, useMemo } from 'react';
import { X, ArrowUpRight, ArrowDownLeft, Calculator, Printer, History, Loader2 } from 'lucide-react';
import { formatCurrency, formatDate, getActiveCompanyId, normalizeBill, getEffectiveCompanyInfo, isTransactionForParty, isRejectedRecord } from '../utils/helpers';
import { supabase } from '../lib/supabase';
import PartyLedgerPrintModal from './PartyLedgerPrintModal';

interface LedgerModalProps {
  isOpen: boolean;
  onClose: () => void;
  party: any;
  type: 'customer' | 'vendor';
}

const LedgerModal: React.FC<LedgerModalProps> = ({ isOpen, onClose, party, type }) => {
  const [loading, setLoading] = useState(true);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [companyInfo, setCompanyInfo] = useState<any>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const cid = getActiveCompanyId();

  const handlePrint = () => {
    setIsPrintModalOpen(true);
  };

  const loadLedgerData = async () => {
    if (!party || !cid) return;
    setLoading(true);
    try {
      const partyId = party.id ? String(party.id) : null;

      // Safely fetch company details and fresh party record without throwing on 0 rows
      let freshParty: any = null;
      const { data: company } = await supabase.from('companies').select('*').eq('id', cid).maybeSingle();
      if (partyId) {
        const { data: vParty } = await supabase.from('vendors').select('*').eq('id', partyId).maybeSingle();
        if (vParty) {
          freshParty = vParty;
        } else {
          const { data: cParty } = await supabase.from('customers').select('*').eq('id', partyId).maybeSingle();
          freshParty = cParty;
        }
      }

      const activePartyRecord = freshParty || party;

      if (company) {
        const effective = getEffectiveCompanyInfo(company);
        setCompanyInfo({
          ...company,
          name: effective.name,
          gstin: effective.gstin,
          address: effective.address
        });
      }

      const [{ data: voucherData }, { data: salesData }] = await Promise.all([
        supabase.from('purchase_bills').select('*').eq('company_id', cid).eq('is_deleted', false),
        supabase.from('sales_invoices').select('*').eq('company_id', cid).eq('is_deleted', false)
      ]);

      const allVouchers = [
        ...(voucherData || []).map((v: any) => ({ ...normalizeBill(v), source: 'purchase_bills' })),
        ...(salesData || []).map((v: any) => ({ ...normalizeBill(v), source: 'sales_invoices' }))
      ].filter(Boolean);

      // Match strictly by permanent Party ID, aliases, or name linkages
      const partyTransactions = allVouchers.filter((v: any) => 
        isTransactionForParty(v, activePartyRecord)
      );

      // Auto-heal unlinked transactions so they permanently carry the party ID
      if (partyId) {
        for (const tx of partyTransactions) {
          if (!tx.party_id && tx.id && tx.source) {
            const table = tx.source === 'purchase_bills' ? 'purchase_bills' : 'sales_invoices';
            const col = tx.source === 'purchase_bills' ? 'vendor_id' : 'customer_id';
            supabase.from(table).update({ party_id: partyId, [col]: partyId }).eq('id', tx.id).then();
          }
        }
      }

      setTransactions(partyTransactions.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()));
    } catch (error) {
      console.error("Error loading ledger:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) loadLedgerData();
  }, [isOpen, party, cid]);

  const { ledgerRows, finalBalance } = useMemo(() => {
    if (!party) return { ledgerRows: [], finalBalance: 0 };
    const rows: any[] = [];
    
    const isDebtor = party.party_type === 'customer' || party.is_customer === true || type === 'customer';
    const openingBalanceVal = Number(party.balance) || 0;
    let runningBalance = isDebtor ? openingBalanceVal : -openingBalanceVal;

    // Opening Balance Row
    rows.push({
      date: '',
      transaction: 'Opening Balance',
      reference: '',
      debit: openingBalanceVal !== 0 ? (isDebtor ? openingBalanceVal : 0) : 0,
      credit: openingBalanceVal !== 0 ? (isDebtor ? 0 : openingBalanceVal) : 0,
      balance: runningBalance
    });

    interface LedgerEvent {
      date: string;
      transaction: string;
      reference: string;
      debit: number;
      credit: number;
      sortTime: number;
    }

    const events: LedgerEvent[] = [];

    transactions.forEach(t => {
      if (isRejectedRecord(t)) return;
      const amount = Number(t.grand_total) || 0;
      const docNo = t.invoice_number || t.bill_number || t.challan_number || '';
      const tDate = t.date || '';
      const sortTime = tDate ? new Date(tDate).getTime() : 0;

      const isPaymentVoucher = t.items_raw?.is_payment_voucher === true || 
                               t.items?.is_payment_voucher === true ||
                               t.voucher_type === 'Receipt' || 
                               t.voucher_type === 'Payment' ||
                               t.items_raw?.voucher_type === 'Receipt' || 
                               t.items_raw?.voucher_type === 'Payment';

      const isReceipt = isPaymentVoucher && (
        t.items_raw?.voucher_type === 'Receipt' || 
        t.voucher_type === 'Receipt' || 
        t.source === 'sales_invoices' ||
        t.type === 'Sale' ||
        (t.invoice_number && t.invoice_number.startsWith('REC-'))
      );

      const isSale = !isPaymentVoucher && (t.type === 'Sale' || t.source === 'sales_invoices');

      if (isPaymentVoucher) {
        // Standalone Payment or Receipt Voucher
        const pDetailsRaw = t.items_raw?.payment_details || t.payment_details;
        const payments = Array.isArray(pDetailsRaw) ? pDetailsRaw : (pDetailsRaw ? [pDetailsRaw] : [{
          payment_amount: amount,
          payment_date: tDate,
          payment_method: 'Cash'
        }]);

        payments.forEach((p: any) => {
          const pAmount = Number(p.payment_amount) || amount;
          const pDate = p.payment_date || tDate;
          const pTime = pDate ? new Date(pDate).getTime() : sortTime;

          if (isReceipt) {
            // Receipt: Customer paid us -> Credits the party
            events.push({
              date: pDate,
              transaction: 'Receipt',
              reference: docNo,
              debit: 0,
              credit: pAmount,
              sortTime: pTime
            });
          } else {
            // Payment: We paid vendor -> Debits the party
            events.push({
              date: pDate,
              transaction: 'Payment',
              reference: docNo,
              debit: pAmount,
              credit: 0,
              sortTime: pTime
            });
          }
        });
      } else {
        // Sales Invoice or Purchase Bill
        if (isSale) {
          // Sales Invoice: Debits the customer
          events.push({
            date: tDate,
            transaction: 'Sales Invoice',
            reference: docNo,
            debit: amount,
            credit: 0,
            sortTime
          });
        } else {
          // Purchase Bill: Credits the vendor
          events.push({
            date: tDate,
            transaction: 'Purchase Bill',
            reference: docNo,
            debit: 0,
            credit: amount,
            sortTime
          });
        }

        // If the invoice/bill itself had payment(s) recorded against it (e.g. marked Paid directly)
        const pDetailsRaw = t.items_raw?.payment_details || t.payment_details;
        if (pDetailsRaw) {
          const pArray = Array.isArray(pDetailsRaw) ? pDetailsRaw : [pDetailsRaw];
          pArray.forEach((p: any) => {
            const pAmount = Number(p.payment_amount) || 0;
            if (pAmount > 0) {
              const pDate = p.payment_date || tDate;
              const pTime = pDate ? new Date(pDate).getTime() : sortTime;
              if (isSale) {
                events.push({
                  date: pDate,
                  transaction: 'Receipt',
                  reference: docNo ? `Ref: ${docNo}` : 'Receipt',
                  debit: 0,
                  credit: pAmount,
                  sortTime: pTime + 1
                });
              } else {
                events.push({
                  date: pDate,
                  transaction: 'Payment',
                  reference: docNo ? `Ref: ${docNo}` : 'Payment',
                  debit: pAmount,
                  credit: 0,
                  sortTime: pTime + 1
                });
              }
            }
          });
        }
      }
    });

    // Sort all events chronologically
    events.sort((a, b) => a.sortTime - b.sortTime);

    // Build ledger rows with sequential running balance
    events.forEach(evt => {
      runningBalance += (evt.debit - evt.credit);
      rows.push({
        date: evt.date,
        transaction: evt.transaction,
        reference: evt.reference,
        debit: evt.debit,
        credit: evt.credit,
        balance: runningBalance
      });
    });

    return { ledgerRows: rows, finalBalance: runningBalance };
  }, [transactions, party, type]);

  const totals = useMemo(() => {
    return ledgerRows.reduce((acc, row) => ({
      debit: acc.debit + (row.debit || 0),
      credit: acc.credit + (row.credit || 0)
    }), { debit: 0, credit: 0 });
  }, [ledgerRows]);

  // Dynamic Date Formatting for Indian Style Ledger
  const formatMmmYyDate = (dateStr: string) => {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const [y, m, d] = parts;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthIdx = parseInt(m) - 1;
    const mmm = months[monthIdx] || 'Apr';
    const yy = y.length === 4 ? y.substring(2) : y;
    return `${d.padStart(2, '0')}-${mmm}-${yy}`;
  };

  const formatLedgerDate = (isoStr: string) => {
    if (!isoStr) return '';
    const parts = isoStr.split('-');
    if (parts.length !== 3) return isoStr;
    const [y, m, d] = parts;
    return `${d.padStart(2, '0')}-${m.padStart(2, '0')}-${y}`;
  };

  const fromDateFormatted = useMemo(() => {
    if (transactions.length === 0) return '01-Apr-26';
    const dates = transactions.map(t => new Date(t.date).getTime()).filter(Boolean);
    if (dates.length === 0) return '01-Apr-26';
    const minDate = new Date(Math.min(...dates));
    return formatMmmYyDate(minDate.toISOString().split('T')[0]);
  }, [transactions]);

  const toDateFormatted = useMemo(() => {
    if (transactions.length === 0) return '31-Mar-27';
    const dates = transactions.map(t => new Date(t.date).getTime()).filter(Boolean);
    if (dates.length === 0) return '31-Mar-27';
    const maxDate = new Date(Math.max(...dates));
    return formatMmmYyDate(maxDate.toISOString().split('T')[0]);
  }, [transactions]);

  // Generate exactly 25 rows for the printed ledger
  const printRows = useMemo(() => {
    const list = [...ledgerRows];
    while (list.length < 25) {
      list.push({
        isPlaceholder: true,
        date: '',
        transaction: '',
        reference: '',
        debit: 0,
        credit: 0,
        balance: 0
      });
    }
    return list;
  }, [ledgerRows]);

  const debitSum = totals.debit;
  const creditSum = totals.credit;
  const netBalance = Math.abs(debitSum - creditSum);
  const isDebitHigher = debitSum > creditSum;

  if (!isOpen || !party) return null;

  return (
    <>
      {/* SCREEN MODAL VIEW (print:hidden) */}
      <div className="fixed inset-0 z-[550] flex items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-sm print:hidden">
        <div className="bg-white dark:bg-slate-900 w-full max-w-6xl h-full sm:h-[90vh] rounded-none sm:rounded-2xl shadow-2xl border-0 sm:border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
          {/* Header */}
          <div className="px-4 sm:px-8 py-4 sm:py-6 liquid-glass-header flex justify-between items-center shrink-0">
            <div className="flex items-center space-x-3 sm:space-x-4 overflow-hidden">
              <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-center shrink-0">
                <History className="w-5 h-5 sm:w-6 sm:h-6 text-orange-500 dark:text-orange-400" />
              </div>
              <div className="truncate">
                <h2 
                  style={{ fontFamily: 'Ubuntu', fontWeight: 'normal', lineHeight: '30px' }}
                  className="text-base sm:text-xl font-normal text-slate-900 dark:text-white capitalize tracking-tight truncate"
                >
                  {party.name} - Ledger
                </h2>
                <p className="text-[9px] sm:text-[11px] font-normal text-slate-400 dark:text-slate-500 uppercase tracking-widest mt-0.5 sm:mt-1">Statement of Accounts</p>
              </div>
            </div>
            <div className="flex items-center space-x-2 sm:space-x-3">
              <button 
                onClick={handlePrint}
                className="flex items-center space-x-2 px-3 sm:px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-all cursor-pointer"
              >
                <Printer className="w-4 h-4 text-primary" />
                <span className="hidden sm:inline">Print Ledger</span>
              </button>
              <button onClick={onClose} className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors">
                <X className="w-6 h-6" />
              </button>
            </div>
          </div>

          {/* Stats Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-slate-800 border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
            <div className="p-4 sm:p-6 flex flex-col items-center justify-center">
              <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-1 sm:mb-2">Total Debit</p>
              <p className="text-xl sm:text-2xl font-mono font-bold text-red-500">{formatCurrency(totals.debit)}</p>
            </div>
            <div className="p-4 sm:p-6 flex flex-col items-center justify-center">
              <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-1 sm:mb-2">Total Credit</p>
              <p className="text-xl sm:text-2xl font-mono font-bold text-emerald-500">{formatCurrency(totals.credit)}</p>
            </div>
            <div className="p-4 sm:p-6 flex flex-col items-center justify-center bg-slate-50/30 dark:bg-slate-800/20">
              <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-1 sm:mb-2">Net Balance</p>
              <p className={`text-xl sm:text-2xl font-mono font-bold ${finalBalance > 0 ? 'text-blue-600 dark:text-blue-400' : (finalBalance < 0 ? 'text-amber-600 dark:text-amber-500' : 'text-slate-400')}`}>
                {formatCurrency(Math.abs(finalBalance))}
                <span className="text-[10px] sm:text-xs ml-1 sm:ml-2 uppercase opacity-50 font-bold">
                  {finalBalance === 0 ? 'Nil' : (finalBalance > 0 ? 'Dr' : 'Cr')}
                </span>
              </p>
            </div>
          </div>

          {/* Table Content */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-8 bg-white dark:bg-slate-900 custom-scrollbar">
            {loading ? (
              <div className="h-full flex items-center justify-center">
                <Loader2 className="w-10 h-10 text-primary animate-spin opacity-20" />
              </div>
            ) : ledgerRows.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-300 dark:text-slate-700 italic">
                <Calculator className="w-16 h-16 opacity-5 mb-4" />
                <p className="text-sm font-medium">No ledger entries found for this party.</p>
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
                <table className="w-full text-xs border-collapse min-w-[800px]">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                      <th className="p-4 text-left w-32">Date</th>
                      <th className="p-4 text-left">Transaction</th>
                      <th className="p-4 text-left w-36">Reference</th>
                      <th className="p-4 text-right w-40">Debit</th>
                      <th className="p-4 text-right w-40">Credit</th>
                      <th className="p-4 text-right w-44 bg-slate-100/50 dark:bg-slate-800/50">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {ledgerRows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors group">
                        <td className="p-4 text-slate-500 dark:text-slate-400 font-medium">{row.date ? formatDate(row.date) : '-'}</td>
                        <td className="p-4">
                          <div className="flex items-center">
                            {row.debit > 0 ? (
                              <ArrowUpRight className="w-3.5 h-3.5 mr-2 text-red-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                            ) : (
                              <ArrowDownLeft className="w-3.5 h-3.5 mr-2 text-emerald-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                            )}
                            <span className="font-semibold text-slate-850 dark:text-slate-200">{row.transaction}</span>
                          </div>
                        </td>
                        <td className="p-4 text-left font-mono font-bold text-slate-600 dark:text-slate-400">{row.reference || '-'}</td>
                        <td className="p-4 text-right font-mono font-bold text-red-500/80">{row.debit > 0 ? formatCurrency(row.debit, false) : '-'}</td>
                        <td className="p-4 text-right font-mono font-bold text-emerald-500/80">{row.credit > 0 ? formatCurrency(row.credit, false) : '-'}</td>
                        <td className="p-4 text-right font-mono font-bold text-slate-900 dark:text-white bg-slate-50/30 dark:bg-slate-800/30">
                          {formatCurrency(Math.abs(row.balance), false)}
                          <span className={`text-[10px] ml-1.5 uppercase font-bold ${row.balance > 0 ? 'text-blue-600 dark:text-blue-400' : row.balance < 0 ? 'text-amber-600 dark:text-amber-500' : 'text-slate-400'}`}>
                            {row.balance === 0 ? 'Nil' : (row.balance > 0 ? 'Dr' : 'Cr')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-4 sm:px-8 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/30 flex flex-col sm:flex-row justify-between items-center shrink-0 gap-2">
            <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">Generated on {new Date().toLocaleString()}</p>
            <div className="flex items-center space-x-2">
               <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
               <span className="text-[9px] sm:text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-widest">Live Ledger Sync Active</span>
            </div>
          </div>
        </div>
      </div>

      {/* PIXEL-PERFECT PARTY LEDGER PRINT & PDF MODAL */}
      <PartyLedgerPrintModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        party={party}
        companyInfo={companyInfo}
        ledgerRows={ledgerRows}
      />
    </>
  );
};

export default LedgerModal;
