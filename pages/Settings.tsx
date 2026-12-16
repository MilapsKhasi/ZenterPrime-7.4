import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  Percent,
  Sun,
  ShieldCheck,
  Cpu,
  HardDrive,
  Trash2,
  AlertTriangle,
  Loader2,
  Lock,
  CheckCircle2,
  RefreshCw,
  Download,
  Trash,
  Laptop,
  Moon,
  Shield,
  Monitor,
  ArrowRightLeft,
  AlertCircle,
  WifiOff,
  XCircle,
  X,
  ExternalLink,
  Check,
  Crown,
  Link2,
  Unlink,
  FileText,
  FolderOutput,
  RotateCcw,
  Palette,
} from 'lucide-react';
import {
  getActiveCompanyId,
  safeSupabaseSave,
  getAppSettings,
  formatDate,
  calculateNextInvoiceNumber,
  filterActualSalesInvoices,
  validateGstin,
  linkPartnerCompany,
  unlinkPartnerCompany,
} from '../utils/helpers';
import { supabase, getAuthUser } from '../lib/supabase';
import { runAccountingTransaction } from '../lib/offlineTransaction';
import ConfirmDialog from '../components/ConfirmDialog';
import { exportFullDatabaseToFolder } from '../utils/offlineHelper';
import { useLicense } from '../context/LicenseContext';
import { useCompany } from '../context/CompanyContext';
import { useDeviceVerification } from '../context/DeviceVerificationContext';
import { listUserDevices, revokeUserDevice, RegisteredDeviceItem } from '../lib/deviceAuth';
import { createFullWorkspaceBackup, downloadBackupPackage } from '../utils/backupRestoreHelper';
import { BackupRestoreModal } from '../components/BackupRestoreModal';
import { SwitchTrialPlanModal } from '../components/SwitchTrialPlanModal';
import { InvoiceThemeCustomizerModal } from '../components/InvoiceThemeCustomizerModal';
import {
  getFontById,
  getTemplateById,
  loadInvoiceTheme,
  type InvoiceThemeConfig,
} from '../utils/invoiceTheme';
import {
  PLAN_CATALOG,
  formatLifecycleStateLabel,
  isActivePaidLifecycleState,
  type PaidPlanId,
} from '../lib/licensing';
import { APP_VERSION } from '../types';
import {
  checkForAppUpdate,
  formatBytesCompact,
  getAutoUpdateEnabled,
  getInstalledAppVersion,
  normalizeVersion,
  sanitizeExternalReleaseUrl,
  setAutoUpdateEnabled,
  setSkippedUpdateVersion,
  type UpdateCheckResult,
} from '../lib/appUpdater';
import { isElectron } from '../utils/electronHelper';

interface SettingsProps {
  onClose?: () => void;
  initialTab?: SettingsTabId;
}

type SettingsTabId =
  | 'business'
  | 'gst'
  | 'appearance'
  | 'devices'
  | 'license'
  | 'updates'
  | 'backup'
  | 'recycle'
  | 'danger';

