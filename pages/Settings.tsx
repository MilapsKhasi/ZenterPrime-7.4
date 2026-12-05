import React, { useState, useEffect } from 'react';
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
  Save,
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
  ChevronRight,
} from 'lucide-react';
import {
  getActiveCompanyId,
  safeSupabaseSave,
  getAppSettings,
  formatDate,
  calculateNextInvoiceNumber,
  filterActualSalesInvoices,
  validateGstin,
} from '../utils/helpers';
import { supabase, getAuthUser } from '../lib/supabase';
import { runAccountingTransaction } from '../lib/offlineTransaction';
import ConfirmDialog from '../components/ConfirmDialog';
import { exportFullDatabaseToFolder } from '../utils/offlineHelper';
import { useLicense } from '../context/LicenseContext';
import { useCompany } from '../context/CompanyContext';
import { listUserDevices, revokeUserDevice, RegisteredDeviceItem } from '../lib/deviceAuth';
import { createFullWorkspaceBackup, downloadBackupPackage } from '../utils/backupRestoreHelper';
import { BackupRestoreModal } from '../components/BackupRestoreModal';
import {
  PLAN_CATALOG,
  ENTITLEMENT_LABELS,
  formatLifecycleStateLabel,
  isActivePaidLifecycleState,
  type EntitlementKey,
} from '../lib/licensing';
import { APP_VERSION, APP_VERSION_LABEL } from '../types';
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
  const {
    plan,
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
  } = useLicense();

  const handleClose = () => {
    if (onClose) onClose();
    else navigate(-1);
  };

  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [userEmail, setUserEmail] = useState('');

  // Inline feedback banners (zero window.alert)
  const [businessNotice, setBusinessNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [gstNotice, setGstNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [recycleNotice, setRecycleNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [dangerError, setDangerError] = useState<string | null>(null);

  // Confirm Dialog states (zero window.confirm)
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
  const [updateMsg, setUpdateMsg] = useState('Click "Check for Updates" to query latest release.');
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [autoUpdateNotifs, setAutoUpdateNotifs] = useState<boolean>(() => getAutoUpdateEnabled());
  const [updateDownloadState, setUpdateDownloadState] = useState<'idle' | 'downloading' | 'ready' | 'error'>('idle');
  const [updateDownloadPct, setUpdateDownloadPct] = useState<number>(0);
  const [updateDownloadedPath, setUpdateDownloadedPath] = useState<string | null>(null);
  const [updateDownloadErr, setUpdateDownloadErr] = useState<string | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  // Backup State
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(true);
  const [backupSchedule, setBackupSchedule] = useState('Every 1 Hour (Default)');
  const [backupFolder] = useState('Documents\\ZenterPrime\\Backups');
  const [backupStatusText, setBackupStatusText] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [backupSnapshots, setBackupSnapshots] = useState<any[]>([]);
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
    if (manual) {
      setUpdateMsg('Fetching latest release from app_releases...');
    }
    try {
      const res = await checkForAppUpdate({ force: manual });
      setInstalledVersion(res.currentVersion);
      setUpdateResult(res);
      setUpdateMsg(`${res.message} (Checked ${res.checkedAt})`);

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
        setDeviceActionMsg('Device access revoked. Subsequent visits from that browser will require 4-digit Z-PIN verification.');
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
      const computedNext = calculateNextInvoiceNumber(prefix, latestNo);
      setNextInvoiceNo(computedNext);
    } catch (err) {
      console.error('Error fetching next invoice number:', err);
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

  const handleExportDiskFolder = async () => {
    try {
      const res = await exportFullDatabaseToFolder();
      if (res?.success) {
        setBackupStatusText({
          type: 'success',
          text: `Data saved to local disk folder (${res.folder || res.filename}).`,
        });
      }
    } catch (err: any) {
      setBackupStatusText({ type: 'error', text: err.message || 'Backup export failed.' });
    }
  };

  const loadBackups = async (companyNameOverride?: string) => {
    const now = new Date();
    const labelName = companyNameOverride || workspaceInfo.name || activeCompany?.name || 'Workspace';
    const snaps = [
      {
        name: `AutoBackup_${labelName}_${formatDate(now.toISOString()).replace(/\//g, '-')}.json`,
        time: 'Latest snapshot',
        records: 'Full Ledger',
        size: 'JSON',
      },
    ];
    setBackupSnapshots(snaps);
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
        await loadBackups(data.name || '');
      } else {
        await loadBackups();
      }

      const settings = getAppSettings();
      setGstConfig({
        enabled: settings.gstEnabled,
        type: settings.gstType || 'CGST - SGST',
      });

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
      setRecycleNotice({ type: 'success', text: `Restored "${item.label}" back into active records.` });
    } catch (err: any) {
      setRecycleNotice({ type: 'error', text: `Recovery failed: ${err.message}` });
    }
  };

  const isCompanyRegistered = Boolean(workspaceInfo.gstin && workspaceInfo.gstin.trim().length > 0);
  const canEnableGst = isCompanyRegistered;

  const toggleGST = (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    setGstNotice(null);
    if (!canEnableGst) {
      setGstNotice({
        type: 'error',
        text: 'Add a valid 15-digit GSTIN in Business Profile before enabling GST invoicing.',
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
          text: 'Please enter a valid 15-digit GSTIN or leave the field blank for URD.',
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
      setBusinessNotice({ type: 'success', text: 'Business profile and invoice numbering saved.' });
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

  const filteredDeleted = deletedItems.filter((item) => recycleTab === 'All' || item.origin === recycleTab);
  const isPaidActive = isActivePaidLifecycleState(lifecycleState);

  const handleActivateLicenseKey = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLicenseActionMsg(null);
    setLicenseActionError(null);
    const trimmed = licenseKeyInput.trim();
    if (!trimmed) {
      setLicenseActionError('Please enter the license activation key generated on the ZenterPrime website.');
      return;
    }
    setActivatingLicense(true);
    try {
      const res = await activateLicense(trimmed);
      if (res.success) {
        setLicenseKeyInput('');
        setLicenseActionMsg('License verified and linked to your ZenterPrime account.');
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
        setLicenseActionMsg('License Beacon seat transferred to this PC.');
      } else {
        setLicenseActionError(res.error || 'Failed to transfer License Beacon seat.');
      }
    } catch (err: any) {
      setLicenseActionError(err?.message || 'License Beacon transfer failed.');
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
      setLicenseActionMsg('License status synchronized with ZenterPrime backend.');
    } catch (err: any) {
      setLicenseActionError(err?.message || 'Could not refresh license status.');
    } finally {
      setRefreshingLicense(false);
    }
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
      heading: 'Security & Billing',
      items: [
        { id: 'devices', label: 'Registered Devices', icon: Shield },
        { id: 'license', label: 'License & Plan', icon: ShieldCheck },
      ],
    },
    {
      heading: 'System & Data',
      items: [
        { id: 'updates', label: 'Updates & Version', icon: Cpu },
        { id: 'backup', label: 'Auto-Backup & Data', icon: HardDrive },
        { id: 'recycle', label: 'Recycle Bin', icon: Trash2 },
        { id: 'danger', label: 'Danger Zone', icon: AlertTriangle, danger: true },
      ],
    },
  ];

  if (loading) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-white dark:bg-slate-900">
        <Loader2 className="w-7 h-7 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-white dark:bg-slate-900 flex flex-col font-sans overflow-hidden">
      {/* Top Modal Header */}
      <div className="flex items-center justify-between gap-4 px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate font-medium text-slate-700 dark:text-slate-300">
              {workspaceInfo.name || activeCompany?.name || 'Workspace'}
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Settings</span>
          </div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Workspace & System Settings
          </h2>
        </div>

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

      {/* Main Split Shell: Scroll-Isolated Sidebar + Content Viewport */}
      <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
        {/* Left Navigation Rail */}
        <aside className="w-full md:w-64 bg-slate-50/80 dark:bg-slate-950/60 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 shrink-0 overflow-x-auto md:overflow-y-auto custom-scrollbar">
          <div className="p-2.5 md:p-4 flex flex-row md:flex-col gap-2 md:gap-5">
            {navGroups.map((group) => (
              <div key={group.heading} className="flex flex-row md:flex-col gap-1 shrink-0">
                <div className="hidden md:block px-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500 tracking-wide">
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
                      className={`flex items-center gap-2.5 whitespace-nowrap shrink-0 md:w-full px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        item.danger
                          ? isActive
                            ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                            : 'text-red-600 dark:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-950/30 border border-transparent'
                          : isActive
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200/90 dark:border-slate-700 shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 border border-transparent'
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
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6 md:px-8 md:py-7 bg-white dark:bg-slate-900 custom-scrollbar">
          {/* TAB 1: Business Profile */}
          {activeTab === 'business' && (
            <form onSubmit={handleUpdateBusiness} className="max-w-2xl space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Business Information</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Details printed on sales invoices, bills, and tax summaries.
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-dark text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>Save Details</span>
                </button>
              </div>

              {businessNotice && (
                <div
                  className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    businessNotice.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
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

              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Legal Business Name
                    </label>
                    <input
                      type="text"
                      required
                      value={workspaceInfo.name}
                      onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, name: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm font-medium outline-none focus:border-primary"
                      placeholder="Business Name"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      GSTIN Number
                    </label>
                    <input
                      type="text"
                      value={workspaceInfo.gstin}
                      onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, gstin: e.target.value.toUpperCase() })}
                      className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm font-mono uppercase outline-none focus:border-primary"
                      placeholder="27AAAAA0000A1Z5 (Optional)"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    Registered Office Address
                  </label>
                  <textarea
                    rows={3}
                    value={workspaceInfo.address}
                    onChange={(e) => setWorkspaceInfo({ ...workspaceInfo, address: e.target.value })}
                    className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm outline-none focus:border-primary resize-none"
                    placeholder="Complete office or shop address..."
                  />
                </div>

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Invoice Number Prefix
                    </label>
                    <input
                      type="text"
                      value={invoicePrefix}
                      onChange={(e) => setInvoicePrefix(e.target.value)}
                      className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm font-mono tabular-nums font-semibold uppercase outline-none focus:border-primary"
                      placeholder="2026-27-000"
                    />
                    <p className="text-[11px] text-slate-400">Prefix format used for generated invoices.</p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Next Computed Invoice
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={loadingNextNo ? 'Calculating...' : nextInvoiceNo}
                      className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-emerald-600 dark:text-emerald-400 rounded-lg text-sm font-mono tabular-nums font-semibold uppercase outline-none cursor-not-allowed"
                    />
                    <p className="text-[11px] text-slate-400">Auto-incremented from your latest invoice.</p>
                  </div>
                </div>
              </div>
            </form>
          )}

          {/* TAB 2: GST & Taxes */}
          {activeTab === 'gst' && (
            <div className="max-w-2xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">GST Configuration</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure automated GST calculation and tax ledger allocation.
                </p>
              </div>

              {gstNotice && (
                <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-lg text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{gstNotice.text}</span>
                </div>
              )}

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                <div className="flex items-center justify-between gap-4 p-4">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>Enable Goods & Services Tax (GST)</span>
                      {!canEnableGst && <Lock className="w-3.5 h-3.5 text-amber-600" />}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Calculates SGST, CGST, or IGST automatically on line items and invoices.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={toggleGST}
                    disabled={!canEnableGst}
                    aria-label="Toggle GST calculation"
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none items-center ${
                      !canEnableGst
                        ? 'opacity-50 cursor-not-allowed bg-slate-200 dark:bg-slate-700'
                        : gstConfig.enabled
                        ? 'bg-primary cursor-pointer'
                        : 'bg-slate-200 dark:bg-slate-700 cursor-pointer'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                        gstConfig.enabled && canEnableGst ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {gstConfig.enabled && canEnableGst && (
                  <div className="p-4 space-y-2">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Default GST Taxation Type
                    </label>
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
                      className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm font-medium outline-none cursor-pointer"
                    >
                      <option value="CGST - SGST">CGST - SGST (Intra-State / Same State Transactions)</option>
                      <option value="IGST">IGST (Inter-State Transactions)</option>
                    </select>
                    <p className="text-[11px] text-slate-400">
                      Matching tax ledgers are provisioned automatically under Additional Charges.
                    </p>
                  </div>
                )}
              </div>

              {!canEnableGst && (
                <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Unregistered Firm (URD) Mode</p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                      No GSTIN is configured for this workspace. Enter a valid 15-digit GSTIN in Business Profile to enable GST invoicing.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Appearance */}
          {activeTab === 'appearance' && (
            <div className="max-w-2xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Theme & Display Mode</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choose the interface brightness theme across ZenterPrime.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setDarkMode(false)}
                  className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                    !isDarkMode
                      ? 'border-primary bg-primary/5 dark:bg-primary/10'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="p-2 rounded-lg bg-amber-50 dark:bg-slate-800 text-amber-500">
                      <Sun className="w-4 h-4" />
                    </div>
                    {!isDarkMode && <CheckCircle2 className="w-4 h-4 text-primary" />}
                  </div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Light Theme</h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    High-clarity daylight palette for daytime ledger entry.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDarkMode(true)}
                  className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                    isDarkMode
                      ? 'border-primary bg-primary/5 dark:bg-primary/10'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-amber-400">
                      <Moon className="w-4 h-4" />
                    </div>
                    {isDarkMode && <CheckCircle2 className="w-4 h-4 text-primary" />}
                  </div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Dark Theme</h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Low-glare slate surface optimized for extended evening work.
                  </p>
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: Registered Devices */}
          {activeTab === 'devices' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Registered Devices & Z-PIN Security</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Authorized sessions for <strong className="text-slate-700 dark:text-slate-300">{userEmail || 'Active Account'}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadDevices}
                  disabled={devicesLoading}
                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-dark text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {devicesLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>Refresh Devices</span>
                </button>
              </div>

              {deviceActionMsg && (
                <div className="p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 text-blue-700 dark:text-blue-300 text-xs rounded-xl flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
                  <span>{deviceActionMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] font-medium text-slate-400 block">Account Scope</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 mt-1 block truncate" title={userEmail || ''}>
                    {userEmail || 'Active User'}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] font-medium text-slate-400 block">PIN Protection</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 mt-1 block font-mono tabular-nums">
                    scrypt · 32-byte salt
                  </span>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] font-medium text-slate-400 block">Credential Storage</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 mt-1 block">
                    SHA-256 Device Key
                  </span>
                </div>
              </div>

              <div className="space-y-3">
                <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Authorized Devices ({devices.length})
                </h4>

                {devicesLoading ? (
                  <div className="p-8 text-center border border-slate-200 dark:border-slate-800 rounded-xl">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-primary mb-2" />
                    <p className="text-xs text-slate-500">Loading registered devices...</p>
                  </div>
                ) : devices.length === 0 ? (
                  <div className="p-8 text-center border border-slate-200 dark:border-slate-800 rounded-xl">
                    <Laptop className="w-7 h-7 mx-auto text-slate-400 mb-2" />
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">No Registered Devices</p>
                    <p className="text-[11px] text-slate-400 mt-1">This device enrolls automatically upon Z-PIN verification.</p>
                  </div>
                ) : (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                    {devices.map((device) => (
                      <div
                        key={device.id}
                        className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          device.isRevoked
                            ? 'bg-rose-50/30 dark:bg-rose-950/10 opacity-75'
                            : device.isCurrentDevice
                            ? 'bg-blue-50/30 dark:bg-blue-950/15'
                            : 'bg-white dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                              device.isRevoked
                                ? 'bg-rose-100 text-rose-600 dark:bg-rose-900/40 dark:text-rose-400'
                                : device.isCurrentDevice
                                ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            <Laptop className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <h5 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {device.deviceName || 'Registered Device'}
                              </h5>
                              <span className="text-xs text-slate-400">·</span>
                              {device.isCurrentDevice && (
                                <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
                                  This Device
                                </span>
                              )}
                              {device.isCurrentDevice && <span className="text-xs text-slate-400">·</span>}
                              <span
                                className={`text-xs font-medium ${
                                  device.isRevoked
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                              >
                                {device.isRevoked ? 'Revoked' : 'Active & Verified'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                              Enrolled {new Date(device.createdAt).toLocaleString()} · Last verified{' '}
                              {new Date(device.lastVerifiedAt).toLocaleString()}
                            </p>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {device.isRevoked ? (
                            <span className="text-xs text-rose-500 font-medium">Access Revoked</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeDevice({ isOpen: true, device })}
                              disabled={revokingDeviceId === device.id}
                              className="px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              {revokingDeviceId === device.id ? 'Revoking...' : 'Revoke Access'}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: License & Plan */}
          {activeTab === 'license' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Account License & Entitlements</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Bound to {accountEmail || userEmail || 'your account'} · {formatLifecycleStateLabel(lifecycleState)}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleRefreshLicenseState}
                    disabled={refreshingLicense || licenseLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingLicense || licenseLoading ? 'animate-spin' : ''}`} />
                    <span>Sync Status</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/companies')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Switch Workspace
                  </button>
                </div>
              </div>

              {offlineFallback && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <WifiOff className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Offline Grace Mode Active</p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                      Verified offline until {offlineValidation?.offlineGraceUntil ? formatDate(offlineValidation.offlineGraceUntil) : 'next check'}. Reconnect to sync license changes.
                    </p>
                  </div>
                </div>
              )}

              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] text-slate-400 block">Active Plan</span>
                  <span className="font-bold text-slate-900 dark:text-white mt-1 block capitalize">
                    {plan === 'none' ? 'No Plan' : plan}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] text-slate-400 block">Status</span>
                  <span
                    className={`font-bold mt-1 inline-flex items-center gap-1 ${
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
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] text-slate-400 block">Billing Cycle</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 mt-1 block capitalize">
                    {billingCycle || 'Evaluation'}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <span className="text-[11px] text-slate-400 block">Expiry / Key</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200 mt-1 block truncate">
                    {billingCycle === 'lifetime'
                      ? 'Lifetime'
                      : expiresAt
                      ? `${formatDate(expiresAt)}${typeof daysRemaining === 'number' ? ` (${daysRemaining}d)` : ''}`
                      : licenseKeyMasked || '—'}
                  </span>
                </div>
              </div>

              {/* Activate License Form */}
              <form
                onSubmit={handleActivateLicenseKey}
                className="p-4 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3 bg-white dark:bg-slate-900"
              >
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={licenseKeyInput}
                    onChange={(e) => setLicenseKeyInput(e.target.value.toUpperCase())}
                    placeholder="Enter License Key (e.g. ZP-PRO-XXXX-XXXX)"
                    className="flex-1 px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-xs font-mono uppercase outline-none focus:border-primary"
                  />
                  <button
                    type="submit"
                    disabled={activatingLicense || !licenseKeyInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-primary hover:bg-primary-dark text-white text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {activatingLicense ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    <span>{activatingLicense ? 'Verifying...' : 'Activate Key'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Keys are validated centrally and permanently tied to your ZenterPrime account email.
                </p>

                {licenseActionMsg && (
                  <div className="p-2.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{licenseActionMsg}</span>
                  </div>
                )}
                {licenseActionError && (
                  <div className="p-2.5 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-lg text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{licenseActionError}</span>
                  </div>
                )}
              </form>

              {/* License Beacon Seat Management */}
              {(isPaidActive || beacon.activeDevices.length > 0) && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 bg-white dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <div>
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                          License Beacon · {beacon.activeDevices.length} / {beacon.maxDevices} Active PCs
                        </h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {plan === 'professional'
                            ? 'Professional plan supports up to 5 active Windows PCs.'
                            : 'Standard plan supports 1 active Windows PC at a time.'}
                        </p>
                      </div>
                    </div>
                    {(beacon.status === 'transfer_required' || beacon.status === 'revoked') && (
                      <button
                        type="button"
                        onClick={() => handleTransferBeaconSeat()}
                        disabled={transferringBeacon}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {transferringBeacon ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
                        <span>Transfer License to This PC</span>
                      </button>
                    )}
                  </div>

                  {beacon.activeDevices.length > 0 && (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800 pt-2">
                      {beacon.activeDevices.map((dev) => (
                        <div key={dev.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                {dev.deviceName}
                              </span>
                              {dev.isCurrentDevice && (
                                <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                  · This PC
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              Last beacon: {dev.lastBeaconAt ? formatDate(dev.lastBeaconAt) : 'Active'}
                            </span>
                          </div>
                          {!dev.isCurrentDevice && (
                            <button
                              type="button"
                              onClick={() => handleTransferBeaconSeat(dev.id)}
                              disabled={transferringBeacon}
                              className="text-xs font-semibold text-primary hover:underline shrink-0 disabled:opacity-50 cursor-pointer"
                            >
                              Replace with This PC
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Plan Comparison */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">{PLAN_CATALOG.standard.name}</h4>
                    <span className="text-[11px] text-slate-500">1 Windows PC</span>
                  </div>
                  <p className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    ₹{PLAN_CATALOG.standard.pricing.monthly.toLocaleString('en-IN')}/mo · ₹
                    {PLAN_CATALOG.standard.pricing.yearly.toLocaleString('en-IN')}/yr · ₹
                    {PLAN_CATALOG.standard.pricing.lifetime.toLocaleString('en-IN')} lifetime
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{PLAN_CATALOG.standard.tagline}</p>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">{PLAN_CATALOG.professional.name}</h4>
                    <span className="text-[11px] font-semibold text-primary">Up to 5 PCs</span>
                  </div>
                  <p className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    ₹{PLAN_CATALOG.professional.pricing.monthly.toLocaleString('en-IN')}/mo · ₹
                    {PLAN_CATALOG.professional.pricing.yearly.toLocaleString('en-IN')}/yr · ₹
                    {PLAN_CATALOG.professional.pricing.lifetime.toLocaleString('en-IN')} lifetime
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{PLAN_CATALOG.professional.tagline}</p>
                </div>
              </div>

              {/* Entitlements Matrix */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900">
                <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">Account Feature Entitlements</h4>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:gap-px bg-slate-100 dark:bg-slate-800">
                  {(Object.keys(ENTITLEMENT_LABELS) as EntitlementKey[]).map((key) => {
                    const allowed = hasEntitlement(key);
                    return (
                      <div
                        key={key}
                        className="flex items-center justify-between gap-2 px-4 py-2.5 bg-white dark:bg-slate-900 text-xs"
                      >
                        <span className="text-slate-700 dark:text-slate-200 font-medium truncate">
                          {ENTITLEMENT_LABELS[key].title}
                        </span>
                        {allowed ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Enabled
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 shrink-0">
                            <Lock className="w-3 h-3" />
                            Pro
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: Updates & Version */}
          {activeTab === 'updates' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Software Updates & Build Version</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Checks your installed version against Supabase and installs verified GitHub Releases.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCheckForUpdates(true)}
                  disabled={checkingUpdate}
                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-dark text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {checkingUpdate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>{checkingUpdate ? 'Checking...' : 'Check for Updates'}</span>
                </button>
              </div>

              {/* Version Overview */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                      <Cpu className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white font-mono tabular-nums">
                          ZenterPrime v{installedVersion}
                        </h4>
                        <span
                          className={`text-xs font-semibold ${
                            updateResult?.status === 'update_available'
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          ·{' '}
                          {updateResult?.status === 'update_available' && updateResult.latestRelease
                            ? `v${normalizeVersion(updateResult.latestRelease.version)} Available`
                            : 'Current Build'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {updateMsg}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      updateResult?.status === 'offline' || updateResult?.status === 'no_releases'
                        ? 'text-amber-600'
                        : updateResult?.status === 'error' || updateResult?.status === 'schema_missing'
                        ? 'text-rose-600'
                        : 'text-emerald-600'
                    }`}
                  >
                    {updateResult?.status === 'offline'
                      ? 'Offline'
                      : updateResult?.status === 'no_releases'
                      ? 'No Active Releases'
                      : updateResult?.status === 'schema_missing'
                      ? 'Registry Setup Pending'
                      : updateResult?.status === 'error'
                      ? 'Connection Error'
                      : 'Release Server Connected'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
                  <div className="p-3.5">
                    <span className="text-[11px] text-slate-400 block">Installed Build</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-1 block">
                      v{installedVersion}
                    </span>
                  </div>
                  <div className="p-3.5">
                    <span className="text-[11px] text-slate-400 block">Latest Remote Version</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-1 block">
                      {updateResult?.latestRelease
                        ? `v${normalizeVersion(updateResult.latestRelease.version)}`
                        : updateResult?.status === 'no_releases'
                        ? 'No active release'
                        : 'Not checked'}
                    </span>
                  </div>
                  <div className="p-3.5">
                    <span className="text-[11px] text-slate-400 block">Target Runtime</span>
                    <span className="font-semibold text-slate-900 dark:text-white mt-1 block">
                      {desktopMode ? 'Windows Desktop (.exe)' : 'Web Client'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Actionable Update Card */}
              {updateResult?.status === 'update_available' && updateResult.latestRelease && (
                <div className="p-4 bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800 rounded-xl space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h4 className="text-xs font-bold text-indigo-950 dark:text-indigo-200">
                        {updateResult.latestRelease.release_name ||
                          `ZenterPrime v${normalizeVersion(updateResult.latestRelease.version)}`}{' '}
                        is ready
                      </h4>
                      <p className="text-[11px] text-indigo-700 dark:text-indigo-300 mt-0.5 tabular-nums">
                        Your IndexedDB and workspace data in ZenterPrime remain untouched during upgrade.
                        {updateResult.latestRelease.setup_size_bytes
                          ? ` Installer size: ${formatBytesCompact(updateResult.latestRelease.setup_size_bytes)}.`
                          : ''}
                      </p>
                    </div>
                    {updateDownloadState === 'ready' ? (
                      <button
                        type="button"
                        onClick={handleInstallAndRestartUpdate}
                        disabled={installingUpdate}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg transition-colors shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {installingUpdate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        <span>{installingUpdate ? 'Restarting...' : 'Install & Restart Now'}</span>
                      </button>
                    ) : updateDownloadState === 'downloading' ? (
                      <span className="text-xs font-mono tabular-nums font-bold text-indigo-700 dark:text-indigo-300 shrink-0">
                        Downloading {updateDownloadPct}%...
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleDownloadReleaseUpdate}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary hover:bg-primary-dark text-white text-xs font-semibold rounded-lg transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{desktopMode ? 'Download & Install Update' : 'Download Installer (.exe)'}</span>
                      </button>
                    )}
                  </div>

                  {updateDownloadState === 'downloading' && (
                    <div className="w-full h-2 bg-indigo-200 dark:bg-indigo-900 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 transition-all duration-200"
                        style={{ width: `${Math.max(4, updateDownloadPct)}%` }}
                      />
                    </div>
                  )}

                  {updateDownloadErr && (
                    <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">{updateDownloadErr}</p>
                  )}

                  {updateResult.latestRelease.release_notes && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 p-3 rounded-lg border border-indigo-100 dark:border-slate-800 whitespace-pre-line">
                      {updateResult.latestRelease.release_notes}
                    </div>
                  )}

                  {sanitizeExternalReleaseUrl(updateResult.latestRelease.release_page_url) && (
                    <div className="flex justify-end">
                      <a
                        href={sanitizeExternalReleaseUrl(updateResult.latestRelease.release_page_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:underline"
                      >
                        <span>View GitHub Release</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                </div>
              )}

              {/* Release Highlights */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h5 className="text-xs font-bold text-slate-900 dark:text-white">
                    Highlights in {APP_VERSION_LABEL}
                  </h5>
                  <span className="text-[11px] text-slate-400">Release Notes</span>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  <div className="p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                      <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                      <span>01. Redesigned Workspace Settings Console</span>
                    </div>
                    <p className="pl-6 text-[11.5px] text-slate-600 dark:text-slate-400">
                      Grouped sidebar navigation, scroll-isolated views, inline status feedback, and unified Light/Dark theme selection.
                    </p>
                  </div>

                  <div className="p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                      <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                      <span>02. Automated Supabase + GitHub Releases Updater</span>
                    </div>
                    <p className="pl-6 text-[11.5px] text-slate-600 dark:text-slate-400">
                      Detects newer versions from Supabase and downloads verified Windows `.exe` installers directly from GitHub Releases.
                    </p>
                  </div>

                  <div className="p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                      <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                      <span>03. Name-Bound Offline IndexedDB Persistence</span>
                    </div>
                    <p className="pl-6 text-[11.5px] text-slate-600 dark:text-slate-400">
                      Desktop userData and IndexedDB (`ZenterPrimeIDB`) are permanently tied to the app name so offline data stays intact across updates.
                    </p>
                  </div>

                  <div className="p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                      <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                      <span>04. Unified Dark Mode Across Login & Workspaces</span>
                    </div>
                    <p className="pl-6 text-[11.5px] text-slate-600 dark:text-slate-400">
                      Consistent dark theme synchronization across authentication inputs, workspace switcher cards, and desktop dialogs.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-800">
                <div>
                  <h5 className="text-xs font-bold text-slate-900 dark:text-white">Automatic Update Notifications</h5>
                  <p className="text-[11px] text-slate-500">Check for new feature and security releases on startup.</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoUpdateNotifs;
                    setAutoUpdateNotifs(next);
                    setAutoUpdateEnabled(next);
                  }}
                  aria-label="Toggle automatic update notifications"
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none items-center ${
                    autoUpdateNotifs ? 'bg-primary cursor-pointer' : 'bg-slate-200 dark:bg-slate-700 cursor-pointer'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      autoUpdateNotifs ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}

          {/* TAB 7: Auto-Backup & Data */}
          {activeTab === 'backup' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Auto-Backup & Data Redundancy</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Create full JSON workspace snapshots and restore records anytime.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoBackupEnabled(!autoBackupEnabled)}
                  aria-label="Toggle auto backup"
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none items-center ${
                    autoBackupEnabled ? 'bg-primary cursor-pointer' : 'bg-slate-200 dark:bg-slate-700 cursor-pointer'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      autoBackupEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {backupStatusText && (
                <div
                  className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 ${
                    backupStatusText.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    Backup Schedule
                  </label>
                  <select
                    value={backupSchedule}
                    onChange={(e) => setBackupSchedule(e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-xs font-medium outline-none cursor-pointer"
                  >
                    <option value="Every 1 Hour (Default)">Every 1 Hour (Default)</option>
                    <option value="Daily on App Startup">Daily on App Startup</option>
                    <option value="Weekly Snapshot">Weekly Snapshot</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    Export Folder Target
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      readOnly
                      value={backupFolder}
                      className="flex-1 px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 rounded-lg text-xs font-mono outline-none truncate"
                    />
                    <button
                      type="button"
                      onClick={handleExportDiskFolder}
                      className="px-3.5 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Export Folder
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      setBackupStatusText({ type: 'success', text: 'Generating verified backup package...' });
                      const backup = await createFullWorkspaceBackup(cid);
                      const filename = downloadBackupPackage(backup);
                      setBackupStatusText({
                        type: 'success',
                        text: `Backup (${filename}) downloaded successfully.`,
                      });
                      await loadBackups();
                    } catch (err: any) {
                      setBackupStatusText({ type: 'error', text: err.message || 'Backup failed.' });
                    }
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>Download Backup Package</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsRestoreModalOpen(true)}
                  className="px-4 py-2 bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Restore from Backup</span>
                </button>

                <button
                  type="button"
                  onClick={() => loadBackups()}
                  className="px-3.5 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 sm:ml-auto whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                  Backup Snapshots ({backupSnapshots.length})
                </h4>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 font-semibold text-[11px]">
                      <tr>
                        <th className="py-2.5 px-3.5">Snapshot</th>
                        <th className="py-2.5 px-3.5">Scope</th>
                        <th className="py-2.5 px-3.5">Format</th>
                        <th className="py-2.5 px-3.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                      {backupSnapshots.map((snap, idx) => (
                        <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3.5 font-mono text-[11px]">{snap.name}</td>
                          <td className="py-2.5 px-3.5">{snap.records}</td>
                          <td className="py-2.5 px-3.5 font-mono">{snap.size}</td>
                          <td className="py-2.5 px-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => setIsRestoreModalOpen(true)}
                              className="px-2.5 py-1 text-primary hover:underline text-xs font-semibold cursor-pointer"
                            >
                              Restore
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 8: Recycle Bin */}
          {activeTab === 'recycle' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Recycle Bin</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Restore archived invoices, bills, parties, or stock masters.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={fetchRecycleData}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Refresh</span>
                </button>
              </div>

              {recycleNotice && (
                <div
                  className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    recycleNotice.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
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

              <div className="flex flex-wrap gap-1 bg-slate-100 dark:bg-slate-800/60 p-1 rounded-lg">
                {[
                  'All',
                  'Workspace',
                  'Sales Invoices',
                  'Purchase Bills',
                  'Purchase Orders',
                  'Delivery Challans',
                  'Customers',
                  'Vendors',
                  'Stock Master',
                  'Stock Groups',
                  'Cashbook',
                ].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setRecycleTab(tab)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      recycleTab === tab
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {recycleLoading ? (
                <div className="py-16 text-center">
                  <Loader2 className="w-6 h-6 animate-spin inline text-primary" />
                </div>
              ) : filteredDeleted.length === 0 ? (
                <div className="py-14 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
                  <Trash className="w-7 h-7 mx-auto text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-medium text-slate-500">Recycle bin is empty for this category.</p>
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 font-semibold text-[11px]">
                      <tr>
                        <th className="py-2.5 px-3.5">Record</th>
                        <th className="py-2.5 px-3.5">Category</th>
                        <th className="py-2.5 px-3.5 text-right">Action</th>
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
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-[11px] font-semibold transition-colors cursor-pointer"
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
            <div className="max-w-2xl space-y-6">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-red-600 dark:text-red-400">Danger Zone</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Irreversible workspace actions. Proceed with care.
                </p>
              </div>

              {dangerError && (
                <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-lg text-xs text-rose-700 dark:text-rose-300">
                  {dangerError}
                </div>
              )}

              <div className="p-5 border border-red-200 dark:border-red-900/50 bg-red-50/40 dark:bg-red-950/20 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">Archive This Workspace</h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Moves &ldquo;{workspaceInfo.name || activeCompany?.name || 'this workspace'}&rdquo; and its transactions to the Recycle Bin.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteWorkspace(true)}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Delete Workspace
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal Footer */}
      <div className="flex items-center justify-between gap-4 px-6 py-3 bg-slate-50/80 dark:bg-slate-950/60 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 shrink-0">
        <div className="flex items-center gap-2 truncate">
          <span className="font-semibold text-slate-700 dark:text-slate-300">ZenterPrime</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">v{installedVersion}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{workspaceInfo.name || activeCompany?.name || 'Workspace'}</span>
        </div>
        <button
          type="button"
          onClick={handleClose}
          className="px-4 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-semibold rounded-lg transition-colors cursor-pointer shrink-0"
        >
          Done
        </button>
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
        message={`Revoke "${confirmRevokeDevice.device?.deviceName || 'this device'}"? That device will be required to verify your 4-digit Z-PIN again before opening ZenterPrime.`}
        confirmLabel="Revoke Access"
        variant="danger"
      />

      {/* Confirm Delete Workspace */}
      <ConfirmDialog
        isOpen={confirmDeleteWorkspace}
        onClose={() => setConfirmDeleteWorkspace(false)}
        onConfirm={handleDeleteWorkspace}
        title="Delete Workspace"
        message={`Move "${workspaceInfo.name || activeCompany?.name || 'this workspace'}" and all associated records to the Recycle Bin?`}
        confirmLabel="Delete Workspace"
        variant="danger"
      />

      <BackupRestoreModal
        isOpen={isRestoreModalOpen}
        onClose={() => setIsRestoreModalOpen(false)}
        onSuccess={() => {
          setIsRestoreModalOpen(false);
          setBackupStatusText({ type: 'success', text: 'Workspace restore completed successfully.' });
          loadProfile();
        }}
      />
    </div>
  );
};

export default Settings;
