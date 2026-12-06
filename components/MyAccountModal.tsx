import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  User,
  KeyRound,
  Building2,
  Shield,
  Copy,
  Check,
  RefreshCw,
  Loader2,
  Laptop,
  Trash2,
  ArrowRightLeft,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';
import { supabase, getAuthUser } from '../lib/supabase';
import { useLicense } from '../context/LicenseContext';
import { useDeviceVerification } from '../context/DeviceVerificationContext';
import {
  listUserDevices,
  revokeUserDevice,
  type RegisteredDeviceItem,
} from '../lib/deviceAuth';
import { PLAN_CATALOG, type PaidPlanId } from '../lib/licensing';
import { SwitchTrialPlanModal } from './SwitchTrialPlanModal';
import ConfirmDialog from './ConfirmDialog';

type AccountTab = 'profile' | 'licenses' | 'workspaces' | 'security';

interface AccountWorkspace {
  id: string;
  name: string;
  gstin?: string | null;
  address?: string | null;
  created_at?: string | null;
}

interface AccountLicenseRecord {
  id: string;
  plan?: string | null;
  plan_type?: string | null;
  status?: string | null;
  billing_cycle?: string | null;
  license_key_masked?: string | null;
  key_prefix?: string | null;
  starts_at?: string | null;
  activated_at?: string | null;
  expires_at?: string | null;
  created_at?: string | null;
}

interface AccountProfileInfo {
  id: string;
  email: string;
  fullName: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  emailConfirmedAt: string | null;
  isDeveloper: boolean;
  trialStart: string | null;
  trialEnd: string | null;
  profileLicenseType: string | null;
  profileLicenseStatus: string | null;
  authProvider: string | null;
}

interface MyAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountEmail: string;
  workspaces: AccountWorkspace[];
  onSelectWorkspace?: (workspace: AccountWorkspace) => void;
}

