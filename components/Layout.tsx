
import React, { useState, useEffect, useRef } from 'react';
import { Outlet, useNavigate, useLocation, Link } from 'react-router-dom';
import { LayoutDashboard, Users, UserSquare2, BadgeIndianRupee, Package, BarChart3, Settings as SettingsIcon, ShoppingCart, ReceiptText, Percent, BookOpen, ChevronDown, Building2, Menu, LogOut, Edit, Trash2, Save, Plus, ShieldCheck, AlertTriangle, MonitorPlay, Wallet, Contact, FileText, ArrowDownCircle, ArrowUpCircle, ArrowDown, ArrowUp, FolderPlus, Building, Crown, Lock, Search, FileSpreadsheet, Truck, Sun, Moon, Download, Clock } from 'lucide-react';
import { supabase, getAuthUser } from '../lib/supabase';
import { useCompany } from '../context/CompanyContext';
import { useLicense } from '../context/LicenseContext';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import UpdateNotification from './UpdateNotification';
import CreateNewModal from './CreateNewModal';
import GlobalSearchModal from './GlobalSearchModal';
import ImportExcelModal from './ImportExcelModal';
import ExportDataModal from './ExportDataModal';
import ActivationScreen from './ActivationScreen';
import { BackupReminderBanner } from './BackupReminderBanner';
import Settings from '../pages/Settings';
import { processOfflineSyncQueue } from '../lib/syncEngine';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { performAppSignOut } from '../lib/deviceAuth';
import { HeaderBrandMark, DesktopWindowControls } from './DesktopWindowControls';
import { isElectron, maximizeDesktopWindow } from '../utils/electronHelper';