const Settings: React.FC<SettingsProps> = ({ onClose, initialTab = 'business' }) => {
  const navigate = useNavigate();
  const cid = getActiveCompanyId();
  const { activeCompany } = useCompany();
  const { currentUserId } = useDeviceVerification();
  const {
    plan,
    trialPlan,
    devMode,
    lifecycleState,
    billingCycle,
    expiresAt,
    daysRemaining,
    licenseKeyMasked,
    accountEmail,
    hasEntitlement,
    beacon,
    offlineFallback,
    offlineValidation,
    loading: licenseLoading,
    activateLicense,
    transferLicenseToThisDevice,
    refreshLicense,
    switchTrialPlan,
  } = useLicense();

  const handleClose = () => {
    if (onClose) onClose();
    else navigate(-1);
  };

  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [userEmail, setUserEmail] = useState('');
  const [isSwitchPlanModalOpen, setIsSwitchPlanModalOpen] = useState(false);
  const [isInvoiceThemeModalOpen, setIsInvoiceThemeModalOpen] = useState(false);
  const [invoiceTheme, setInvoiceTheme] = useState<InvoiceThemeConfig>(() => loadInvoiceTheme(cid));

  useEffect(() => {
    setInvoiceTheme(loadInvoiceTheme(cid));
    const onThemeChange = () => setInvoiceTheme(loadInvoiceTheme(getActiveCompanyId()));
    window.addEventListener('invoiceThemeChanged', onThemeChange);
    return () => window.removeEventListener('invoiceThemeChanged', onThemeChange);
  }, [cid]);

  // Inline feedback banners
  const [businessNotice, setBusinessNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [gstNotice, setGstNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [recycleNotice, setRecycleNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [dangerError, setDangerError] = useState<string | null>(null);

  // Confirm Dialog states
  const [confirmRevokeDevice, setConfirmRevokeDevice] = useState<{ isOpen: boolean; device: RegisteredDeviceItem | null }>({
    isOpen: false,
    device: null,
  });
  const [confirmDeleteWorkspace, setConfirmDeleteWorkspace] = useState(false);

  // Business Profile State
  const [workspaceInfo, setWorkspaceInfo] = useState({ name: '', gstin: '', address: '' });
  const [invoicePrefix, setInvoicePrefix] = useState(() => {
    const s = getAppSettings();
    return s.invoicePrefix || '2026-27-000';
  });
  const [nextInvoiceNo, setNextInvoiceNo] = useState('');
  const [loadingNextNo, setLoadingNextNo] = useState(false);

  // GST & Taxes State
  const [gstConfig, setGstConfig] = useState(() => {
    const s = getAppSettings();
    return { enabled: s.gstEnabled, type: s.gstType || 'CGST - SGST' };
  });
  const [registeredWorkspaces, setRegisteredWorkspaces] = useState<
    Array<{ id: string; name: string; gstin: string; address?: string }>
  >([]);
  const [linkedPartner, setLinkedPartner] = useState<{
    id: string;
    name: string;
    gstin: string;
    address?: string;
  } | null>(null);
  const [selectedPartnerId, setSelectedPartnerId] = useState('');
  const [linkingPartner, setLinkingPartner] = useState(false);

  // Appearance State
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

  const setDarkMode = (enableDark: boolean) => {
    setIsDarkMode(enableDark);
    if (enableDark) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('app_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('app_theme', 'light');
    }
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  // License State
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [transferringBeacon, setTransferringBeacon] = useState(false);
  const [refreshingLicense, setRefreshingLicense] = useState(false);
  const [licenseActionMsg, setLicenseActionMsg] = useState<string | null>(null);
  const [licenseActionError, setLicenseActionError] = useState<string | null>(null);

  // Updates State
  const desktopMode = isElectron();
  const [installedVersion, setInstalledVersion] = useState<string>(normalizeVersion(APP_VERSION));
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState('');
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [autoUpdateNotifs, setAutoUpdateNotifs] = useState<boolean>(() => getAutoUpdateEnabled());
  const [updateDownloadState, setUpdateDownloadState] = useState<'idle' | 'downloading' | 'ready' | 'error'>('idle');
  const [updateDownloadPct, setUpdateDownloadPct] = useState<number>(0);
  const [updateDownloadedPath, setUpdateDownloadedPath] = useState<string | null>(null);
  const [updateDownloadErr, setUpdateDownloadErr] = useState<string | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  // Backup State
  const [backupBusy, setBackupBusy] = useState<'download' | 'export' | null>(null);
  const [backupStatusText, setBackupStatusText] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);

  // Recycle Bin State
  const [recycleTab, setRecycleTab] = useState('All');
  const [deletedItems, setDeletedItems] = useState<any[]>([]);
  const [recycleLoading, setRecycleLoading] = useState(false);

  // Registered Devices State
  const [devices, setDevices] = useState<RegisteredDeviceItem[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [deviceActionMsg, setDeviceActionMsg] = useState<string | null>(null);

  const loadDevices = async () => {
    setDevicesLoading(true);
    setDeviceActionMsg(null);
    try {
      const list = await listUserDevices();
      setDevices(list);
    } catch (err: any) {
      console.error('Failed to load registered devices:', err);
    } finally {
      setDevicesLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'devices') {
      loadDevices();
    }
  }, [activeTab]);

  const handleCheckForUpdates = async (manual = false) => {
    setCheckingUpdate(true);
    setUpdateDownloadErr(null);
    try {
      const res = await checkForAppUpdate({ force: manual });
      setInstalledVersion(res.currentVersion);
      setUpdateResult(res);
      setUpdateMsg(res.message);

      if (manual && res.status === 'update_available' && res.latestRelease) {
        setSkippedUpdateVersion(null);
        window.dispatchEvent(new CustomEvent('zenterprime:open-update-modal', { detail: res.latestRelease }));
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    getInstalledAppVersion().then((ver) => setInstalledVersion(ver));
  }, []);

  useEffect(() => {
    if (activeTab === 'updates' && !updateResult && !checkingUpdate) {
      handleCheckForUpdates(false);
    }
  }, [activeTab]);

  useEffect(() => {
    if (!desktopMode || !window.electronAPI?.updater?.onProgress) return;
    return window.electronAPI.updater.onProgress((progress) => {
      if (progress.status === 'downloading') {
        setUpdateDownloadState('downloading');
        if (typeof progress.percent === 'number') {
          setUpdateDownloadPct(progress.percent);
        }
      } else if (progress.status === 'downloaded' && progress.filePath) {
        setUpdateDownloadState('ready');
        setUpdateDownloadPct(100);
        setUpdateDownloadedPath(progress.filePath);
      }
    });
  }, [desktopMode]);

  const handleDownloadReleaseUpdate = async () => {
    const rel = updateResult?.latestRelease;
    if (!rel) return;
    const safeUrl =
      sanitizeExternalReleaseUrl(rel.setup_download_url) ||
      sanitizeExternalReleaseUrl(rel.portable_download_url);
    if (!safeUrl) {
      setUpdateDownloadState('error');
      setUpdateDownloadErr('Download URL is invalid or missing.');
      return;
    }

    if (desktopMode && window.electronAPI?.updater) {
      setUpdateDownloadErr(null);
      setUpdateDownloadState('downloading');
      setUpdateDownloadPct(0);
      const res = await window.electronAPI.updater.download({
        downloadUrl: safeUrl,
        fileName: rel.setup_file_name || `ZenterPrime-Setup-${normalizeVersion(rel.version)}.exe`,
        version: normalizeVersion(rel.version),
      });
      if (res.success && res.filePath) {
        setUpdateDownloadedPath(res.filePath);
        setUpdateDownloadPct(100);
        setUpdateDownloadState('ready');
      } else {
        setUpdateDownloadState('error');
        setUpdateDownloadErr(res.error || 'Failed to download update installer.');
      }
    } else {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleInstallAndRestartUpdate = async () => {
    if (!updateDownloadedPath || !window.electronAPI?.updater) return;
    setInstallingUpdate(true);
    setUpdateDownloadErr(null);
    const res = await window.electronAPI.updater.installAndRestart({ filePath: updateDownloadedPath });
    if (!res.success) {
      setInstallingUpdate(false);
      setUpdateDownloadState('error');
      setUpdateDownloadErr(res.error || 'Failed to start installer.');
    }
  };

  const executeRevokeDevice = async (device: RegisteredDeviceItem) => {
    setRevokingDeviceId(device.id);
    setDeviceActionMsg(null);
    try {
      const success = await revokeUserDevice(device.id);
      if (success) {
        setDeviceActionMsg('Device access revoked. That device will require Z-PIN verification on next sign-in.');
        await loadDevices();
      } else {
        setDeviceActionMsg('Failed to revoke device. Please try again.');
      }
    } catch (err: any) {
      setDeviceActionMsg(`Error: ${err.message || 'Revoke failed'}`);
    } finally {
      setRevokingDeviceId(null);
    }
  };

  useEffect(() => {
    getAuthUser().then((u) => {
      if (u?.email) setUserEmail(u.email);
    });
  }, []);

  const fetchNextInvoiceNumber = async (prefix: string) => {
    if (!cid) return;
    setLoadingNextNo(true);
    try {
      const { data: rawInvoices } = await supabase
        .from('sales_invoices')
        .select('invoice_number, date, created_at, items')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(50);

      const actualInvoices = filterActualSalesInvoices(rawInvoices || []);
      const latestNo = actualInvoices.find((inv: any) => inv.invoice_number && inv.invoice_number.trim())?.invoice_number;
      setNextInvoiceNo(calculateNextInvoiceNumber(prefix, latestNo));
    } catch {
      setNextInvoiceNo(calculateNextInvoiceNumber(prefix));
    } finally {
      setLoadingNextNo(false);
    }
  };

  useEffect(() => {
    if (cid) {
      fetchNextInvoiceNumber(invoicePrefix);
    }
  }, [cid, invoicePrefix]);

  const handleDownloadBackup = async () => {
    if (!cid || backupBusy) return;
    setBackupBusy('download');
    setBackupStatusText(null);
    try {
      const backup = await createFullWorkspaceBackup(cid);
      const filename = downloadBackupPackage(backup);
      setBackupStatusText({
        type: 'success',
        text: `Backup saved as ${filename}.`,
      });
    } catch (err: any) {
      setBackupStatusText({ type: 'error', text: err.message || 'Backup failed.' });
    } finally {
      setBackupBusy(null);
    }
  };

  const handleExportDiskFolder = async () => {
    if (backupBusy) return;
    setBackupBusy('export');
    setBackupStatusText(null);
    try {
      const res = await exportFullDatabaseToFolder();
      if (res?.success) {
        setBackupStatusText({
          type: 'success',
          text: `Data exported to ${res.folder || res.filename}.`,
        });
      }
    } catch (err: any) {
      setBackupStatusText({ type: 'error', text: err.message || 'Export failed.' });
    } finally {
      setBackupBusy(null);
    }
  };

  const fetchRecycleData = async () => {
    if (!cid) return;
    setRecycleLoading(true);
    try {
      const user = await getAuthUser();
      const userId = user?.id;

      let recycleCompCurrent = supabase.from('companies').select('id, name, created_at').eq('is_deleted', true).eq('id', cid);
      let recycleCompOther = supabase.from('companies').select('id, name, created_at').eq('is_deleted', true).not('id', 'eq', cid);
      if (userId && userId !== 'local-user-1') {
        recycleCompCurrent = recycleCompCurrent.or(`created_by.eq.${userId},user_id.eq.${userId}`);
        recycleCompOther = recycleCompOther.or(`created_by.eq.${userId},user_id.eq.${userId}`);
      }

      const queries = [
        recycleCompCurrent,
        recycleCompOther,
        supabase.from('sales_invoices').select('id, invoice_number, customer_name, date').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('purchase_bills').select('id, bill_number, vendor_name, date').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('vendors').select('id, name, party_type, is_customer').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('stock_items').select('id, name').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('cashbooks').select('id, date').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('duties_taxes').select('id, name').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('customers').select('id, name, party_type, is_customer').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('purchase_orders').select('id, order_number, supplier_name, date').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('delivery_challans').select('id, challan_number, customer_name, date').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('stock_groups').select('id, name').eq('is_deleted', true).eq('company_id', cid),
        supabase.from('godowns').select('id, name').eq('is_deleted', true).eq('company_id', cid),
      ];

      const results = (await Promise.all(queries)) as any[];
      const allItems: any[] = [];

      results[0]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Workspace', label: i.name, table: 'companies' }));
      results[1]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Workspace', label: i.name, table: 'companies' }));
      results[2]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Sales Invoices', label: `${i.invoice_number} (${i.customer_name})`, table: 'sales_invoices' }));
      results[3]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Purchase Bills', label: `${i.bill_number} (${i.vendor_name})`, table: 'purchase_bills' }));
      results[4]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Vendors', label: i.name, table: 'vendors' }));
      results[5]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Stock Master', label: i.name, table: 'stock_items' }));
      results[6]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Cashbook', label: `Statement ${i.date}`, table: 'cashbooks' }));
      results[7]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Additional Charges', label: i.name, table: 'duties_taxes' }));
      results[8]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Customers', label: i.name, table: 'customers' }));
      results[9]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Purchase Orders', label: `${i.order_number} (${i.supplier_name})`, table: 'purchase_orders' }));
      results[10]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Delivery Challans', label: `${i.challan_number} (${i.customer_name})`, table: 'delivery_challans' }));
      results[11]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Stock Groups', label: i.name, table: 'stock_groups' }));
      results[12]?.data?.forEach((i: any) => allItems.push({ ...i, origin: 'Godowns', label: i.name, table: 'godowns' }));

      setDeletedItems(allItems);
    } catch (err) {
      console.error('Recycle fetch error:', err);
    } finally {
      setRecycleLoading(false);
    }
  };

  const loadProfile = async () => {
    if (!cid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase.from('companies').select('*').eq('id', cid).single();
      if (error) throw error;
      if (data) {
        setWorkspaceInfo({ name: data.name || '', gstin: data.gstin || '', address: data.address || '' });
      }

      const settings = getAppSettings();
      setGstConfig({
        enabled: settings.gstEnabled,
        type: settings.gstType || 'CGST - SGST',
      });
      if (settings.partnerCompanyId && settings.partnerCompanyGstin) {
        setLinkedPartner({
          id: settings.partnerCompanyId,
          name: settings.partnerCompanyName || '',
          gstin: settings.partnerCompanyGstin,
          address: settings.partnerCompanyAddress || '',
        });
        setSelectedPartnerId(settings.partnerCompanyId);
      } else {
        setLinkedPartner(null);
        setSelectedPartnerId('');
      }

      try {
        const authUser = await getAuthUser();
        let compQuery = supabase.from('companies').select('id, name, gstin, address, created_by, user_id').eq('is_deleted', false);
        if (authUser && authUser.id !== 'local-user-1') {
          compQuery = compQuery.or(`created_by.eq.${authUser.id},user_id.eq.${authUser.id}`);
        }
        const { data: allComps } = await compQuery.order('name');
        const registered = (allComps || []).filter((c: any) => {
          if (c.id === cid) return false;
          return String(c.gstin || '').trim().length > 0;
        });
        setRegisteredWorkspaces(
          registered.map((c: any) => ({
            id: c.id,
            name: c.name || '',
            gstin: String(c.gstin || '').trim(),
            address: c.address || '',
          }))
        );
      } catch {}

      await fetchRecycleData();
    } catch (err) {
      console.error('Settings load error:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
  }, [cid]);

  const handleRecover = async (item: any) => {
    setRecycleNotice(null);
    try {
      await runAccountingTransaction(
        { operationType: 'recycle_bin_restore', workspaceId: item.table === 'companies' ? item.id : cid },
        async () => {
          const { error } = await supabase.from(item.table).update({ is_deleted: false }).eq('id', item.id);
          if (error) throw error;
          if (item.table === 'purchase_orders' && cid) {
            try {
              const local = JSON.parse(localStorage.getItem(`purchase_orders_${cid}`) || '[]');
              if (Array.isArray(local) && local.length > 0) {
                const updated = local.map((row: any) =>
                  String(row.id) === String(item.id) ? { ...row, is_deleted: false } : row
                );
                localStorage.setItem(`purchase_orders_${cid}`, JSON.stringify(updated));
              }
            } catch {}
          }
        }
      );
      await fetchRecycleData();
      window.dispatchEvent(new Event('appSettingsChanged'));
      setRecycleNotice({ type: 'success', text: `Restored "${item.label}".` });
    } catch (err: any) {
      setRecycleNotice({ type: 'error', text: `Recovery failed: ${err.message}` });
    }
  };

  const canPartnerConnect = hasEntitlement('gstPartnerConnect');
  const canPartnerGstInvoice = hasEntitlement('gstPartnerInvoicing');
  const isCompanyRegistered = Boolean(workspaceInfo.gstin && workspaceInfo.gstin.trim().length > 0);
  const canEnableGst = isCompanyRegistered || Boolean(canPartnerGstInvoice && linkedPartner?.gstin);

  const handleConnectPartnerWorkspace = async () => {
    if (!cid || !canPartnerConnect) return;
    const chosen = registeredWorkspaces.find((w) => w.id === selectedPartnerId);
    if (!chosen) {
      setGstNotice({ type: 'error', text: 'Select a registered GST workspace to connect.' });
      return;
    }
    setGstNotice(null);
    setLinkingPartner(true);
    try {
      await linkPartnerCompany(cid, chosen);
      setLinkedPartner(chosen);
      setGstConfig((prev) => ({ ...prev, enabled: true }));
      setGstNotice({
        type: 'info',
        text: `Connected with "${chosen.name}" (${chosen.gstin}).`,
      });
    } catch (err: any) {
      setGstNotice({ type: 'error', text: err?.message || 'Failed to connect GST workspace.' });
    } finally {
      setLinkingPartner(false);
    }
  };

  const handleDisconnectPartnerWorkspace = async () => {
    if (!cid) return;
    setGstNotice(null);
    setLinkingPartner(true);
    try {
      await unlinkPartnerCompany(cid);
      setLinkedPartner(null);
      setSelectedPartnerId('');
      if (!isCompanyRegistered) {
        setGstConfig((prev) => ({ ...prev, enabled: false }));
      }
      setGstNotice({ type: 'info', text: 'Disconnected partner workspace.' });
    } catch (err: any) {
      setGstNotice({ type: 'error', text: err?.message || 'Failed to disconnect partner workspace.' });
    } finally {
      setLinkingPartner(false);
    }
  };

  const toggleGST = (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    setGstNotice(null);
    if (!canEnableGst) {
      setGstNotice({
        type: 'error',
        text: 'Add a valid 15-digit GSTIN in Business Profile before enabling GST.',
      });
      return;
    }
    const newEnabled = !gstConfig.enabled;
    const newConfig = { ...gstConfig, enabled: newEnabled };
    setGstConfig(newConfig);

    if (cid) {
      const currentSettings = getAppSettings();
      const updatedSettings = {
        ...currentSettings,
        gstEnabled: newEnabled,
        gstType: newConfig.type,
      };
      localStorage.setItem(`appSettings_${cid}`, JSON.stringify(updatedSettings));
      window.dispatchEvent(new Event('appSettingsChanged'));
    }
  };

  const handleUpdateBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cid) return;
    setBusinessNotice(null);
    if (workspaceInfo.gstin && workspaceInfo.gstin.trim().length > 0) {
      if (!validateGstin(workspaceInfo.gstin)) {
        setBusinessNotice({
          type: 'error',
          text: 'Enter a valid 15-digit GSTIN or leave blank for unregistered businesses.',
        });
        return;
      }
    }
    setSaving(true);
    try {
      await safeSupabaseSave('companies', workspaceInfo, cid);
      localStorage.setItem('activeCompanyName', workspaceInfo.name);
      localStorage.setItem('activeCompanyGstin', workspaceInfo.gstin || '');
      localStorage.setItem('activeCompanyAddress', workspaceInfo.address || '');
      localStorage.setItem(`company_gstin_${cid}`, workspaceInfo.gstin || '');
      localStorage.setItem(`company_name_${cid}`, workspaceInfo.name || '');
      localStorage.setItem(`company_address_${cid}`, workspaceInfo.address || '');

      const isNowRegistered = Boolean(workspaceInfo.gstin && workspaceInfo.gstin.trim().length > 0);
      const effectiveGstOn = isNowRegistered ? gstConfig.enabled : false;

      const currentSettings = getAppSettings();
      const updatedSettings = {
        ...currentSettings,
        companyGstin: workspaceInfo.gstin || '',
        gstEnabled: effectiveGstOn,
        gstType: gstConfig.type,
        invoicePrefix: invoicePrefix.trim() || '2026-27-000',
      };
      localStorage.setItem(`appSettings_${cid}`, JSON.stringify(updatedSettings));
      setGstConfig((prev) => ({ ...prev, enabled: effectiveGstOn }));

      if (effectiveGstOn) {
        const ledgersToEnsure = gstConfig.type === 'CGST - SGST' ? ['CGST', 'SGST'] : ['IGST'];
        for (const name of ledgersToEnsure) {
          const { data: existing } = await supabase
            .from('duties_taxes')
            .select('id')
            .eq('company_id', cid)
            .eq('name', name)
            .eq('is_deleted', false)
            .maybeSingle();
          if (!existing) {
            await safeSupabaseSave('duties_taxes', {
              name,
              type: 'Charge',
              calc_method: 'Fixed',
              fixed_amount: 0,
              rate: 0,
              apply_on: 'Subtotal',
              is_default: true,
              is_deleted: false,
            });
          }
        }
      }

      window.dispatchEvent(new Event('appSettingsChanged'));
      window.dispatchEvent(new Event('companyUpdated'));
      setBusinessNotice({ type: 'success', text: 'Business details saved.' });
    } catch (err: any) {
      setBusinessNotice({ type: 'error', text: `Update failed: ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!cid) return;
    setDangerError(null);
    try {
      const { error } = await supabase.from('companies').update({ is_deleted: true }).eq('id', cid);
      if (error) throw error;
      localStorage.removeItem('activeCompanyId');
      localStorage.removeItem('activeCompanyName');
      navigate('/companies', { replace: true });
    } catch (err: any) {
      setDangerError(`Delete failed: ${err.message}`);
    }
  };

  const recycleCategories = useMemo(() => {
    const origins = Array.from(new Set(deletedItems.map((i) => i.origin))).sort();
    return ['All', ...origins];
  }, [deletedItems]);

  useEffect(() => {
    if (recycleTab !== 'All' && !recycleCategories.includes(recycleTab)) {
      setRecycleTab('All');
    }
  }, [recycleCategories, recycleTab]);

  const filteredDeleted = deletedItems.filter((item) => recycleTab === 'All' || item.origin === recycleTab);
  const isPaidActive = isActivePaidLifecycleState(lifecycleState);

  const handleActivateLicenseKey = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLicenseActionMsg(null);
    setLicenseActionError(null);
    const trimmed = licenseKeyInput.trim();
    if (!trimmed) {
      setLicenseActionError('Enter a valid license key.');
      return;
    }
    setActivatingLicense(true);
    try {
      const res = await activateLicense(trimmed);
      if (res.success) {
        setLicenseKeyInput('');
        setLicenseActionMsg('License verified and linked to your account.');
      } else {
        setLicenseActionError(res.error || 'Could not activate this license key.');
      }
    } catch (err: any) {
      setLicenseActionError(err?.message || 'License activation failed.');
    } finally {
      setActivatingLicense(false);
    }
  };

  const handleTransferBeaconSeat = async (releaseDeviceId?: string) => {
    setLicenseActionMsg(null);
    setLicenseActionError(null);
    setTransferringBeacon(true);
    try {
      const res = await transferLicenseToThisDevice(releaseDeviceId);
      if (res.success) {
        setLicenseActionMsg('License seat transferred to this PC.');
      } else {
        setLicenseActionError(res.error || 'Failed to transfer license seat.');
      }
    } catch (err: any) {
      setLicenseActionError(err?.message || 'License transfer failed.');
    } finally {
      setTransferringBeacon(false);
    }
  };

  const handleRefreshLicenseState = async () => {
    setLicenseActionMsg(null);
    setLicenseActionError(null);
    setRefreshingLicense(true);
    try {
      await refreshLicense();
      setLicenseActionMsg('License status synced.');
    } catch (err: any) {
      setLicenseActionError(err?.message || 'Could not sync license status.');
    } finally {
      setRefreshingLicense(false);
    }
  };

  const handleConfirmSwitchTrialPlan = async (targetPlan: PaidPlanId) => {
    setLicenseActionMsg(null);
    setLicenseActionError(null);
    const res = await switchTrialPlan(targetPlan);
    if (res.success) {
      setLicenseActionMsg(`Switched 14-day trial to ${PLAN_CATALOG[targetPlan].name}.`);
    }
    return res;
  };

  const navGroups: Array<{
    heading: string;
    items: Array<{ id: SettingsTabId; label: string; icon: React.ComponentType<{ className?: string }>; danger?: boolean }>;
  }> = [
    {
      heading: 'Workspace',
      items: [
        { id: 'business', label: 'Business Profile', icon: Building2 },
        { id: 'gst', label: 'GST & Taxes', icon: Percent },
        { id: 'appearance', label: 'Appearance', icon: Sun },
      ],
    },
    {
      heading: 'Account',
      items: [
        { id: 'devices', label: 'Registered Devices', icon: Shield },
        { id: 'license', label: 'License & Plan', icon: ShieldCheck },
      ],
    },
    {
      heading: 'System',
      items: [
        { id: 'updates', label: 'Updates', icon: Cpu },
        { id: 'backup', label: 'Backup & Data', icon: HardDrive },
        { id: 'recycle', label: 'Recycle Bin', icon: Trash2 },
        { id: 'danger', label: 'Danger Zone', icon: AlertTriangle, danger: true },
      ],
    },
  ];

  if (loading) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-white dark:bg-slate-900">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-white dark:bg-slate-900 flex flex-col font-sans overflow-hidden">
      {/* Single Clean Header */}
      <div className="flex items-center justify-between gap-4 px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <h2 className="text-base font-normal text-slate-900 dark:text-white tracking-tight">
          Settings
        </h2>

        <button
          type="button"
          onClick={handleClose}
          className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          title="Close Settings"
          aria-label="Close Settings"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Main Split Shell */}
      <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
        {/* Left Navigation Rail */}
        <aside className="w-full md:w-56 bg-slate-50/70 dark:bg-slate-950/50 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 shrink-0 overflow-x-auto md:overflow-y-auto custom-scrollbar">
          <div className="p-2.5 md:p-4 flex flex-row md:flex-col gap-2 md:gap-5">
            {navGroups.map((group) => (
              <div key={group.heading} className="flex flex-row md:flex-col gap-0.5 shrink-0">
                <div className="hidden md:block px-2.5 pb-1.5 text-[11px] font-normal text-slate-400 dark:text-slate-500">
                  {group.heading}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`flex items-center gap-2.5 whitespace-nowrap shrink-0 md:w-full px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                        item.danger
                          ? isActive
                            ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-medium'
                            : 'text-red-600 dark:text-red-400 hover:bg-red-50/60 dark:hover:bg-red-950/25 font-normal'
                          : isActive
                          ? 'bg-white dark:bg-slate-800/90 text-slate-900 dark:text-white border border-slate-200/80 dark:border-slate-700/80 font-medium'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/40 border border-transparent font-normal'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          item.danger
                            ? 'text-red-500'
                            : isActive
                            ? 'text-primary'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </aside>

        {/* Right Scrollable Panel */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-6 md:px-10 md:py-8 bg-white dark:bg-slate-900 custom-scrollbar">
          {/* TAB 1: Business Profile */}
          {activeTab === 'business' && (
            <form onSubmit={handleUpdateBusiness} className="max-w-xl space-y-6">
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Business Profile</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Details displayed on invoices, bills, and tax reports.
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-dark text-white px-4 py-2 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save</span>
                </button>
              </div>

              {businessNotice && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    businessNotice.type === 'success'
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {businessNotice.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{businessNotice.text}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBusinessNotice(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-normal text-slate-600 dark:text-slate-400 block">
                      Business Name
                    </label>
                    <input
                      type="text"
                      required
                      value={workspaceInfo.name}
                      onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, name: e.target.value })}
                      className="w-full h-10 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-lg text-sm font-normal outline-none focus:border-primary"
                      placeholder="Legal business name"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-normal text-slate-600 dark:text-slate-400 block">
                      GSTIN
                    </label>
                    <input
                      type="text"
                      value={workspaceInfo.gstin}
                      onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, gstin: e.target.value.toUpperCase() })}
                      className="w-full h-10 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-lg text-sm font-mono uppercase outline-none focus:border-primary"
                      placeholder="Optional"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-normal text-slate-600 dark:text-slate-400 block">
                    Address
                  </label>
                  <textarea
                    rows={2}
                    value={workspaceInfo.address}
                    onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, address: e.target.value })}
                    className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-lg text-sm font-normal outline-none focus:border-primary resize-none"
                    placeholder="Office or shop address"
                  />
                </div>

                <div className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-normal text-slate-600 dark:text-slate-400">
                      Invoice Prefix
                    </label>
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Next: {loadingNextNo ? '...' : nextInvoiceNo || '—'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={invoicePrefix}
                    onChange={(e) => setInvoicePrefix(e.target.value)}
                    className="w-full sm:max-w-xs h-10 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-lg text-sm font-mono tabular-nums uppercase outline-none focus:border-primary"
                    placeholder="2026-27-000"
                  />
                </div>
              </div>
            </form>
          )}

          {/* TAB 2: GST & Taxes */}
          {activeTab === 'gst' && (
            <div className="max-w-xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">GST & Taxes</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Manage GST invoicing and workspace tax linking.
                </p>
              </div>

              {gstNotice && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                    gstNotice.type === 'error'
                      ? 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                      : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{gstNotice.text}</span>
                </div>
              )}

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white flex items-center gap-2">
                      <span>Enable GST</span>
                      {!canEnableGst && <Lock className="w-3.5 h-3.5 text-slate-400" />}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {canEnableGst
                        ? 'Apply CGST, SGST, or IGST automatically on invoices.'
                        : 'Add a 15-digit GSTIN in Business Profile to enable GST.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={toggleGST}
                    disabled={!canEnableGst}
                    aria-label="Toggle GST"
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 items-center ${
                      !canEnableGst
                        ? 'opacity-45 cursor-not-allowed bg-slate-200 dark:bg-slate-700'
                        : gstConfig.enabled
                        ? 'bg-primary cursor-pointer'
                        : 'bg-slate-200 dark:bg-slate-700 cursor-pointer'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                        gstConfig.enabled && canEnableGst ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {gstConfig.enabled && canEnableGst && (
                  <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        Default Tax Type
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Used as default for new invoices and bills.
                      </p>
                    </div>
                    <select
                      value={gstConfig.type}
                      onChange={(e) => {
                        const newType = e.target.value;
                        setGstConfig({ ...gstConfig, type: newType });
                        if (cid) {
                          const currentSettings = getAppSettings();
                          localStorage.setItem(
                            `appSettings_${cid}`,
                            JSON.stringify({ ...currentSettings, gstType: newType })
                          );
                          window.dispatchEvent(new Event('appSettingsChanged'));
                        }
                      }}
                      className="h-9 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-xs font-normal outline-none cursor-pointer"
                    >
                      <option value="CGST - SGST">CGST - SGST (Intra-State)</option>
                      <option value="IGST">IGST (Inter-State)</option>
                    </select>
                  </div>
                )}

                {/* Registered ↔ Unregistered GST Partner Workspace Connection */}
                {!canPartnerConnect ? (
                  <>
                    <div
                      className="py-4 flex items-start justify-between gap-3 select-none"
                      title="Available in Professional Plan"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Link2 className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
                        <div>
                          <div className="text-sm font-normal text-slate-400 dark:text-slate-500">
                            Connect Registered GST Workspace
                          </div>
                          <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                            Link an unregistered workspace with a GST-registered workspace.
                          </p>
                        </div>
                      </div>
                      <Crown className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" aria-label="Professional Plan" />
                    </div>
                    <div
                      className="py-4 flex items-start justify-between gap-3 select-none"
                      title="Available in Professional Plan"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <FileText className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
                        <div>
                          <div className="text-sm font-normal text-slate-400 dark:text-slate-500">
                            Generate GST Invoice in Unregistered Workspace
                          </div>
                          <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                            Issue GST invoices through a connected registered workspace.
                          </p>
                        </div>
                      </div>
                      <Crown className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" aria-label="Professional Plan" />
                    </div>
                  </>
                ) : isCompanyRegistered ? (
                  <div className="py-4 flex items-start gap-2.5">
                    <Link2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        Ready for Workspace Linking
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        This registered workspace (<span className="font-mono">{workspaceInfo.gstin}</span>) can be linked from any unregistered workspace.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="py-4 space-y-3">
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        Connect Registered GST Workspace
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Link to a registered workspace to generate GST invoices.
                      </p>
                    </div>

                    {linkedPartner ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2.5 px-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
                        <div>
                          <div className="font-medium text-slate-900 dark:text-white">
                            {linkedPartner.name}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            {linkedPartner.gstin}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleDisconnectPartnerWorkspace}
                          disabled={linkingPartner}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-medium transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Unlink className="w-3.5 h-3.5" />
                          <span>Disconnect</span>
                        </button>
                      </div>
                    ) : registeredWorkspaces.length === 0 ? (
                      <p className="text-xs text-slate-400 dark:text-slate-500">
                        No registered GST workspace available in your account.
                      </p>
                    ) : (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={selectedPartnerId}
                          onChange={(e) => setSelectedPartnerId(e.target.value)}
                          className="flex-1 h-9 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-xs outline-none focus:border-primary"
                        >
                          <option value="">Select a registered workspace...</option>
                          {registeredWorkspaces.map((ws) => (
                            <option key={ws.id} value={ws.id}>
                              {ws.name} ({ws.gstin})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={handleConnectPartnerWorkspace}
                          disabled={linkingPartner || !selectedPartnerId}
                          className="inline-flex items-center justify-center gap-1.5 px-4 h-9 bg-primary hover:bg-primary-dark text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          {linkingPartner ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                          <span>Connect</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: Appearance */}
          {activeTab === 'appearance' && (
            <div className="max-w-xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Appearance</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choose your preferred interface theme.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <button
                  type="button"
                  onClick={() => setDarkMode(false)}
                  className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                    !isDarkMode
                      ? 'border-primary bg-primary/[0.04] dark:bg-primary/10'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <Sun className={`w-4 h-4 ${!isDarkMode ? 'text-primary' : 'text-slate-400'}`} />
                    {!isDarkMode && <CheckCircle2 className="w-4 h-4 text-primary" />}
                  </div>
                  <div className="text-sm font-medium text-slate-900 dark:text-white">Light</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Bright canvas for daytime work.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDarkMode(true)}
                  className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                    isDarkMode
                      ? 'border-primary bg-primary/[0.04] dark:bg-primary/10'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <Moon className={`w-4 h-4 ${isDarkMode ? 'text-primary' : 'text-slate-400'}`} />
                    {isDarkMode && <CheckCircle2 className="w-4 h-4 text-primary" />}
                  </div>
                  <div className="text-sm font-medium text-slate-900 dark:text-white">Dark</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Low-glare palette for dim spaces.
                  </p>
                </button>
              </div>

              <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3.5">
                <div>
                  <h4 className="text-sm font-medium text-slate-900 dark:text-white">
                    Printable GST Tax Invoice Theme
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Choose from 10 GST invoice templates and customize colors, typography, and printed sections.
                  </p>
                </div>

                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className="w-9 h-9 rounded-lg border border-black/10 shrink-0 flex items-center justify-center text-white"
                      style={{ backgroundColor: invoiceTheme.accentColor }}
                    >
                      <Palette className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {getTemplateById(invoiceTheme.templateId).name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{getFontById(invoiceTheme.fontFamily).label}</span>
                        <span>·</span>
                        <span className="font-mono uppercase">{invoiceTheme.accentColor}</span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsInvoiceThemeModalOpen(true)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-primary hover:bg-primary-dark text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Palette className="w-3.5 h-3.5" />
                    <span>Change template theme</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: Registered Devices */}
          {activeTab === 'devices' && (
            <div className="max-w-2xl space-y-5">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Registered Devices</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Devices authorized for {userEmail || 'your account'}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadDevices}
                  disabled={devicesLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {devicesLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>Refresh</span>
                </button>
              </div>

              {deviceActionMsg && (
                <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs rounded-lg flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-primary" />
                  <span>{deviceActionMsg}</span>
                </div>
              )}

              {devicesLoading ? (
                <div className="py-12 text-center">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto text-primary" />
                </div>
              ) : devices.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                  <Laptop className="w-6 h-6 mx-auto text-slate-400 mb-2" />
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-300">No registered devices</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                  {devices.map((device) => (
                    <div
                      key={device.id}
                      className={`py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        device.isRevoked ? 'opacity-65' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Laptop className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                            <span className="font-medium text-slate-900 dark:text-white truncate">
                              {device.deviceName || 'Registered Device'}
                            </span>
                            {device.isCurrentDevice && (
                              <span className="text-xs font-normal text-primary">· This device</span>
                            )}
                            <span
                              className={`text-xs font-normal ${
                                device.isRevoked
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              · {device.isRevoked ? 'Revoked' : 'Active'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums">
                            Last verified {new Date(device.lastVerifiedAt).toLocaleString()}
                          </p>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {!device.isRevoked && (
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeDevice({ isOpen: true, device })}
                            disabled={revokingDeviceId === device.id}
                            className="px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            {revokingDeviceId === device.id ? 'Revoking...' : 'Revoke'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: License & Plan */}
          {activeTab === 'license' && (
            <div className="max-w-2xl space-y-6">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">License & Plan</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {accountEmail || userEmail || 'Active Account'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRefreshLicenseState}
                  disabled={refreshingLicense || licenseLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingLicense || licenseLoading ? 'animate-spin' : ''}`} />
                  <span>Sync</span>
                </button>
              </div>

              {offlineFallback && (
                <div className="px-3.5 py-2.5 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                  <WifiOff className="w-4 h-4 shrink-0" />
                  <span>
                    Offline grace active until{' '}
                    {offlineValidation?.offlineGraceUntil ? formatDate(offlineValidation.offlineGraceUntil) : 'next check'}.
                  </span>
                </div>
              )}

              {/* Unified Quiet Summary Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3.5 px-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400 block">Plan</span>
                  <span className="font-medium text-slate-900 dark:text-white mt-0.5 block capitalize">
                    {lifecycleState === 'trial'
                      ? trialPlan === 'professional'
                        ? 'Professional'
                        : 'Standard'
                      : plan === 'none'
                      ? 'None'
                      : plan}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Status</span>
                  <span
                    className={`font-medium mt-0.5 inline-flex items-center gap-1 ${
                      isPaidActive || lifecycleState === 'trial'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {isPaidActive || lifecycleState === 'trial' ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                    <span>{formatLifecycleStateLabel(lifecycleState)}</span>
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Billing</span>
                  <span className="font-medium text-slate-800 dark:text-slate-200 mt-0.5 block capitalize">
                    {billingCycle || '14-Day Trial'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Valid Until</span>
                  <span className="font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200 mt-0.5 block truncate">
                    {billingCycle === 'lifetime'
                      ? 'Lifetime'
                      : expiresAt
                      ? `${formatDate(expiresAt)}${typeof daysRemaining === 'number' ? ` (${daysRemaining}d)` : ''}`
                      : licenseKeyMasked || '—'}
                  </span>
                </div>
              </div>

              {/* 14-Day Trial Plan Switcher (Email + Z-PIN Gated) */}
              {!devMode && lifecycleState === 'trial' && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3.5 px-4 border border-slate-200 dark:border-slate-800 rounded-xl">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-white">
                      {trialPlan === 'professional' ? 'Professional' : 'Standard'} Trial ·{' '}
                      <span className="text-slate-500 dark:text-slate-400 font-normal tabular-nums">
                        {daysRemaining} of 14 days left
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Verify your email and Z-PIN to switch trial plans.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsSwitchPlanModalOpen(true)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-dark text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    <span>Switch Plan</span>
                  </button>
                </div>
              )}

              {/* Activate License Key */}
              <form onSubmit={handleActivateLicenseKey} className="space-y-2.5">
                <label className="text-xs font-normal text-slate-600 dark:text-slate-400 block">
                  Activate License Key
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={licenseKeyInput}
                    onChange={(e) => setLicenseKeyInput(e.target.value.toUpperCase())}
                    placeholder="ZP-PRO-XXXX-XXXX"
                    className="flex-1 h-10 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-lg text-xs font-mono uppercase outline-none focus:border-primary"
                  />
                  <button
                    type="submit"
                    disabled={activatingLicense || !licenseKeyInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 h-10 bg-primary hover:bg-primary-dark text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {activatingLicense && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{activatingLicense ? 'Verifying...' : 'Activate'}</span>
                  </button>
                </div>

                {licenseActionMsg && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{licenseActionMsg}</span>
                  </p>
                )}
                {licenseActionError && (
                  <p className="text-xs text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{licenseActionError}</span>
                  </p>
                )}
              </form>

              {/* License Beacon Seat Management */}
              {(isPaidActive || beacon.activeDevices.length > 0) && (
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-slate-400" />
                      <span className="text-xs font-medium text-slate-900 dark:text-white tabular-nums">
                        Active PCs ({beacon.activeDevices.length} / {beacon.maxDevices})
                      </span>
                    </div>
                    {(beacon.status === 'transfer_required' || beacon.status === 'revoked') && (
                      <button
                        type="button"
                        onClick={() => handleTransferBeaconSeat()}
                        disabled={transferringBeacon}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {transferringBeacon ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
                        <span>Transfer to This PC</span>
                      </button>
                    )}
                  </div>

                  {beacon.activeDevices.length > 0 && (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
                      {beacon.activeDevices.map((dev) => (
                        <div key={dev.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {dev.deviceName}
                            </span>
                            {dev.isCurrentDevice && (
                              <span className="text-[11px] text-emerald-600 dark:text-emerald-400 ml-1.5">
                                · This PC
                              </span>
                            )}
                          </div>
                          {!dev.isCurrentDevice && (
                            <button
                              type="button"
                              onClick={() => handleTransferBeaconSeat(dev.id)}
                              disabled={transferringBeacon}
                              className="text-xs font-medium text-primary hover:underline shrink-0 disabled:opacity-50 cursor-pointer"
                            >
                              Replace
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Plan Comparison */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                {(['standard', 'professional'] as PaidPlanId[]).map((planId) => {
                  const catalog = PLAN_CATALOG[planId];
                  const isCurrentPlan =
                    lifecycleState === 'trial' ? trialPlan === planId : plan === planId;
                  return (
                    <div
                      key={planId}
                      className={`rounded-xl p-4 bg-white dark:bg-slate-900 space-y-3 border ${
                        isCurrentPlan
                          ? 'border-primary/70'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-medium text-slate-900 dark:text-white">
                            {catalog.name}
                          </h4>
                          {isCurrentPlan && (
                            <span className="text-[11px] font-normal text-primary">· Current</span>
                          )}
                        </div>
                        <span className="text-sm font-medium font-mono tabular-nums text-slate-900 dark:text-white shrink-0">
                          ₹{catalog.pricing.yearly.toLocaleString('en-IN')}/yr
                        </span>
                      </div>

                      <ul className="space-y-1.5">
                        {catalog.features.map((feat) => (
                          <li
                            key={feat}
                            className="flex items-start gap-2 text-xs font-normal text-slate-600 dark:text-slate-300 leading-snug"
                          >
                            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 6: Updates */}
          {activeTab === 'updates' && (
            <div className="max-w-xl space-y-6">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Updates</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Keep ZenterPrime up to date.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCheckForUpdates(true)}
                  disabled={checkingUpdate}
                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-dark text-white px-3.5 py-2 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {checkingUpdate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>{checkingUpdate ? 'Checking...' : 'Check for Updates'}</span>
                </button>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white font-mono tabular-nums">
                      Version {installedVersion}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {updateMsg || 'Click Check for Updates to check for newer releases.'}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-normal shrink-0 ${
                      updateResult?.status === 'update_available'
                        ? 'text-primary'
                        : updateResult?.status === 'error'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {updateResult?.status === 'update_available' && updateResult.latestRelease
                      ? `v${normalizeVersion(updateResult.latestRelease.version)} available`
                      : updateResult?.status === 'error'
                      ? 'Check failed'
                      : 'Up to date'}
                  </span>
                </div>

                {updateResult?.status === 'update_available' && updateResult.latestRelease && (
                  <div className="py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-medium text-slate-900 dark:text-white">
                          {updateResult.latestRelease.release_name ||
                            `ZenterPrime v${normalizeVersion(updateResult.latestRelease.version)}`}
                        </div>
                        {updateResult.latestRelease.setup_size_bytes && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                            Installer size: {formatBytesCompact(updateResult.latestRelease.setup_size_bytes)}
                          </p>
                        )}
                      </div>

                      {updateDownloadState === 'ready' ? (
                        <button
                          type="button"
                          onClick={handleInstallAndRestartUpdate}
                          disabled={installingUpdate}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg transition-colors shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          {installingUpdate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                          <span>{installingUpdate ? 'Restarting...' : 'Install & Restart'}</span>
                        </button>
                      ) : updateDownloadState === 'downloading' ? (
                        <span className="text-xs font-mono tabular-nums text-primary shrink-0">
                          Downloading {updateDownloadPct}%
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={handleDownloadReleaseUpdate}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-primary hover:bg-primary-dark text-white text-xs font-medium rounded-lg transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{desktopMode ? 'Download & Install' : 'Download (.exe)'}</span>
                        </button>
                      )}
                    </div>

                    {updateDownloadState === 'downloading' && (
                      <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-primary transition-all duration-200"
                          style={{ width: `${Math.max(4, updateDownloadPct)}%` }}
                        />
                      </div>
                    )}

                    {updateDownloadErr && (
                      <p className="text-xs text-rose-600 dark:text-rose-400">{updateDownloadErr}</p>
                    )}

                    {updateResult.latestRelease.release_notes && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-lg border border-slate-200 dark:border-slate-700 whitespace-pre-line">
                        {updateResult.latestRelease.release_notes}
                      </div>
                    )}

                    {sanitizeExternalReleaseUrl(updateResult.latestRelease.release_page_url) && (
                      <a
                        href={sanitizeExternalReleaseUrl(updateResult.latestRelease.release_page_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-normal text-primary hover:underline"
                      >
                        <span>Release notes on GitHub</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                )}

                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Automatic Update Checks
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Notify when a newer version is available on startup.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !autoUpdateNotifs;
                      setAutoUpdateNotifs(next);
                      setAutoUpdateEnabled(next);
                    }}
                    aria-label="Toggle automatic update checks"
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 items-center cursor-pointer ${
                      autoUpdateNotifs ? 'bg-primary' : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                        autoUpdateNotifs ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 7: Backup & Data */}
          {activeTab === 'backup' && (
            <div className="max-w-xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Backup & Data</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Export or restore workspace backups anytime.
                </p>
              </div>

              {backupStatusText && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    backupStatusText.type === 'success'
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  <span>{backupStatusText.text}</span>
                  <button
                    type="button"
                    onClick={() => setBackupStatusText(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                    aria-label="Dismiss backup status"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Download Backup
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Save a complete JSON backup of this workspace.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(backupBusy)}
                    onClick={handleDownloadBackup}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-primary hover:bg-primary-dark text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {backupBusy === 'download' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                    <span>Download</span>
                  </button>
                </div>

                <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Restore Backup
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Import records from a saved backup file.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsRestoreModalOpen(true)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>
                </div>

                <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Export to Local Folder
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Write workspace tables directly to a folder on this PC.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(backupBusy)}
                    onClick={handleExportDiskFolder}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {backupBusy === 'export' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOutput className="w-3.5 h-3.5" />}
                    <span>Export Folder</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 8: Recycle Bin */}
          {activeTab === 'recycle' && (
            <div className="max-w-2xl space-y-5">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">Recycle Bin</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Restore deleted records back to your workspace.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={fetchRecycleData}
                  disabled={recycleLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-xs font-medium cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${recycleLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {recycleNotice && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    recycleNotice.type === 'success'
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  <span>{recycleNotice.text}</span>
                  <button
                    type="button"
                    onClick={() => setRecycleNotice(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                    aria-label="Dismiss recycle notice"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {deletedItems.length > 0 && recycleCategories.length > 2 && (
                <div className="flex flex-wrap gap-1.5">
                  {recycleCategories.map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setRecycleTab(tab)}
                      className={`px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer ${
                        recycleTab === tab
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white font-normal'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              )}

              {recycleLoading ? (
                <div className="py-14 text-center">
                  <Loader2 className="w-5 h-5 animate-spin inline text-primary" />
                </div>
              ) : filteredDeleted.length === 0 ? (
                <div className="py-14 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
                  <Trash className="w-6 h-6 mx-auto text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-normal text-slate-500">Recycle bin is empty.</p>
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 font-medium text-[11px]">
                      <tr>
                        <th className="py-2.5 px-3.5 font-medium">Record</th>
                        <th className="py-2.5 px-3.5 font-medium">Category</th>
                        <th className="py-2.5 px-3.5 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                      {filteredDeleted.map((item, idx) => (
                        <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3.5 font-medium text-slate-900 dark:text-white">{item.label}</td>
                          <td className="py-2.5 px-3.5 text-slate-500 dark:text-slate-400">{item.origin}</td>
                          <td className="py-2.5 px-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleRecover(item)}
                              className="px-2.5 py-1 text-primary hover:underline text-xs font-medium cursor-pointer"
                            >
                              Restore
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 9: Danger Zone */}
          {activeTab === 'danger' && (
            <div className="max-w-xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-[15px] font-medium text-red-600 dark:text-red-400">Danger Zone</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Destructive workspace actions.
                </p>
              </div>

              {dangerError && (
                <div className="px-3.5 py-2.5 bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-lg text-xs text-rose-700 dark:text-rose-300">
                  {dangerError}
                </div>
              )}

              <div className="py-4 border-t border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-white">
                    Delete Workspace
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Move &ldquo;{workspaceInfo.name || activeCompany?.name || 'this workspace'}&rdquo; to the Recycle Bin.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteWorkspace(true)}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Delete Workspace
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirm Revoke Device */}
      <ConfirmDialog
        isOpen={confirmRevokeDevice.isOpen}
        onClose={() => setConfirmRevokeDevice({ isOpen: false, device: null })}
        onConfirm={() => {
          if (confirmRevokeDevice.device) {
            executeRevokeDevice(confirmRevokeDevice.device);
          }
        }}
        title="Revoke Device Access"
        message={`Revoke "${confirmRevokeDevice.device?.deviceName || 'this device'}"? That device will need to verify your Z-PIN again before signing in.`}
        confirmLabel="Revoke"
        variant="danger"
      />

      {/* Confirm Delete Workspace */}
      <ConfirmDialog
        isOpen={confirmDeleteWorkspace}
        onClose={() => setConfirmDeleteWorkspace(false)}
        onConfirm={handleDeleteWorkspace}
        title="Delete Workspace"
        message={`Move "${workspaceInfo.name || activeCompany?.name || 'this workspace'}" and its records to the Recycle Bin?`}
        confirmLabel="Delete Workspace"
        variant="danger"
      />

      <BackupRestoreModal
        isOpen={isRestoreModalOpen}
        onClose={() => setIsRestoreModalOpen(false)}
        onSuccess={() => {
          setIsRestoreModalOpen(false);
          setBackupStatusText({ type: 'success', text: 'Workspace restored successfully.' });
          loadProfile();
        }}
      />

      <SwitchTrialPlanModal
        isOpen={isSwitchPlanModalOpen}
        onClose={() => setIsSwitchPlanModalOpen(false)}
        currentPlan={trialPlan === 'professional' ? 'professional' : 'standard'}
        accountEmail={accountEmail || userEmail || ''}
        userId={currentUserId}
        onConfirmSwitch={handleConfirmSwitchTrialPlan}
      />

      <InvoiceThemeCustomizerModal
        isOpen={isInvoiceThemeModalOpen}
        onClose={() => setIsInvoiceThemeModalOpen(false)}
        onSaved={(saved) => setInvoiceTheme(saved)}
      />
    </div>
  );
};

export default Settings;