const formatDateTime = (iso?: string | number | null): string => {
  if (!iso) return '—';
  const date = typeof iso === 'number' ? new Date(iso) : new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatDateOnly = (iso?: string | null): string => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatLifecycleLabel = (state: string, devMode: boolean): string => {
  if (devMode) return 'Developer Access';
  switch (state) {
    case 'active_monthly':
      return 'Active · Monthly';
    case 'active_yearly':
      return 'Active · Yearly';
    case 'active_lifetime':
      return 'Active · Lifetime';
    case 'trial':
      return 'Trial Active';
    case 'pending_activation':
      return 'Pending Activation';
    case 'expired':
      return 'Expired';
    case 'cancelled':
      return 'Cancelled';
    case 'revoked':
      return 'Revoked';
    default:
      return 'No Paid License';
  }
};

const formatPlanLabel = (plan: string, devMode: boolean): string => {
  if (devMode) return 'Professional (Developer)';
  if (plan === 'professional') return 'Professional';
  if (plan === 'standard') return 'Standard';
  if (plan === 'trial') return '14-Day Trial';
  return 'Unlicensed';
};

export const MyAccountModal: React.FC<MyAccountModalProps> = ({
  isOpen,
  onClose,
  accountEmail,
  workspaces,
  onSelectWorkspace,
}) => {
  const license = useLicense();
  const deviceVerification = useDeviceVerification();

  const [activeTab, setActiveTab] = useState<AccountTab>('profile');
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profileInfo, setProfileInfo] = useState<AccountProfileInfo | null>(null);
  const [licenseRecords, setLicenseRecords] = useState<AccountLicenseRecord[]>([]);
  const [copiedId, setCopiedId] = useState(false);

  // License activation & sync state
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [activatingKey, setActivatingKey] = useState(false);
  const [syncingLicense, setSyncingLicense] = useState(false);
  const [transferringSeat, setTransferringSeat] = useState(false);
  const [licenseFeedback, setLicenseFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [isSwitchTrialOpen, setIsSwitchTrialOpen] = useState(false);

  // Registered devices state
  const [devices, setDevices] = useState<RegisteredDeviceItem[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [deviceToRevoke, setDeviceToRevoke] = useState<RegisteredDeviceItem | null>(null);

  const loadAccountDetails = useCallback(async () => {
    setLoadingProfile(true);
    try {
      const user = await getAuthUser();
      const { data: authData } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      const resolvedUser = authData?.user || user;

      if (!resolvedUser) {
        setProfileInfo(null);
        setLicenseRecords([]);
        return;
      }

      const [profileRes, licensesRes] = await Promise.all([
        (async () => {
          try {
            return await supabase
              .from('profiles')
              .select('*')
              .eq('id', resolvedUser.id)
              .maybeSingle();
          } catch {
            return { data: null, error: null };
          }
        })(),
        (async () => {
          try {
            return await supabase
              .from('licenses')
              .select('*')
              .eq('user_id', resolvedUser.id)
              .order('created_at', { ascending: false });
          } catch {
            return { data: null, error: null };
          }
        })(),
      ]);

      const profileRow: any = profileRes?.data || null;
      const meta: any = (resolvedUser as any).user_metadata || {};
      const appMeta: any = (resolvedUser as any).app_metadata || {};

      setProfileInfo({
        id: resolvedUser.id,
        email: resolvedUser.email || accountEmail || license.accountEmail || '',
        fullName:
          profileRow?.full_name ||
          meta?.full_name ||
          meta?.name ||
          null,
        createdAt:
          profileRow?.created_at ||
          (resolvedUser as any).created_at ||
          license.createdAt ||
          null,
        lastSignInAt: (resolvedUser as any).last_sign_in_at || null,
        emailConfirmedAt: (resolvedUser as any).email_confirmed_at || null,
        isDeveloper: Boolean(profileRow?.is_developer || license.devMode || license.snapshot?.isDeveloper),
        trialStart: profileRow?.trial_start || license.snapshot?.trialStart || null,
        trialEnd: profileRow?.trial_end || license.snapshot?.trialEnd || null,
        profileLicenseType: profileRow?.license_type || null,
        profileLicenseStatus: profileRow?.license_status || null,
        authProvider: appMeta?.provider || 'email',
      });

      if (Array.isArray(licensesRes?.data)) {
        setLicenseRecords(licensesRes.data as AccountLicenseRecord[]);
      } else {
        setLicenseRecords([]);
      }
    } finally {
      setLoadingProfile(false);
    }
  }, [accountEmail, license.accountEmail, license.createdAt, license.devMode, license.snapshot]);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    try {
      const list = await listUserDevices();
      setDevices(list);
    } catch {
      setDevices([]);
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setLicenseFeedback(null);
    void loadAccountDetails();
    void loadDevices();
  }, [isOpen, loadAccountDetails, loadDevices]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSwitchTrialOpen && !deviceToRevoke) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, isSwitchTrialOpen, deviceToRevoke, onClose]);

  if (!isOpen) return null;

  const displayEmail =
    profileInfo?.email ||
    accountEmail ||
    license.accountEmail ||
    'Unknown account';

  const handleCopyUserId = async () => {
    if (!profileInfo?.id) return;
    try {
      await navigator.clipboard.writeText(profileInfo.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {}
  };

  const handleSyncLicense = async () => {
    setSyncingLicense(true);
    setLicenseFeedback(null);
    try {
      await license.refreshLicense();
      await loadAccountDetails();
      setLicenseFeedback({
        type: 'success',
        message: 'License status refreshed from account records.',
      });
    } catch (err: any) {
      setLicenseFeedback({
        type: 'error',
        message: err?.message || 'Unable to refresh license right now.',
      });
    } finally {
      setSyncingLicense(false);
    }
  };

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = licenseKeyInput.trim();
    if (!cleaned) return;
    setActivatingKey(true);
    setLicenseFeedback(null);
    try {
      const result = await license.activateLicense(cleaned);
      if (result.success) {
        setLicenseKeyInput('');
        await loadAccountDetails();
        setLicenseFeedback({
          type: 'success',
          message: 'License key activated for this account.',
        });
      } else {
        setLicenseFeedback({
          type: 'error',
          message: result.error || 'Could not activate this license key.',
        });
      }
    } catch (err: any) {
      setLicenseFeedback({
        type: 'error',
        message: err?.message || 'License activation failed.',
      });
    } finally {
      setActivatingKey(false);
    }
  };

  const handleTransferSeat = async (releaseDeviceId?: string) => {
    setTransferringSeat(true);
    setLicenseFeedback(null);
    try {
      const result = await license.transferLicenseToThisDevice(releaseDeviceId);
      if (result.success) {
        setLicenseFeedback({
          type: 'success',
          message: 'License seat transferred to this computer.',
        });
      } else {
        setLicenseFeedback({
          type: 'error',
          message: result.error || 'Seat transfer could not be completed.',
        });
      }
    } catch (err: any) {
      setLicenseFeedback({
        type: 'error',
        message: err?.message || 'Seat transfer failed.',
      });
    } finally {
      setTransferringSeat(false);
    }
  };

  const handleConfirmRevokeDevice = async () => {
    if (!deviceToRevoke) return;
    const target = deviceToRevoke;
    setDeviceToRevoke(null);
    setRevokingDeviceId(target.id);
    try {
      await revokeUserDevice(target.id);
      await loadDevices();
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const entitlementItems: Array<{ label: string; enabled: boolean }> = [
    { label: 'Workspace Data Export', enabled: license.entitlements.workspaceExport },
    { label: 'HSN-Wise Summary', enabled: license.entitlements.hsnSummary },
    { label: 'GSTR-1, 2B/2A & 3B Reports', enabled: license.entitlements.gstrReports },
    { label: 'Purchase Orders', enabled: license.entitlements.purchaseOrders },
    { label: 'Stock Groups', enabled: license.entitlements.stockGroups },
    { label: 'Godowns / Warehouses', enabled: license.entitlements.godowns },
    { label: 'GST Partner Workspace Link', enabled: license.entitlements.gstPartnerConnect },
    { label: 'Partner GST Invoicing', enabled: license.entitlements.gstPartnerInvoicing },
    { label: 'Dual Sync', enabled: license.entitlements.dualSync },
    { label: 'Multi-PC Access', enabled: license.entitlements.multiPcAccess },
  ];

  const isTrialState = !license.devMode && license.lifecycleState === 'trial';
  const currentTrialPaidPlan: PaidPlanId =
    license.trialPlan === 'professional' || license.plan === 'professional'
      ? 'professional'
      : 'standard';

  const navItems: Array<{ id: AccountTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'profile', label: 'Account', icon: User },
    { id: 'licenses', label: 'Licenses', icon: KeyRound },
    { id: 'workspaces', label: 'Workspaces', icon: Building2 },
    { id: 'security', label: 'Security & Devices', icon: Shield },
  ];

  const workspaceLimitText =
    license.entitlements.maxWorkspaces === null
      ? `${workspaces.length} active · Unlimited`
      : `${workspaces.length} of ${license.entitlements.maxWorkspaces} allowed`;

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/45 dark:bg-black/70 backdrop-blur-[2px] p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="My Account"
          className="w-full max-w-4xl h-[min(82vh,640px)] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0 bg-white dark:bg-slate-900">
            <div className="min-w-0">
              <h2 className="text-[17px] font-normal text-slate-900 dark:text-slate-100 leading-tight">
                My Account
              </h2>
              <p className="text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {displayEmail}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer"
              aria-label="Close My Account"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body: Left Rail + Content Pane */}
          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
            {/* Left Navigation Tabs */}
            <aside className="w-full md:w-52 shrink-0 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 bg-[#F7F8FC] dark:bg-slate-950/60 p-2.5 overflow-x-auto md:overflow-y-auto">
              <nav className="flex md:flex-col gap-1" aria-label="Account sections">
                {navItems.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded text-left whitespace-nowrap transition-colors cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-medium border border-slate-200/80 dark:border-slate-700'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 border border-transparent font-normal'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>

            {/* Right Detail Panel */}
            <main className="flex-1 min-h-0 overflow-y-auto p-6 bg-white dark:bg-slate-900">
              {/* TAB 1: ACCOUNT PROFILE */}
              {activeTab === 'profile' && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
                    <div>
                      <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">
                        Account Information
                      </h3>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                        Identity, profile details, and account summary for this email.
                      </p>
                    </div>
                    {loadingProfile && (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400 shrink-0" />
                    )}
                  </div>

                  <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Email Address</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 font-medium break-all">
                        {displayEmail}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Account Holder</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {profileInfo?.fullName || 'Not specified'}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2 items-center">
                      <dt className="text-slate-500 dark:text-slate-400">Account ID</dt>
                      <dd className="sm:col-span-2 flex items-center gap-2 min-w-0">
                        <span className="font-mono text-slate-700 dark:text-slate-300 truncate">
                          {profileInfo?.id || '—'}
                        </span>
                        {profileInfo?.id && (
                          <button
                            type="button"
                            onClick={handleCopyUserId}
                            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer shrink-0"
                            title="Copy Account ID"
                            aria-label="Copy Account ID"
                          >
                            {copiedId ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Email Verification</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {profileInfo?.emailConfirmedAt
                          ? `Verified · ${formatDateOnly(profileInfo.emailConfirmedAt)}`
                          : 'Active session'}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Account Tier</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {formatPlanLabel(license.plan, license.devMode)} ·{' '}
                        <span className="text-slate-500 dark:text-slate-400">
                          {formatLifecycleLabel(license.lifecycleState, license.devMode)}
                        </span>
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Workspaces</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                        {workspaceLimitText}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Member Since</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatDateOnly(profileInfo?.createdAt)}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Last Sign-In</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatDateTime(profileInfo?.lastSignInAt)}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Sign-In Method</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 capitalize">
                        {profileInfo?.authProvider || 'Email'}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {/* TAB 2: LICENSES */}
              {activeTab === 'licenses' && (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                    <div>
                      <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">
                        License & Plan Details
                      </h3>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                        Subscription status, entitlements, and license keys bound to this account.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isTrialState && (
                        <button
                          type="button"
                          onClick={() => setIsSwitchTrialOpen(true)}
                          className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer flex items-center gap-1.5"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                          Switch Trial Plan
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleSyncLicense}
                        disabled={syncingLicense}
                        className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${syncingLicense ? 'animate-spin' : ''}`}
                        />
                        Refresh
                      </button>
                    </div>
                  </div>

                  {licenseFeedback && (
                    <div
                      className={`p-3 rounded border flex items-start gap-2 ${
                        licenseFeedback.type === 'success'
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                          : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {licenseFeedback.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span>{licenseFeedback.message}</span>
                    </div>
                  )}

                  {license.offlineFallback && (
                    <div className="p-3 rounded border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Offline license envelope active
                        {license.offlineValidation?.offlineGraceUntil
                          ? ` · Online verification required by ${formatDateTime(
                              license.offlineValidation.offlineGraceUntil
                            )}`
                          : ''}
                        .
                      </span>
                    </div>
                  )}

                  {/* Active License Summary */}
                  <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Active Plan</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 font-medium">
                        {formatPlanLabel(license.plan, license.devMode)}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Status</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {formatLifecycleLabel(license.lifecycleState, license.devMode)}
                        {license.isReadOnly ? ' · Read-only mode' : ''}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">License Key</dt>
                      <dd className="sm:col-span-2 font-mono text-slate-800 dark:text-slate-200">
                        {license.licenseKeyMasked || 'Not activated'}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Billing Cycle</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 capitalize">
                        {license.billingCycle || (isTrialState ? 'Trial' : '—')}
                        {license.priceInr
                          ? ` · ₹${license.priceInr.toLocaleString('en-IN')}`
                          : ''}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Validity Period</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                        {license.lifecycleState === 'active_lifetime' || license.devMode
                          ? 'Lifetime · No expiry'
                          : `${formatDateOnly(
                              license.snapshot?.startsAt ||
                                profileInfo?.trialStart ||
                                license.createdAt
                            )} → ${formatDateOnly(
                              license.expiresAt || profileInfo?.trialEnd
                            )}`}
                      </dd>
                    </div>

                    {license.lifecycleState !== 'active_lifetime' && !license.devMode && (
                      <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Time Remaining</dt>
                        <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                          {license.isExpired
                            ? 'Expired'
                            : `${license.daysRemaining}d ${license.hoursRemaining}h ${license.minutesRemaining}m`}
                        </dd>
                      </div>
                    )}

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Device Seats</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100 tabular-nums">
                        {license.entitlements.maxDevices === 1
                          ? '1 PC'
                          : `Up to ${license.entitlements.maxDevices} PCs`}
                        {license.beacon.activeDevices.length > 0
                          ? ` · ${license.beacon.activeDevices.length} active`
                          : ''}
                      </dd>
                    </div>
                  </dl>

                  {/* Activate License Key */}
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                    <h4 className="font-medium text-slate-900 dark:text-white">
                      Activate License Key
                    </h4>
                    <form
                      onSubmit={handleActivateLicense}
                      className="flex flex-col sm:flex-row gap-2"
                    >
                      <input
                        type="text"
                        value={licenseKeyInput}
                        onChange={(e) => setLicenseKeyInput(e.target.value.toUpperCase())}
                        placeholder="Enter license key (e.g. ZP-XXXX-XXXX-XXXX)"
                        className="flex-1 px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 font-mono uppercase outline-none focus:border-slate-400 dark:focus:border-slate-500"
                      />
                      <button
                        type="submit"
                        disabled={activatingKey || !licenseKeyInput.trim()}
                        className="px-4 py-2 bg-primary text-white hover:bg-primary-dark rounded font-medium disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5 shrink-0"
                      >
                        {activatingKey && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Activate
                      </button>
                    </form>
                  </div>

                  {/* License Beacon Active Seats */}
                  {license.beacon.activeDevices.length > 0 && (
                    <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="font-medium text-slate-900 dark:text-white">
                          Active License Computers
                        </h4>
                        {license.beacon.status === 'transfer_required' && (
                          <button
                            type="button"
                            onClick={() => handleTransferSeat()}
                            disabled={transferringSeat}
                            className="px-3 py-1.5 bg-primary text-white hover:bg-primary-dark rounded cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                          >
                            {transferringSeat && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            )}
                            Transfer Seat to This PC
                          </button>
                        )}
                      </div>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
                        {license.beacon.activeDevices.map((dev) => (
                          <div
                            key={dev.id}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-slate-900 dark:text-slate-100 truncate">
                                {dev.deviceName}
                                {dev.isCurrentDevice ? ' · This PC' : ''}
                              </div>
                              <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                                Last check-in: {formatDateTime(dev.lastBeaconAt)}
                              </div>
                            </div>
                            {!dev.isCurrentDevice && license.beacon.status === 'transfer_required' && (
                              <button
                                type="button"
                                onClick={() => handleTransferSeat(dev.id)}
                                disabled={transferringSeat}
                                className="text-slate-600 dark:text-slate-300 hover:text-primary cursor-pointer shrink-0"
                              >
                                Release Seat
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Additional License Records from Backend (if available) */}
                  {licenseRecords.length > 0 && (
                    <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                      <h4 className="font-medium text-slate-900 dark:text-white">
                        Issued Licenses ({licenseRecords.length})
                      </h4>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
                        {licenseRecords.map((rec) => {
                          const planTitle =
                            PLAN_CATALOG[(rec.plan || rec.plan_type) as PaidPlanId]?.name ||
                            rec.plan ||
                            rec.plan_type ||
                            'License';
                          return (
                            <div
                              key={rec.id}
                              className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-slate-900 dark:text-slate-100 capitalize">
                                  {planTitle}
                                  {rec.billing_cycle ? ` · ${rec.billing_cycle}` : ''}
                                </div>
                                <div className="text-slate-500 dark:text-slate-400 font-mono">
                                  {rec.license_key_masked || rec.key_prefix || rec.id.slice(0, 12)}
                                </div>
                              </div>
                              <div className="text-right text-slate-500 dark:text-slate-400 tabular-nums">
                                <div className="capitalize text-slate-700 dark:text-slate-300">
                                  {(rec.status || 'active').replace(/_/g, ' ')}
                                </div>
                                <div>
                                  {rec.expires_at
                                    ? `Expires ${formatDateOnly(rec.expires_at)}`
                                    : rec.activated_at
                                    ? `Activated ${formatDateOnly(rec.activated_at)}`
                                    : formatDateOnly(rec.created_at)}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Plan Entitlements */}
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <h4 className="font-medium text-slate-900 dark:text-white">
                      Included Features
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                      {entitlementItems.map((item) => (
                        <div
                          key={item.label}
                          className={`flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800/70 ${
                            item.enabled
                              ? 'text-slate-800 dark:text-slate-200'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          <span>{item.label}</span>
                          <span>{item.enabled ? 'Included' : 'Locked'}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: WORKSPACES */}
              {activeTab === 'workspaces' && (
                <div className="space-y-5">
                  <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
                    <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">
                      Workspaces ({workspaces.length})
                    </h3>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      Business entities registered under {displayEmail}.
                    </p>
                  </div>

                  {workspaces.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400 py-8">
                      No workspaces registered under this account yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
                      {workspaces.map((ws) => (
                        <div
                          key={ws.id}
                          className="px-4 py-3 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-900 dark:text-slate-100 font-medium truncate">
                              {ws.name}
                            </div>
                            <div className="text-slate-500 dark:text-slate-400 font-mono">
                              {ws.gstin || 'Unregistered'}
                              {ws.created_at
                                ? ` · Added ${formatDateOnly(ws.created_at)}`
                                : ''}
                            </div>
                            {ws.address && (
                              <div className="text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {ws.address}
                              </div>
                            )}
                          </div>
                          {onSelectWorkspace && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onSelectWorkspace(ws);
                              }}
                              className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded cursor-pointer flex items-center gap-1.5 shrink-0"
                            >
                              Open
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 4: SECURITY & DEVICES */}
              {activeTab === 'security' && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
                    <div>
                      <h3 className="text-[15px] font-medium text-slate-900 dark:text-white">
                        Security & Devices
                      </h3>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                        Z-PIN protection status and authorized devices for this account.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadDevices()}
                      disabled={loadingDevices}
                      className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingDevices ? 'animate-spin' : ''}`}
                      />
                      Refresh
                    </button>
                  </div>

                  <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Z-PIN Protection</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {deviceVerification.isPinEnrolled ? 'Enabled' : 'Not enrolled'}
                      </dd>
                    </div>

                    <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">This Session</dt>
                      <dd className="sm:col-span-2 text-slate-900 dark:text-slate-100">
                        {deviceVerification.isDeviceVerified
                          ? 'Verified'
                          : 'Pending verification'}
                        {deviceVerification.lastVerified
                          ? ` · ${formatDateTime(deviceVerification.lastVerified)}`
                          : ''}
                      </dd>
                    </div>
                  </dl>

                  <div className="pt-2 space-y-3">
                    <h4 className="font-medium text-slate-900 dark:text-white">
                      Authorized Devices ({devices.length})
                    </h4>

                    {loadingDevices ? (
                      <div className="py-8 flex items-center justify-center text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin" />
                      </div>
                    ) : devices.length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400 py-4">
                        No registered devices found for this account.
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
                        {devices.map((device) => (
                          <div
                            key={device.id}
                            className="px-4 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <Laptop className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <div className="text-slate-900 dark:text-slate-100 truncate">
                                  {device.deviceName}
                                  {device.isCurrentDevice ? ' · Current device' : ''}
                                </div>
                                <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                                  Last verified: {formatDateTime(device.lastVerifiedAt)}
                                  {device.isRevoked ? ' · Revoked' : ''}
                                </div>
                              </div>
                            </div>

                            {!device.isRevoked && !device.isCurrentDevice && (
                              <button
                                type="button"
                                onClick={() => setDeviceToRevoke(device)}
                                disabled={revokingDeviceId === device.id}
                                className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer shrink-0 disabled:opacity-50"
                                title="Revoke device"
                                aria-label={`Revoke ${device.deviceName}`}
                              >
                                {revokingDeviceId === device.id ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Trash2 className="w-4 h-4" />
                                )}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </main>
          </div>
        </div>
      </div>

      <SwitchTrialPlanModal
        isOpen={isSwitchTrialOpen}
        onClose={() => setIsSwitchTrialOpen(false)}
        currentPlan={currentTrialPaidPlan}
        accountEmail={displayEmail}
        userId={profileInfo?.id || deviceVerification.currentUserId}
        onConfirmSwitch={license.switchTrialPlan}
      />

      <ConfirmDialog
        isOpen={Boolean(deviceToRevoke)}
        onClose={() => setDeviceToRevoke(null)}
        onConfirm={handleConfirmRevokeDevice}
        title="Revoke Device"
        message={`Remove authorization for "${deviceToRevoke?.deviceName}"? That device will need Z-PIN verification on its next login.`}
      />
    </>,
    document.body
  );
};

export default MyAccountModal;