const Layout = () => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(window.innerWidth > 1024);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [isCreateNewModalOpen, setIsCreateNewModalOpen] = useState(false);
  const [quickCreateType, setQuickCreateType] = useState<string | null>(null);
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [isImportExcelOpen, setIsImportExcelOpen] = useState(false);
  const [isExportDataOpen, setIsExportDataOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'business' | 'license'>('business');
  const { activeCompany, setCompany } = useCompany();
  const {
    isWorkspaceLimitReached,
    devMode,
    isReadOnly,
    hasEntitlement,
    lifecycleState,
    daysRemaining,
    isExpired,
    isLicenseResolved,
    plan,
  } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const navigate = useNavigate();
  const location = useLocation();

  const handleQuickCreate = (type: string) => {
    verifyAction('Create Document', () => {
      if (type === 'cashbook') {
        navigate('/cashbook', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (type === 'additional_charge' || type === 'additional_charges') {
        navigate('/additional-charges', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (type === 'purchase_order') {
        if (!hasEntitlement('purchaseOrders')) {
          setPremiumNotice({ isOpen: true, title: 'Purchase Orders', edition: 'Professional Edition' });
          return;
        }
        navigate('/purchase-orders', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (type === 'stock_group') {
        if (!hasEntitlement('stockGroups')) {
          setPremiumNotice({ isOpen: true, title: 'Stock Groups', edition: 'Professional Edition' });
          return;
        }
        navigate('/stock-groups', { state: { createNew: true, t: Date.now() } });
        return;
      }
      if (type === 'stock_godown') {
        if (!hasEntitlement('godowns')) {
          setPremiumNotice({ isOpen: true, title: 'Godowns', edition: 'Professional Edition' });
          return;
        }
        navigate('/godowns', { state: { createNew: true, t: Date.now() } });
        return;
      }
      setQuickCreateType(type);
      setIsCreateNewModalOpen(true);
    });
  };

  const [user, setUser] = useState<any>(null);

  const [isDarkMode, setIsDarkMode] = useState(() => {
    return document.documentElement.classList.contains('dark') || localStorage.getItem('app_theme') === 'dark';
  });

  useEffect(() => {
    const handleSettingsChange = () => {
      setIsDarkMode(document.documentElement.classList.contains('dark') || localStorage.getItem('app_theme') === 'dark');
    };
    window.addEventListener('appSettingsChanged', handleSettingsChange);
    return () => window.removeEventListener('appSettingsChanged', handleSettingsChange);
  }, []);

  const toggleTheme = () => {
    const nextMode = !isDarkMode;
    setIsDarkMode(nextMode);
    if (nextMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('app_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('app_theme', 'light');
    }
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsGlobalSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    const fetchUser = async () => {
      const u = await getAuthUser();
      setUser(u);
      if (u) {
        processOfflineSyncQueue().catch((err) => console.warn('[Layout] Sync queue error:', err));
      }
    };
    fetchUser();
  }, []);

  // Handle window resize to auto-close/open sidebar
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 1024) {
        setIsSidebarOpen(false);
      } else {
        setIsSidebarOpen(true);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Universal Keyboard Shortcuts (Ctrl+K, Ctrl+N, Ctrl+S, Esc)
  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;

      // Ctrl + K -> Global Search
      if (isCtrl && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) {
        e.preventDefault();
        e.stopPropagation();
        setIsGlobalSearchOpen(prev => !prev);
        return;
      }

      // Ctrl + N -> Create New
      if (isCtrl && (e.key === 'n' || e.key === 'N' || e.code === 'KeyN')) {
        e.preventDefault();
        e.stopPropagation();
        setQuickCreateType(null);
        setIsCreateNewModalOpen(true);
        return;
      }

      // Ctrl + S -> Save active form or modal
      if (isCtrl && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
        e.preventDefault();
        e.stopPropagation();
        // Look for open modal form
        const modalForm = document.querySelector('.fixed form, [role="dialog"] form') as HTMLFormElement | null;
        if (modalForm) {
          if (typeof modalForm.requestSubmit === 'function') {
            modalForm.requestSubmit();
          } else {
            const btn = modalForm.querySelector('button[type="submit"]') as HTMLButtonElement | null;
            if (btn) btn.click();
            else modalForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          }
          return;
        }

        // Look for main page form
        const pageForm = document.querySelector('main form, form') as HTMLFormElement | null;
        if (pageForm) {
          if (typeof pageForm.requestSubmit === 'function') {
            pageForm.requestSubmit();
          } else {
            const btn = pageForm.querySelector('button[type="submit"]') as HTMLButtonElement | null;
            if (btn) btn.click();
            else pageForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          }
          return;
        }
      }

      // Esc -> Close search / mobile menu / workspace menu
      if (e.key === 'Escape') {
        if (isGlobalSearchOpen) setIsGlobalSearchOpen(false);
        if (isMobileMenuOpen) setIsMobileMenuOpen(false);
        if (showWorkspaceMenu) setShowWorkspaceMenu(false);
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts, true);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts, true);
  }, [isGlobalSearchOpen, isCreateNewModalOpen, isMobileMenuOpen, showWorkspaceMenu]);

  // Close mobile menu on route change
  useEffect(() => {
    setIsMobileMenuOpen(false);
    setShowWorkspaceMenu(false);
  }, [location.pathname]);

  // Close company selector dropdown on outside click
  useEffect(() => {
    if (!showWorkspaceMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (workspaceMenuRef.current && !workspaceMenuRef.current.contains(event.target as Node)) {
        setShowWorkspaceMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showWorkspaceMenu]);

  // Edit/Create Workspace States
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingWs, setEditingWs] = useState<any>(null);
  const [wsFormData, setWsFormData] = useState({ name: '', gstin: '', address: '' });
  const [deleteConfirm, setDeleteConfirm] = useState<{ isOpen: boolean; ws: any | null }>({ isOpen: false, ws: null });

  const loadWorkspaces = async () => {
    try {
      const u = user || await getAuthUser();
      if (!u) {
        setWorkspaces([]);
        return;
      }
      const isRealUser = u.id !== 'local-user-1';

      let query = supabase.from('companies').select('*').eq('is_deleted', false);
      if (isRealUser) {
        query = query.or(`created_by.eq.${u.id},user_id.eq.${u.id}`);
      }

      const { data, error } = await query.order('name');
      if (error) throw error;

      const filtered = (data || []).filter((c: any) => {
        if (isRealUser && c.id === 'local-company-1') return false;
        if (isRealUser && c.created_by !== u.id && c.user_id !== u.id) return false;
        return true;
      });

      setWorkspaces(filtered);
    } catch (err: any) {
      if (err?.message?.includes('Failed to fetch') || err?.message?.includes('NetworkError') || err?.name === 'TypeError' || err?.status === 401 || err?.message?.includes('Auth') || err?.message?.includes('JWT')) {
        console.warn("Offline or unauthorized while loading workspaces:", err?.message || err);
      } else {
        console.error("Error loading workspaces:", err);
      }
    }
  };

  useEffect(() => {
    if (user) {
      loadWorkspaces();
    }
  }, [user]);

  const handleSwitchWorkspace = async (ws: any) => {
    await setCompany(ws);
    setShowWorkspaceMenu(false);
    navigate('/', { replace: true });
  };

  const handleSignOut = async () => {
    await performAppSignOut();
  };

  const handleOpenCreateWs = () => {
    setEditingWs(null);
    setWsFormData({ name: '', gstin: '', address: '' });
    setIsEditModalOpen(true);
    setShowWorkspaceMenu(false);
  };

  const openEditWs = (e: React.MouseEvent, ws: any) => {
    e.stopPropagation();
    setEditingWs(ws);
    setWsFormData({ name: ws.name, gstin: ws.gstin || '', address: ws.address || '' });
    setIsEditModalOpen(true);
    setShowWorkspaceMenu(false);
  };

  const openDeleteWs = (e: React.MouseEvent, ws: any) => {
    e.stopPropagation();
    setDeleteConfirm({ isOpen: true, ws });
    setShowWorkspaceMenu(false);
  };

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wsFormData.name.trim()) return;
    
    try {
      const user = await getAuthUser();
      if (!user) throw new Error("Auth session not found");

      const payload = {
        name: wsFormData.name.trim().toUpperCase(),
        gstin: wsFormData.gstin.trim().toUpperCase(),
        address: wsFormData.address.trim(),
        user_id: user.id,
        created_by: user.id
      };

      if (editingWs) {
        const { error } = await supabase
          .from('companies')
          .update(payload)
          .eq('id', editingWs.id);
        if (error) throw error;
        
        if (activeCompany?.id === editingWs.id) {
            await setCompany({ ...editingWs, ...payload, name: payload.name });
        }
      } else {
        const { error } = await supabase
          .from('companies')
          .insert([{ ...payload, is_deleted: false }]);
        if (error) throw error;
      }

      setIsEditModalOpen(false);
      loadWorkspaces();
    } catch (err: any) {
      alert(`Operation Failed: ${err.message}`);
    }
  };

  const handleConfirmDeleteWs = async () => {
    if (!deleteConfirm.ws) return;
    try {
      const { error } = await supabase
        .from('companies')
        .update({ is_deleted: true })
        .eq('id', deleteConfirm.ws.id);
      
      if (error) throw error;
      
      if (activeCompany?.id === deleteConfirm.ws.id) {
        localStorage.removeItem('activeCompanyId');
        localStorage.removeItem('activeCompanyName');
        navigate('/companies', { replace: true });
      } else {
        loadWorkspaces();
      }
    } catch (err: any) {
      alert(`Delete Failed: ${err.message}`);
    } finally {
      setDeleteConfirm({ isOpen: false, ws: null });
    }
  };

  const [premiumNotice, setPremiumNotice] = useState<{ isOpen: boolean; title: string; edition: string }>({
    isOpen: false,
    title: '',
    edition: ''
  });

  const menuGroups = [
    {
      groupName: '',
      items: [
        { icon: LayoutDashboard, label: 'Dashboard', path: '/' },
      ]
    },
    {
      groupName: 'Sales',
      items: [
        { icon: FileText, label: 'Sales Invoices', path: '/sales', createType: 'sales_invoice' },
        { icon: ArrowDownCircle, label: 'Receive Payment', path: '/receive-payment', createType: 'receive_payment' },
        { icon: Truck, label: 'Delivery Challan', path: '/delivery-challan', createType: 'delivery_challan' },
      ]
    },
    {
      groupName: 'Purchases',
      items: [
        { icon: ReceiptText, label: 'Purchase Bills', path: '/bills', createType: 'purchase_bill' },
        { icon: ArrowUpCircle, label: 'Pay Supplier', path: '/make-payment', createType: 'make_payment' },
        { icon: ShoppingCart, label: 'Purchase Orders', path: '/purchase-orders', createType: 'purchase_order', requiredFeature: 'purchaseOrders' as const },
      ]
    },
    {
      groupName: 'Stock',
      items: [
        { icon: Package, label: 'Stock Items', path: '/stock', createType: 'stock_item' },
        { icon: FolderPlus, label: 'Stock Groups', path: '/stock-groups', createType: 'stock_group', requiredFeature: 'stockGroups' as const },
        { icon: Building, label: 'Godowns', path: '/godowns', createType: 'stock_godown', requiredFeature: 'godowns' as const },
      ]
    },
    {
      groupName: 'Parties',
      items: [
        { icon: Contact, label: 'Parties', path: '/parties', createType: 'party' },
      ]
    },
    {
      groupName: 'Others',
      items: [
        { icon: Wallet, label: 'Cashbook', path: '/cashbook', createType: 'cashbook' },
        { icon: Percent, label: 'Additional Charges', path: '/additional-charges', createType: 'additional_charge' },
        { icon: BarChart3, label: 'Reports', path: '/reports' },
      ]
    }
  ];

  const desktopMode = isElectron();

  return (
    <div className="flex flex-col h-screen rounded-none bg-[#F7F8FC] dark:bg-slate-950 overflow-hidden font-sans transition-colors duration-300 relative">
      {/* Unified Full-Width Two-Row Violet Header (Integrated Custom Title Bar in Electron) */}
      <header className="w-full rounded-none bg-gradient-to-b from-[#f2f1fe] via-[#f5f5fe] to-[#f7f8fe] dark:from-[#161533] dark:via-[#121329] dark:to-slate-950 shrink-0 z-50 border-none select-none">
        {/* Row 1: Brand Logo + App Name + Draggable Title Region + Desktop Window Controls */}
        <div
          onDoubleClick={desktopMode ? maximizeDesktopWindow : undefined}
          className={`flex items-center justify-between px-4 pt-3.5 pb-2.5 ${desktopMode ? 'electron-drag' : ''}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              className="lg:hidden flex items-center justify-center p-1.5 hover:bg-[#e7e4fd] dark:hover:bg-white/10 rounded-[4px] cursor-pointer transition-colors shrink-0 electron-no-drag"
              title="Open Navigation Menu"
              aria-label="Open Navigation Menu"
            >
              <Menu className="w-5 h-5 text-[#111827] dark:text-slate-100" />
            </button>
            <HeaderBrandMark />
          </div>
          <DesktopWindowControls />
        </div>

        {/* Row 2: Company Selector + Global Search Icon + Horizontally Scrollable Action Icons */}
        <div className="flex items-center justify-between gap-3 px-4 pt-2 pb-3.5 electron-no-drag overflow-visible">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            {/* Company / Workspace Selector displaying current selected company name */}
            <div ref={workspaceMenuRef} className="relative min-w-0 max-w-[260px] sm:max-w-[340px] md:max-w-[420px]">
              <button
                type="button"
                onClick={async () => {
                  const nextOpen = !showWorkspaceMenu;
                  setShowWorkspaceMenu(nextOpen);
                  if (nextOpen) {
                    await loadWorkspaces();
                  }
                }}
                aria-expanded={showWorkspaceMenu}
                aria-haspopup="menu"
                className="h-[34px] max-w-full px-3 bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100 rounded-[4px] flex items-center gap-2 transition-colors border-none cursor-pointer"
                title={activeCompany?.name ? `Company: ${activeCompany.name}` : 'Select Company'}
                aria-label="Company Selector"
              >
                <Building2 className="w-4 h-4 text-[#4338ca] dark:text-indigo-300 stroke-[1.75] shrink-0" />
                <span className="text-[13px] font-medium truncate">
                  {activeCompany?.name || 'Select Company'}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0 transition-transform duration-150 ${
                    showWorkspaceMenu ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {showWorkspaceMenu && (
                <div
                  role="menu"
                  className="absolute top-full left-0 mt-1.5 min-w-full w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[6px] shadow-xl overflow-hidden z-[9999]"
                >
                  <div className="max-h-64 overflow-y-auto custom-scrollbar py-1">
                    {workspaces.length === 0 ? (
                      <div className="px-3 py-3 text-center text-xs text-slate-400">
                        No companies found.
                      </div>
                    ) : (
                      workspaces.map((ws) => (
                        <div
                          key={ws.id}
                          role="menuitem"
                          className={`w-full flex items-center justify-between px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer group ${activeCompany?.id === ws.id ? 'bg-[#f2f1fe] dark:bg-indigo-950/50' : ''}`}
                          onClick={() => handleSwitchWorkspace(ws)}
                        >
                          <div className="flex items-center min-w-0 flex-1">
                            <Building2 className={`w-3.5 h-3.5 mr-2 shrink-0 ${activeCompany?.id === ws.id ? 'text-[#4338ca] dark:text-indigo-300' : 'text-slate-400'}`} />
                            <span className={`truncate text-xs ${activeCompany?.id === ws.id ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'}`}>{ws.name}</span>
                          </div>
                          <div className="flex items-center space-x-1 ml-2 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            <button type="button" onClick={(e) => openEditWs(e, ws)} className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-700 rounded cursor-pointer" title="Edit Company"><Edit className="w-3 h-3" /></button>
                            <button type="button" onClick={(e) => openDeleteWs(e, ws)} className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-white dark:hover:bg-slate-700 rounded cursor-pointer" title="Delete Company"><Trash2 className="w-3 h-3" /></button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="border-t border-slate-100 dark:border-slate-800 py-1 bg-slate-50/60 dark:bg-slate-900/60">
                    <button
                      type="button"
                      onClick={isWorkspaceLimitReached ? undefined : handleOpenCreateWs}
                      disabled={isWorkspaceLimitReached}
                      className={`w-full flex items-center px-3 py-2 text-left text-xs font-medium border-b border-slate-100 dark:border-slate-800 transition-colors ${
                        isWorkspaceLimitReached
                          ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                      }`}
                      title={isWorkspaceLimitReached ? 'Evaluation Edition accounts are limited to 1 company' : 'Create New Company'}
                    >
                      <Plus className="w-3.5 h-3.5 mr-2 shrink-0" />
                      <span>Create New Company {isWorkspaceLimitReached ? '(Limit 1)' : ''}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="w-full flex items-center px-3 py-2.5 text-left text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5 mr-2 shrink-0" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Global Search Icon Button */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setIsGlobalSearchOpen(true)}
                className="w-[34px] h-[34px] bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100 rounded-[4px] flex items-center justify-center transition-colors border-none cursor-pointer"
                title="Global Search (Ctrl + K)"
                aria-label="Global Search"
              >
                <Search className="w-4 h-4 text-[#111827] dark:text-slate-200 stroke-[1.75]" />
              </button>
            </div>
          </div>

          {/* Horizontally Scrollable Action Icons (Scrollbar appears only if screen is not wide enough to fit all icons) */}
          <div className="flex items-center gap-2.5 shrink-0 overflow-x-auto max-w-[50vw] sm:max-w-none no-scrollbar hover:no-scrollbar focus:no-scrollbar custom-header-scroll">
            {/* 14-Day Trial Status Icon / Badge */}
            {!devMode &&
              isLicenseResolved &&
              (lifecycleState === 'trial' ||
                (isExpired &&
                  lifecycleState !== 'active_monthly' &&
                  lifecycleState !== 'active_yearly' &&
                  lifecycleState !== 'active_lifetime')) && (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsInitialTab('license');
                    setIsSettingsModalOpen(true);
                  }}
                  className={`h-[34px] px-2.5 rounded-[4px] font-medium text-[13px] flex items-center gap-1.5 whitespace-nowrap tabular-nums transition-colors border-none cursor-pointer shrink-0 ${
                    lifecycleState === 'trial' && !isExpired
                      ? 'bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100'
                      : 'bg-rose-100 hover:bg-rose-200/80 dark:bg-rose-950/60 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300'
                  }`}
                  title={
                    lifecycleState === 'trial' && !isExpired
                      ? `14-Day Free Trial (${plan === 'professional' ? 'Professional' : 'Standard'}) · ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'} remaining. Click to view license details.`
                      : '14-Day Free Trial Expired. Click to open License Settings.'
                  }
                  aria-label="Trial Status"
                >
                  <Clock
                    className={`w-4 h-4 shrink-0 stroke-[1.75] ${
                      daysRemaining <= 5
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-[#4338ca] dark:text-indigo-300'
                    }`}
                  />
                  <span className="text-xs">{daysRemaining}d</span>
                </button>
              )}

            {/* Import Data Icon Button */}
            <button
              type="button"
              disabled={isReadOnly}
              onClick={() => {
                if (!isReadOnly) {
                  verifyAction('Import Excel Data', () => setIsImportExcelOpen(true));
                }
              }}
              className={`h-[34px] w-[34px] rounded-[4px] font-medium flex items-center justify-center transition-colors shrink-0 ${
                isReadOnly
                  ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 border-none cursor-not-allowed'
                  : 'bg-[#0097b2] hover:bg-[#008299] border-none text-white cursor-pointer'
              }`}
              title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'Import Excel / CSV Data'}
              aria-label="Import Data"
            >
              {isReadOnly ? (
                <Lock className="w-4 h-4 shrink-0" />
              ) : (
                <ArrowDown className="w-4 h-4 text-white shrink-0 stroke-[1.75]" />
              )}
            </button>

            {/* Export Data Icon Button */}
            <button
              type="button"
              onClick={() => setIsExportDataOpen(true)}
              className="h-[34px] w-[34px] rounded-[4px] flex items-center justify-center transition-colors bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100 border-none cursor-pointer shrink-0"
              title="Export Workspace Data (Excel, CSV, JSON)"
              aria-label="Export Data"
            >
              <ArrowUp className="w-4 h-4 text-[#111827] dark:text-slate-100 shrink-0 stroke-[1.75]" />
            </button>

            {/* Quick Create (+) Button */}
            <button
              type="button"
              disabled={isReadOnly}
              onClick={() => {
                if (!isReadOnly) {
                  verifyAction('Create Document', () => {
                    setQuickCreateType(null);
                    setIsCreateNewModalOpen(true);
                  });
                }
              }}
              className={`h-[34px] w-[34px] rounded-[4px] flex items-center justify-center shrink-0 transition-colors ${
                isReadOnly
                  ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 border border-slate-300 dark:border-slate-700 cursor-not-allowed'
                  : 'bg-white dark:bg-slate-900 text-[#111827] dark:text-white border border-[#4338ca] dark:border-indigo-400 hover:bg-[#f2f1fe] dark:hover:bg-slate-800 cursor-pointer'
              }`}
              title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'Quick Create'}
              aria-label="Quick Create"
            >
              {isReadOnly ? (
                <Lock className="w-4 h-4 text-slate-400" />
              ) : (
                <Plus className="w-[18px] h-[18px] text-[#111827] dark:text-white stroke-[2]" />
              )}
            </button>

            {/* Dark Mode Toggle Button */}
            <button
              type="button"
              onClick={toggleTheme}
              className="h-[34px] w-[34px] rounded-[4px] bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100 border-none transition-colors cursor-pointer flex items-center justify-center shrink-0"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle Theme"
            >
              {isDarkMode ? (
                <Sun className="w-4 h-4 text-amber-300 stroke-[1.75]" />
              ) : (
                <Moon className="w-4 h-4 text-[#111827] stroke-[1.75]" />
              )}
            </button>

            {/* Settings Button */}
            <button
              type="button"
              onClick={() => {
                setSettingsInitialTab('business');
                setIsSettingsModalOpen(true);
              }}
              className="h-[34px] w-[34px] rounded-[4px] bg-[#e7e4fd] hover:bg-[#ddd9fc] dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-[#111827] dark:text-slate-100 border-none transition-colors cursor-pointer flex items-center justify-center shrink-0"
              title="Workspace Settings"
              aria-label="Workspace Settings"
            >
              <SettingsIcon className="w-4 h-4 text-[#111827] dark:text-slate-100 stroke-[1.75]" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Body Below Header: Sidebar + Content Viewport */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Mobile Sidebar Overlay */}
        {isMobileMenuOpen && (
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[60] lg:hidden"
            onClick={() => setIsMobileMenuOpen(false)}
          />
        )}

        {/* Sidebar */}
        <aside className={`
          fixed inset-y-0 left-0 z-[70] lg:relative lg:z-40 rounded-none
          ${isSidebarOpen ? 'w-64 translate-x-0' : 'w-16 -translate-x-full lg:translate-x-0'}
          ${isMobileMenuOpen ? 'translate-x-0 w-64' : ''}
          bg-white dark:bg-slate-900 border-r border-slate-200/80 dark:border-slate-800 flex flex-col transition-all duration-300
        `}>
          {/* Gateway of ZenterPrime Header */}
          <div className={`bg-slate-50 dark:bg-slate-800/40 flex items-center justify-between transition-all duration-300 shrink-0 border-b border-slate-100 dark:border-slate-800 ${(isSidebarOpen || isMobileMenuOpen) ? 'px-4 py-2 h-10' : 'h-1.5 justify-center'}`}>
          {(isSidebarOpen || isMobileMenuOpen) && (
            <span className="text-slate-500 dark:text-slate-400 font-bold text-[10px] capitalize tracking-wide whitespace-nowrap">
              Quick Start
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-700 rounded-[4px] shrink-0"
            aria-label="Close Navigation Menu"
          >
            <Plus className="w-4 h-4 rotate-45" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-2 px-2 space-y-2 custom-scrollbar">
          {menuGroups.map((group, gIdx) => (
            <div key={gIdx} className="space-y-0.5">
              {(isSidebarOpen || isMobileMenuOpen) && group.groupName && (
                <div className="pt-2.5 pb-1 px-3 flex items-center space-x-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {group.groupName}
                  </span>
                  <span className="h-[1px] flex-1 bg-slate-200/80 dark:bg-slate-800" />
                </div>
              )}
              {(!isSidebarOpen && !isMobileMenuOpen) && group.groupName && gIdx > 0 && (
                <div className="my-1 border-t border-slate-100 dark:border-slate-800/60" />
              )}
              {group.items.map((item: any, iIdx) => {
                const IconComponent = item.icon;
                const isFeatureLocked = Boolean(item.requiredFeature && !hasEntitlement(item.requiredFeature));
                if (item.isPremium || isFeatureLocked) {
                  const requiredEdition = item.edition || 'Professional Edition';
                  return (
                    <button
                      key={item.path || iIdx}
                      type="button"
                      onClick={() => {
                        setPremiumNotice({
                          isOpen: true,
                          title: item.label,
                          edition: requiredEdition
                        });
                      }}
                      title={`${item.label} (${requiredEdition})`}
                      className="w-full flex items-center justify-between px-3 py-2 rounded transition-colors text-slate-400 dark:text-slate-500 hover:bg-slate-100/70 dark:hover:bg-slate-800/50 group cursor-pointer"
                    >
                      <div className="flex items-center min-w-0">
                        <IconComponent className="w-4 h-4 shrink-0 text-slate-400 dark:text-slate-500" />
                        {(isSidebarOpen || isMobileMenuOpen) && (
                          <span className="ml-3 text-[13px] whitespace-nowrap truncate font-medium text-slate-400 dark:text-slate-500">
                            {item.label}
                          </span>
                        )}
                      </div>
                      {(isSidebarOpen || isMobileMenuOpen) && (
                        <Crown
                          className="w-3.5 h-3.5 ml-1.5 shrink-0 text-slate-400 dark:text-slate-500"
                          aria-label={requiredEdition}
                        />
                      )}
                    </button>
                  );
                }

                const isActive = location.pathname === item.path;
                return (
                  <div
                    key={item.path || iIdx}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded transition-colors group ${isActive
                      ? 'bg-[#4338ca] text-white font-bold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Link
                      to={item.path || '/'}
                      onClick={() => {
                        if (window.innerWidth < 1024) {
                          setIsMobileMenuOpen(false);
                        }
                      }}
                      className="flex items-center min-w-0 flex-1 py-0.5 mr-1"
                    >
                      <IconComponent className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400 dark:text-slate-500'}`} />
                      {(isSidebarOpen || isMobileMenuOpen) && (
                        <span className="ml-2.5 text-[13px] whitespace-nowrap capitalize truncate">{item.label}</span>
                      )}
                    </Link>
                    {(isSidebarOpen || isMobileMenuOpen) && item.createType && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (isReadOnly) return;
                          handleQuickCreate(item.createType);
                        }}
                        title={`Create New ${item.label}`}
                        disabled={isReadOnly}
                        className={`p-1 rounded transition-all shrink-0 flex items-center justify-center cursor-pointer ${
                          isActive
                            ? 'bg-white/20 hover:bg-white/35 text-white'
                            : 'text-slate-400 dark:text-slate-500 hover:text-primary dark:hover:text-primary-light hover:bg-slate-200/80 dark:hover:bg-slate-700/80'
                        } ${isReadOnly ? 'opacity-50 cursor-not-allowed' : ''}`}
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
      
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden rounded-none">
          <BackupReminderBanner />

          {isSettingsModalOpen && (
            <div className="fixed inset-0 z-[200] flex items-center justify-center p-2 sm:p-5 bg-slate-900/60 backdrop-blur-sm animate-fadeIn">
              <div className="w-full max-w-[1080px] h-[90vh] max-h-[760px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col">
                <Settings
                  initialTab={settingsInitialTab}
                  onClose={() => setIsSettingsModalOpen(false)}
                />
              </div>
            </div>
          )}

          <ActivationScreen />

          <GlobalSearchModal
            isOpen={isGlobalSearchOpen}
            onClose={() => setIsGlobalSearchOpen(false)}
          />
          <ImportExcelModal
            isOpen={isImportExcelOpen}
            onClose={() => setIsImportExcelOpen(false)}
            onSuccess={() => {
              window.dispatchEvent(new Event('appSettingsChanged'));
              window.dispatchEvent(new Event('partiesUpdated'));
              window.dispatchEvent(new Event('stockUpdated'));
            }}
          />
          <ExportDataModal
            isOpen={isExportDataOpen}
            onClose={() => setIsExportDataOpen(false)}
          />
          <CreateNewModal
            isOpen={isCreateNewModalOpen}
            initialView={quickCreateType || undefined}
            onClose={() => {
              setIsCreateNewModalOpen(false);
              setQuickCreateType(null);
            }}
          />
          <main className="flex-1 overflow-y-auto p-3 sm:p-6 bg-[#F7F8FC] dark:bg-slate-950 rounded-none">
            <Outlet />
          </main>
        </div>
      </div>

      {/* Workspace Modal */}
      <Modal isOpen={isEditModalOpen} onClose={() => setIsEditModalOpen(false)} title={editingWs ? "Workspace Configuration" : "New Business Workspace"} maxWidth="max-w-xl">
        <form onSubmit={handleSaveWorkspace} className="p-6 space-y-6">
            <div className="space-y-4 border border-slate-200 dark:border-slate-800 rounded-md p-6">
                <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-400 capitalize">Workspace Name</label>
                    <input required value={wsFormData.name} onChange={e => setWsFormData({...wsFormData, name: e.target.value})} className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded text-sm focus:border-slate-400 outline-none capitalize font-medium" />
                </div>
                <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-400 capitalize">GSTIN Number</label>
                    <input value={wsFormData.gstin} onChange={e => setWsFormData({...wsFormData, gstin: e.target.value.toUpperCase()})} className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded text-sm focus:border-slate-400 outline-none font-mono uppercase" />
                </div>
                <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-400 capitalize">Business Address</label>
                    <textarea value={wsFormData.address} onChange={e => setWsFormData({...wsFormData, address: e.target.value})} rows={3} className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded text-sm focus:border-slate-400 outline-none resize-none" />
                </div>
            </div>
            <div className="flex justify-end pt-2">
                <button type="submit" className="bg-primary text-white px-8 py-2.5 rounded font-medium text-xs hover:bg-primary-dark capitalize shadow-sm flex items-center">
                    <Save className="w-3.5 h-3.5 mr-2" /> {editingWs ? 'Update Workspace' : 'Create Workspace'}
                </button>
            </div>
        </form>
      </Modal>

      {/* Delete Confirm */}
      <ConfirmDialog 
        isOpen={deleteConfirm.isOpen} 
        onClose={() => setDeleteConfirm({ isOpen: false, ws: null })} 
        onConfirm={handleConfirmDeleteWs} 
        title="Delete Workspace" 
        message={`This will permanently remove "${deleteConfirm.ws?.name}" and all its data. Are you sure?`} 
      />

      {/* Premium Feature Modal */}
      {premiumNotice.isOpen && (
        <Modal isOpen={true} onClose={() => setPremiumNotice({ isOpen: false, title: '', edition: '' })} title="Premium Feature" maxWidth="max-w-md">
          <div className="p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <Crown className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {premiumNotice.title}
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
                onClick={() => setPremiumNotice({ isOpen: false, title: '', edition: '' })}
                className="px-4 py-2 bg-primary text-white rounded-lg text-xs font-medium hover:bg-primary-dark transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
      
      <UpdateNotification />
    </div>
  );
};

export default Layout;
