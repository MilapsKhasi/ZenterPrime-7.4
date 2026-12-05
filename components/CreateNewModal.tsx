import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  FileText, ReceiptText, ShoppingCart, ArrowDownCircle, ArrowUpCircle, 
  Users, UserPlus, Package, FolderPlus, Building, 
  BookOpen, Percent, Crown, Plus, X, Lock, ShieldAlert, Truck
} from 'lucide-react';
import Modal from './Modal';
import SalesInvoiceForm from './SalesInvoiceForm';
import BillForm from './BillForm';
import PaymentVoucherModal from './PaymentVoucherModal';
import PartyForm from './PartyForm';
import StockForm from './StockForm';
import DeliveryChallanForm from './DeliveryChallanForm';
import { useLicense } from '../context/LicenseContext';
import { getActiveCompanyId } from '../utils/helpers';
import { saveStockItemRecord } from '../utils/itemAlias';

interface CreateNewModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialView?: string;
}

export const CreateNewModal: React.FC<CreateNewModalProps> = ({ isOpen, onClose, initialView }) => {
  const navigate = useNavigate();
  const { isReadOnly, hasEntitlement } = useLicense();

  // Active sub-form or premium modal
  const [activeView, setActiveView] = useState<
    'list' | 'sales_invoice' | 'purchase_bill' | 'receive_payment' | 'make_payment' | 'customer' | 'vendor' | 'party' | 'stock_item' | 'delivery_challan' | 'premium_notice'
  >('list');

  React.useEffect(() => {
    if (isOpen) {
      if (initialView === 'cashbook') {
        onClose();
        navigate('/cashbook', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (initialView === 'additional_charges' || initialView === 'additional_charge') {
        onClose();
        navigate('/additional-charges', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (initialView && !isReadOnly) {
        setActiveView(initialView as any);
      } else {
        setActiveView('list');
      }
    }
  }, [isOpen, initialView, isReadOnly]);

  const [premiumNotice, setPremiumNotice] = useState<{ title: string; edition: string }>({
    title: '',
    edition: ''
  });

  const handleSelectOption = (type: string) => {
    if (isReadOnly) {
      return;
    }
    switch (type) {
      case 'sales_invoice':
        setActiveView('sales_invoice');
        break;
      case 'purchase_bill':
        setActiveView('purchase_bill');
        break;
      case 'receive_payment':
        setActiveView('receive_payment');
        break;
      case 'make_payment':
        setActiveView('make_payment');
        break;
      case 'customer':
        setActiveView('customer');
        break;
      case 'vendor':
        setActiveView('vendor');
        break;
      case 'stock_item':
        setActiveView('stock_item');
        break;
      case 'delivery_challan':
        setActiveView('delivery_challan');
        break;
      case 'purchase_order':
        if (!hasEntitlement('purchaseOrders')) {
          setPremiumNotice({ title: 'Purchase Orders', edition: 'Professional Edition' });
          setActiveView('premium_notice');
          return;
        }
        onClose();
        navigate('/purchase-orders', { state: { createNew: true, t: Date.now() } });
        break;
      case 'stock_group':
        if (!hasEntitlement('stockGroups')) {
          setPremiumNotice({ title: 'Stock Groups', edition: 'Professional Edition' });
          setActiveView('premium_notice');
          return;
        }
        onClose();
        navigate('/stock-groups', { state: { createNew: true, t: Date.now() } });
        break;
      case 'stock_godown':
        if (!hasEntitlement('godowns')) {
          setPremiumNotice({ title: 'Godowns', edition: 'Professional Edition' });
          setActiveView('premium_notice');
          return;
        }
        onClose();
        navigate('/godowns', { state: { createNew: true, t: Date.now() } });
        break;
      case 'cashbook':
        onClose();
        navigate('/cashbook', { state: { createNew: true, t: Date.now() } });
        break;
      case 'additional_charges':
      case 'additional_charge':
        onClose();
        navigate('/additional-charges', { state: { createNew: true, t: Date.now() } });
        break;
      default:
        break;
    }
  };

  const resetAll = () => {
    setActiveView('list');
    onClose();
  };

  const handleFormSuccess = () => {
    window.dispatchEvent(new Event('appSettingsChanged'));
    resetAll();
  };

  if (!isOpen) return null;

  return (
    <>
      {/* 1. Main Grouped Selection Modal */}
      {activeView === 'list' && (
        <Modal isOpen={isOpen} onClose={resetAll} title="Quick Create" maxWidth="max-w-2xl" skipEscWarning={true}>
          <div className="p-5 space-y-5">
            {isReadOnly && (
              <div className="p-4 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-xl space-y-1 text-xs">
                <div className="flex items-center space-x-2 font-bold text-rose-700 dark:text-rose-300">
                  <Lock className="w-4 h-4 text-rose-600" />
                  <span>Evaluation Expired — Read Only Mode</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  Your data is safe. Activate a Standard or Advanced License to continue creating new records in your workspace.
                </p>
              </div>
            )}
            {/* Sales Group */}
            <div>
              <div className="flex items-center space-x-2 pb-2 mb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-medium uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
                  Sales
                </span>
                <span className="h-[1px] flex-1 bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectOption('sales_invoice')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-emerald-100/60 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">Sales Invoice</h4>
                      <p className="text-[10px] text-slate-400">Create & issue bill to customer</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('receive_payment')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-emerald-100/60 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                      <ArrowDownCircle className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">Receive Payment</h4>
                      <p className="text-[10px] text-slate-400">Record money received</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('customer')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-emerald-100/60 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                      <Users className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">Customer</h4>
                      <p className="text-[10px] text-slate-400">Add new customer party</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('delivery_challan')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-emerald-100/60 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                      <Truck className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">Delivery Challan</h4>
                      <p className="text-[10px] text-slate-400">Issue delivery dispatch note</p>
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* Purchase Group */}
            <div>
              <div className="flex items-center space-x-2 pb-2 mb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-medium uppercase tracking-widest text-indigo-600 dark:text-indigo-400">
                  Purchase
                </span>
                <span className="h-[1px] flex-1 bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectOption('purchase_bill')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-indigo-500 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-indigo-100/60 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400">
                      <ReceiptText className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">Purchase Bill</h4>
                      <p className="text-[10px] text-slate-400">Record vendor purchase bill</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('make_payment')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-indigo-500 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-indigo-100/60 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400">
                      <ArrowUpCircle className="w-4 h-4 text-rose-500" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">Pay Supplier</h4>
                      <p className="text-[10px] text-slate-400">Record payment to vendor</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('vendor')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-indigo-500 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-indigo-100/60 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400">
                      <UserPlus className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">Vendor</h4>
                      <p className="text-[10px] text-slate-400">Add new vendor party</p>
                    </div>
                  </div>
                </button>

                {(() => {
                  const locked = !hasEntitlement('purchaseOrders');
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectOption('purchase_order')}
                      className={`flex items-center justify-between p-3 rounded-lg border text-left transition-all cursor-pointer group ${
                        locked
                          ? 'border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-slate-400 dark:text-slate-500 hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
                          : 'border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-indigo-500 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/20'
                      }`}
                    >
                      <div className="flex items-center space-x-3">
                        <div
                          className={`p-2 rounded-md ${
                            locked
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500'
                              : 'bg-indigo-100/60 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400'
                          }`}
                        >
                          <ShoppingCart className="w-4 h-4" />
                        </div>
                        <div>
                          <h4
                            className={`text-xs font-bold ${
                              locked
                                ? 'text-slate-400 dark:text-slate-500'
                                : 'text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400'
                            }`}
                          >
                            Purchase Order
                          </h4>
                          <p className="text-[10px] text-slate-400 dark:text-slate-500">Create new purchase order</p>
                        </div>
                      </div>
                      {locked && <Crown className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />}
                    </button>
                  );
                })()}
              </div>
            </div>

            {/* Stock Group */}
            <div>
              <div className="flex items-center space-x-2 pb-2 mb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-medium uppercase tracking-widest text-sky-600 dark:text-sky-400">
                  Stock
                </span>
                <span className="h-[1px] flex-1 bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectOption('stock_item')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-sky-500 hover:bg-sky-50/50 dark:hover:bg-sky-950/20 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-sky-100/60 dark:bg-sky-900/30 text-sky-600 dark:text-sky-400">
                      <Package className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-sky-600 dark:group-hover:text-sky-400">Stock Item</h4>
                      <p className="text-[10px] text-slate-400">Add new stock SKU or service</p>
                    </div>
                  </div>
                </button>

                {(() => {
                  const locked = !hasEntitlement('stockGroups');
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectOption('stock_group')}
                      className={`flex items-center justify-between p-3 rounded-lg border text-left transition-all cursor-pointer group ${
                        locked
                          ? 'border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-slate-400 dark:text-slate-500 hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
                          : 'border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-sky-500 hover:bg-sky-50/50 dark:hover:bg-sky-950/20'
                      }`}
                    >
                      <div className="flex items-center space-x-3">
                        <div
                          className={`p-2 rounded-md ${
                            locked
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500'
                              : 'bg-sky-100/60 dark:bg-sky-900/30 text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          <FolderPlus className="w-4 h-4" />
                        </div>
                        <div>
                          <h4
                            className={`text-xs font-bold ${
                              locked
                                ? 'text-slate-400 dark:text-slate-500'
                                : 'text-slate-800 dark:text-slate-200 group-hover:text-sky-600 dark:group-hover:text-sky-400'
                            }`}
                          >
                            Stock Group
                          </h4>
                          <p className="text-[10px] text-slate-400 dark:text-slate-500">Organize stock categories</p>
                        </div>
                      </div>
                      {locked && <Crown className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />}
                    </button>
                  );
                })()}

                {(() => {
                  const locked = !hasEntitlement('godowns');
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectOption('stock_godown')}
                      className={`flex items-center justify-between p-3 rounded-lg border text-left transition-all cursor-pointer group ${
                        locked
                          ? 'border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-slate-400 dark:text-slate-500 hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
                          : 'border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-sky-500 hover:bg-sky-50/50 dark:hover:bg-sky-950/20'
                      }`}
                    >
                      <div className="flex items-center space-x-3">
                        <div
                          className={`p-2 rounded-md ${
                            locked
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500'
                              : 'bg-sky-100/60 dark:bg-sky-900/30 text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          <Building className="w-4 h-4" />
                        </div>
                        <div>
                          <h4
                            className={`text-xs font-bold ${
                              locked
                                ? 'text-slate-400 dark:text-slate-500'
                                : 'text-slate-800 dark:text-slate-200 group-hover:text-sky-600 dark:group-hover:text-sky-400'
                            }`}
                          >
                            Stock Godown
                          </h4>
                          <p className="text-[10px] text-slate-400 dark:text-slate-500">Manage warehouse locations</p>
                        </div>
                      </div>
                      {locked && <Crown className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />}
                    </button>
                  );
                })()}
              </div>
            </div>

            {/* Others Group */}
            <div>
              <div className="flex items-center space-x-2 pb-2 mb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-medium uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Others
                </span>
                <span className="h-[1px] flex-1 bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectOption('cashbook')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-400 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      <BookOpen className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-slate-900 dark:group-hover:text-white">Cashbook</h4>
                      <p className="text-[10px] text-slate-400">Open cashbook ledger sheet</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectOption('additional_charges')}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-100 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-400 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      <Percent className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 group-hover:text-slate-900 dark:group-hover:text-white">Additional Charges</h4>
                      <p className="text-[10px] text-slate-400">Manage charges & discounts</p>
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* 2. Sub-Modals for creation */}
      {activeView === 'sales_invoice' && (
        <Modal isOpen={true} onClose={resetAll} title="New Sales Invoice" maxWidth="max-w-7xl">
          <SalesInvoiceForm
            onSubmit={(inv, shouldPrint, isSaveAndNew) => {
              if (!isSaveAndNew) resetAll();
              else window.dispatchEvent(new Event('appSettingsChanged'));
            }}
            onCancel={resetAll}
          />
        </Modal>
      )}

      {activeView === 'purchase_bill' && (
        <Modal isOpen={true} onClose={resetAll} title="New Purchase Bill" maxWidth="max-w-7xl">
          <BillForm
            onSubmit={(bill, isSaveAndNew) => {
              if (!isSaveAndNew) resetAll();
              else window.dispatchEvent(new Event('appSettingsChanged'));
            }}
            onCancel={resetAll}
          />
        </Modal>
      )}

      {(activeView === 'receive_payment' || activeView === 'make_payment') && (
        <PaymentVoucherModal
          isOpen={true}
          onClose={resetAll}
          initialType={activeView === 'receive_payment' ? 'Receipt' : 'Payment'}
          onSuccess={() => {
            window.dispatchEvent(new Event('appSettingsChanged'));
          }}
        />
      )}

      {(activeView === 'customer' || activeView === 'vendor' || activeView === 'party') && (
        <Modal
          isOpen={true}
          onClose={resetAll}
          title={activeView === 'vendor' ? 'Register New Vendor' : activeView === 'customer' ? 'Register New Customer' : 'Register New Party'}
          maxWidth="max-w-5xl"
        >
          <PartyForm
            defaultType={activeView === 'vendor' ? 'vendor' : 'customer'}
            onSubmit={(party, isSaveAndNew) => {
              window.dispatchEvent(new Event('appSettingsChanged'));
              window.dispatchEvent(new Event('partiesUpdated'));
              if (!isSaveAndNew) resetAll();
            }}
            onCancel={resetAll}
          />
        </Modal>
      )}

      {activeView === 'stock_item' && (
        <Modal isOpen={true} onClose={resetAll} title="Add New Stock Item" maxWidth="max-w-5xl">
          <StockForm
            onSubmit={async (item, isSaveAndNew) => {
              const cid = getActiveCompanyId();
              if (cid) {
                const res = await saveStockItemRecord({ companyId: cid, itemData: item });
                if (res.error) throw res.error;
              }
              window.dispatchEvent(new Event('stockUpdated'));
              window.dispatchEvent(new Event('appSettingsChanged'));
              if (!isSaveAndNew) resetAll();
            }}
            onCancel={resetAll}
          />
        </Modal>
      )}

      {activeView === 'delivery_challan' && (
        <Modal isOpen={true} onClose={resetAll} title="Create Delivery Challan" maxWidth="max-w-7xl">
          <DeliveryChallanForm
            onSubmit={handleFormSuccess}
            onCancel={() => setActiveView('list')}
          />
        </Modal>
      )}

      {/* 3. Premium Feature Lock Modal */}
      {activeView === 'premium_notice' && (
        <Modal isOpen={true} onClose={() => setActiveView('list')} title="Premium Feature" maxWidth="max-w-md">
          <div className="p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <Crown className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {premiumNotice.title} 👑
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                This feature is available in <span className="font-bold text-amber-600 dark:text-amber-400">{premiumNotice.edition}</span>.
              </p>
            </div>
            <div className="bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-lg border border-slate-100 dark:border-slate-800 text-left text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
              <div className="flex items-center space-x-2 font-semibold text-slate-900 dark:text-white">
                <Lock className="w-3.5 h-3.5 text-amber-500" />
                <span>Upgrade Workspace Edition</span>
              </div>
              <p className="text-[11px] text-slate-400">
                Unlock multi-warehouse godown management, stock grouping, delivery challans, and purchase orders seamlessly.
              </p>
            </div>
            <div className="flex justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setActiveView('list')}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                Back to List
              </button>
              <button
                type="button"
                onClick={resetAll}
                className="px-4 py-2 bg-primary text-white rounded-lg text-xs font-medium hover:bg-primary-dark transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
};

export default CreateNewModal;
