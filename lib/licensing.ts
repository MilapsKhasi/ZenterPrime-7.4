import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY, isEffectivelyOffline } from './supabase';

/* ========================================================================== */
/* Authoritative Plan Catalog, Lifecycle States & Entitlement Definitions     */
/* ========================================================================== */

export type LicensePlanId = 'none' | 'trial' | 'standard' | 'professional';
export type PaidPlanId = 'standard' | 'professional';
export type BillingCycle = 'monthly' | 'yearly' | 'lifetime' | 'trial' | null;

export type LicenseLifecycleState =
  | 'no_paid_license'
  | 'pending_activation'
  | 'active_monthly'
  | 'active_yearly'
  | 'active_lifetime'
  | 'expired'
  | 'cancelled'
  | 'revoked'
  | 'trial';

export type EntitlementKey =
  | 'multiPcAccess'
  | 'dualSync'
  | 'hsnSummary'
  | 'gstrReports'
  | 'purchaseOrders'
  | 'stockGroups'
  | 'godowns'
  | 'workspaceExport'
  | 'gstPartnerConnect'
  | 'gstPartnerInvoicing';

export interface LicenseEntitlements {
  maxDevices: number;
  multiPcAccess: boolean;
  dualSync: boolean;
  hsnSummary: boolean;
  gstrReports: boolean;
  purchaseOrders: boolean;
  stockGroups: boolean;
  godowns: boolean;
  workspaceExport: boolean;
  gstPartnerConnect: boolean;
  gstPartnerInvoicing: boolean;
  canWrite: boolean;
  maxWorkspaces: number | null;
}

export interface BeaconDevice {
  id: string;
  deviceFingerprint: string;
  deviceName: string;
  platform?: string;
  status: 'active' | 'transferred' | 'revoked';
  lastBeaconAt: string;
  activatedAt: string;
  isCurrentDevice: boolean;
}

export type LicenseBeaconStatus = 'authorized' | 'transfer_required' | 'revoked' | 'not_applicable';

export interface LicenseBeaconState {
  status: LicenseBeaconStatus;
  maxDevices: number;
  activeDevices: BeaconDevice[];
}

export interface AccountLicenseSnapshot {
  serverTime: string;
  userId: string;
  email: string;
  licenseId: string | null;
  licenseKeyMasked: string | null;
  lifecycleState: LicenseLifecycleState;
  plan: LicensePlanId;
  billingCycle: BillingCycle;
  priceInr: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  trialStart: string | null;
  trialEnd: string | null;
  trialActive: boolean;
  isDeveloper: boolean;
  workspaceCount: number;
  entitlements: LicenseEntitlements;
  beacon: LicenseBeaconState;
  // Server-signed offline verification envelope
  signedAt?: string;
  offlineGraceUntil?: string | null;
  signature?: string;
}

export interface OfflineLicenseValidationResult {
  valid: boolean;
  reason?:
    | 'no_cache'
    | 'user_mismatch'
    | 'invalid_signature'
    | 'inactive_license'
    | 'license_expired'
    | 'offline_grace_expired';
  snapshot?: AccountLicenseSnapshot;
  offlineGraceUntil?: string | null;
}

export interface PlanPricingTier {
  id: PaidPlanId;
  name: string;
  tagline: string;
  maxDevices: number;
  deviceLabel: string;
  pricing: {
    monthly: number;
    yearly: number;
    lifetime: number;
  };
  features: string[];
}

export const OFFLINE_GRACE_WINDOW_DAYS = 7;
export const OFFLINE_GRACE_WINDOW_MS = OFFLINE_GRACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export const PLAN_CATALOG: Record<PaidPlanId, PlanPricingTier> = {
  standard: {
    id: 'standard',
    name: 'Standard',
    tagline: 'Core GST billing, ledgers, stock summary, charges & Excel import for 1 Windows PC',
    maxDevices: 1,
    deviceLabel: '1 windows PC access',
    pricing: {
      monthly: 499,
      yearly: 4999,
      lifetime: 24999
    },
    features: [
      '1 windows PC access',
      'GST Invoices',
      'Party-wise Ledger Reports',
      'Item-wise Stock Summary',
      'On-invoice Charges module',
      'Import from Excel ( BETA )',
      'Export workspace data'
    ]
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    tagline: 'Multi-PC access, dual sync, full GSTR/HSN compliance, inventory modules & GST workspace linking',
    maxDevices: 5,
    deviceLabel: 'Multiple windows PC access',
    pricing: {
      monthly: 999,
      yearly: 9999,
      lifetime: 49999
    },
    features: [
      'All included in Standard plan',
      'Multiple windows PC access',
      'Online and Offline dual sync',
      'HSN-wise Summary',
      'GSTR-1, 2B/2A, 3B reports',
      'Purchase Order, Stock groups, and Godown modules',
      'Connect one registered GST workspace to another unregistered GST workspace',
      'Generate GST Invoice in unregistered GST workspace connected with GST registered workspace'
    ]
  }
};

export const ENTITLEMENT_LABELS: Record<
  EntitlementKey,
  { title: string; description: string; requiredPlan: 'Standard' | 'Professional' }
> = {
  multiPcAccess: {
    title: 'Multiple Windows PC Access',
    description: 'Use ZenterPrime simultaneously across multiple Windows PCs under your account license.',
    requiredPlan: 'Professional'
  },
  dualSync: {
    title: 'Online & Offline Dual Sync',
    description: 'Automatically synchronize offline changes with the central cloud workspace when reconnecting.',
    requiredPlan: 'Professional'
  },
  hsnSummary: {
    title: 'HSN-wise Summary',
    description: 'Generate HSN-wise outward and inward tax summaries for GST filing.',
    requiredPlan: 'Professional'
  },
  gstrReports: {
    title: 'GSTR-1, 2B/2A & 3B Reports',
    description: 'Access full GSTR-1, GSTR-2B/2A, and GSTR-3B compliance reports and exports.',
    requiredPlan: 'Professional'
  },
  purchaseOrders: {
    title: 'Purchase Orders',
    description: 'Create, track, and convert Purchase Orders directly into Purchase Bills.',
    requiredPlan: 'Professional'
  },
  stockGroups: {
    title: 'Stock Groups',
    description: 'Organize inventory into structured Stock Groups for catalog and valuation control.',
    requiredPlan: 'Professional'
  },
  godowns: {
    title: 'Godown Management',
    description: 'Manage stock across multiple godowns and warehouse locations.',
    requiredPlan: 'Professional'
  },
  workspaceExport: {
    title: 'Workspace Data Export',
    description: 'Export complete workspace ledgers, invoices, bills, and inventory snapshots.',
    requiredPlan: 'Standard'
  },
  gstPartnerConnect: {
    title: 'GST Partner Workspace Connection',
    description: 'Link a registered GST workspace with an unregistered workspace for compliant billing.',
    requiredPlan: 'Professional'
  },
  gstPartnerInvoicing: {
    title: 'Partner GST Invoicing',
    description: 'Generate GST invoices inside an unregistered workspace connected with a registered GST workspace.',
    requiredPlan: 'Professional'
  }
};

export function isActivePaidLifecycleState(state: LicenseLifecycleState): boolean {
  return state === 'active_monthly' || state === 'active_yearly' || state === 'active_lifetime';
}

export const DEVELOPER_ACCOUNT_EMAILS = new Set<string>([
  'khasimilap@gmail.com',
  'jagrutikhasi@gmail.com'
]);

export function isBuiltinDeveloperEmail(email?: string | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return Boolean(clean && DEVELOPER_ACCOUNT_EMAILS.has(clean));
}

export function isDeveloperFlagEnabled(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'true' ||
      normalized === 'yes' ||
      normalized === 'y' ||
      normalized === 't' ||
      normalized === '1'
    );
  }
  return false;
}

export function normalizePlanId(rawPlan?: string | null): LicensePlanId {
  const val = String(rawPlan || '').trim().toLowerCase();
  if (val === 'professional' || val === 'advanced' || val === 'pro' || val === 'trial_professional') {
    return 'professional';
  }
  if (val === 'standard' || val === 'basic' || val === 'silver' || val === 'trial_standard') {
    return 'standard';
  }
  if (val === 'trial' || val === 'evaluation') return 'trial';
  return 'none';
}

export function parseTrialPlanFromProfile(rawLicenseType?: string | null): PaidPlanId | null {
  const val = String(rawLicenseType || '').trim().toLowerCase();
  if (val === 'trial_professional') return 'professional';
  if (val === 'trial_standard') return 'standard';
  return null;
}

const TRIAL_PLAN_STORAGE_PREFIX = 'zenter_trial_plan_';

export function getStoredTrialPlan(userId?: string | null): PaidPlanId | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const val = localStorage.getItem(`${TRIAL_PLAN_STORAGE_PREFIX}${userId}`);
    if (val === 'standard' || val === 'professional') return val;
  } catch {}
  return null;
}

export function saveStoredTrialPlan(userId: string, plan: PaidPlanId): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    localStorage.setItem(`${TRIAL_PLAN_STORAGE_PREFIX}${userId}`, plan);
  } catch {}
}

export async function fetchAccountTrialPlan(userId: string): Promise<PaidPlanId | null> {
  if (!userId) return null;
  const cached = getStoredTrialPlan(userId);
  if (isEffectivelyOffline()) {
    return cached;
  }
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('license_type')
      .eq('id', userId)
      .maybeSingle();

    if (!error && data) {
      const fromProfile = parseTrialPlanFromProfile(data.license_type);
      if (fromProfile) {
        saveStoredTrialPlan(userId, fromProfile);
        return fromProfile;
      }
      // Explicitly unselected ('evaluation' / empty) on server overrides stale local cache
      const rawType = String(data.license_type || '').trim().toLowerCase();
      if (!rawType || rawType === 'evaluation' || rawType === 'trial') {
        return cached;
      }
    }
  } catch {}
  return cached;
}

export async function persistAccountTrialPlan(
  userId: string,
  plan: PaidPlanId
): Promise<{ success: boolean; error?: string }> {
  if (!userId) {
    return { success: false, error: 'Account session not found.' };
  }
  const dbValue = plan === 'professional' ? 'trial_professional' : 'trial_standard';
  saveStoredTrialPlan(userId, plan);

  if (!isEffectivelyOffline()) {
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ license_type: dbValue })
        .eq('id', userId);
      if (error) {
        console.warn('[Licensing] Could not persist trial plan to profiles.license_type:', error.message);
      }
    } catch (err: any) {
      console.warn('[Licensing] Error persisting trial plan to profile:', err?.message || err);
    }
  }

  return { success: true };
}

export function computeEntitlements(
  lifecycleState: LicenseLifecycleState,
  plan: LicensePlanId
): LicenseEntitlements {
  const isPaidActive = isActivePaidLifecycleState(lifecycleState);
  const isTrialActive = lifecycleState === 'trial';
  const isPro = (isPaidActive || isTrialActive) && plan === 'professional';
  const isStd = (isPaidActive || isTrialActive) && plan !== 'professional';

  if (isPro) {
    return {
      maxDevices: 5,
      multiPcAccess: true,
      dualSync: true,
      hsnSummary: true,
      gstrReports: true,
      purchaseOrders: true,
      stockGroups: true,
      godowns: true,
      workspaceExport: true,
      gstPartnerConnect: true,
      gstPartnerInvoicing: true,
      canWrite: true,
      maxWorkspaces: null
    };
  }

  if (isStd) {
    return {
      maxDevices: 1,
      multiPcAccess: false,
      dualSync: false,
      hsnSummary: false,
      gstrReports: false,
      purchaseOrders: false,
      stockGroups: false,
      godowns: false,
      workspaceExport: true,
      gstPartnerConnect: false,
      gstPartnerInvoicing: false,
      canWrite: true,
      maxWorkspaces: null
    };
  }

  // expired, cancelled, revoked, pending_activation, no_paid_license
  return {
    maxDevices: 1,
    multiPcAccess: false,
    dualSync: false,
    hsnSummary: false,
    gstrReports: false,
    purchaseOrders: false,
    stockGroups: false,
    godowns: false,
    workspaceExport: true,
    gstPartnerConnect: false,
    gstPartnerInvoicing: false,
    canWrite: false,
    maxWorkspaces: 1
  };
}

export function formatLifecycleStateLabel(state: LicenseLifecycleState): string {
  switch (state) {
    case 'active_monthly':
      return 'Active (Monthly)';
    case 'active_yearly':
      return 'Active (Yearly)';
    case 'active_lifetime':
      return 'Active (Lifetime)';
    case 'trial':
      return '14-Day Free Trial';
    case 'pending_activation':
      return 'Pending Activation';
    case 'expired':
      return 'Expired';
    case 'cancelled':
      return 'Cancelled';
    case 'revoked':
      return 'Revoked';
    case 'no_paid_license':
    default:
      return 'No Active License';
  }
}

export function normalizeLicenseKey(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function validateLicenseKeyFormat(rawKey: string): { valid: boolean; error?: string; normalized: string } {
  const normalized = normalizeLicenseKey(rawKey);
  if (!normalized) {
    return { valid: false, normalized, error: 'Please enter a license activation key.' };
  }
  if (normalized.length < 6 || normalized.length > 64 || !/^[A-Z0-9-]+$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'License key format is invalid. Use letters, numbers, and hyphens as shown on the ZenterPrime website.'
    };
  }
  return { valid: true, normalized };
}

export function maskLicenseKey(rawKey?: string | null): string | null {
  if (!rawKey) return null;
  const clean = rawKey.trim();
  if (clean.length < 6) return '****';
  return `${clean.slice(0, 4)}-****-${clean.slice(-4)}`;
}

/* ========================================================================== */
/* Device Fingerprint & Friendly Name (For License Beacon Seat Tracking)      */
/* ========================================================================== */

const DEVICE_FINGERPRINT_KEY = 'zenter_beacon_device_fingerprint_v1';

export function getOrCreateDeviceFingerprint(): string {
  if (typeof window === 'undefined') {
    return 'server-runtime';
  }
  try {
    const existing = localStorage.getItem(DEVICE_FINGERPRINT_KEY);
    if (existing && existing.trim().length >= 12) {
      return existing.trim();
    }
    let generated = '';
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      generated = `zp-dev-${crypto.randomUUID()}`;
    } else {
      generated = `zp-dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    }
    localStorage.setItem(DEVICE_FINGERPRINT_KEY, generated);
    return generated;
  } catch {
    return `zp-dev-ephemeral-${Date.now().toString(36)}`;
  }
}

export function getLicenseDeviceName(): string {
  const isElectronEnv =
    (typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron)) ||
    (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'));

  if (typeof navigator === 'undefined') {
    return isElectronEnv ? 'Windows PC (ZenterPrime Desktop)' : 'Web Browser';
  }

  const ua = navigator.userAgent;
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
  let os = 'Desktop';
  if (platform === 'win32' || ua.includes('Win')) os = 'Windows PC';
  else if (platform === 'darwin' || ua.includes('Mac')) os = 'macOS';
  else if (platform === 'linux' || ua.includes('Linux')) os = 'Linux PC';

  if (isElectronEnv) {
    return `${os} (ZenterPrime Desktop)`;
  }

  let browser = 'Browser';
  if (ua.includes('Edg')) browser = 'Edge';
  else if (ua.includes('Chrome')) browser = 'Chrome';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Safari')) browser = 'Safari';

  return `${os} (${browser})`;
}

/* ========================================================================== */
/* Authoritative Runtime Entitlement Store (For Non-React Services)           */
/* ========================================================================== */

let activeRuntimeLicense: { userId: string; snapshot: AccountLicenseSnapshot } | null = null;

export function setActiveRuntimeLicense(userId: string, snapshot: AccountLicenseSnapshot): void {
  if (!userId || !snapshot || snapshot.userId !== userId) {
    activeRuntimeLicense = null;
    return;
  }
  activeRuntimeLicense = { userId, snapshot };
}

export function clearActiveRuntimeLicense(): void {
  activeRuntimeLicense = null;
}

export function getActiveRuntimeLicense(): AccountLicenseSnapshot | null {
  return activeRuntimeLicense?.snapshot || null;
}

/**
 * Authoritative runtime entitlement check used by services outside React
 * (e.g. dualSync in lib/syncEngine.ts, GST partner linking in utils/helpers.ts).
 */
export function isEntitlementAuthorized(feature: EntitlementKey): boolean {
  if (!activeRuntimeLicense?.snapshot) {
    return false;
  }
  const snap = activeRuntimeLicense.snapshot;
  if (snap.isDeveloper) return true;
  if (snap.beacon && (snap.beacon.status === 'transfer_required' || snap.beacon.status === 'revoked')) {
    return false;
  }
  if (
    snap.lifecycleState === 'expired' ||
    snap.lifecycleState === 'cancelled' ||
    snap.lifecycleState === 'revoked' ||
    snap.lifecycleState === 'no_paid_license' ||
    snap.lifecycleState === 'pending_activation'
  ) {
    return false;
  }
  return Boolean(snap.entitlements?.[feature]);
}

/* ========================================================================== */
/* User-Scoped Offline License Cache (Bounded Grace Window + Isolation)       */
/* ========================================================================== */

const SIGNED_LICENSE_CACHE_PREFIX = 'zenter_signed_license_cache_';

interface StoredSignedLicenseEnvelope {
  userId: string;
  cachedAt: string;
  offlineGraceUntil: string | null;
  snapshot: AccountLicenseSnapshot;
}

export function computeOfflineGraceUntil(snapshot: AccountLicenseSnapshot, nowMs: number = Date.now()): string | null {
  const graceCapMs = nowMs + OFFLINE_GRACE_WINDOW_MS;
  if (snapshot.isDeveloper) {
    return new Date(graceCapMs).toISOString();
  }
  if (
    !isActivePaidLifecycleState(snapshot.lifecycleState) &&
    snapshot.lifecycleState !== 'trial'
  ) {
    return null;
  }
  if (snapshot.billingCycle === 'lifetime') {
    return new Date(graceCapMs).toISOString();
  }
  if (snapshot.expiresAt) {
    const expiryMs = Date.parse(snapshot.expiresAt);
    if (!Number.isNaN(expiryMs)) {
      if (expiryMs <= nowMs) return null;
      return new Date(Math.min(graceCapMs, expiryMs)).toISOString();
    }
  }
  return new Date(graceCapMs).toISOString();
}

export function saveSignedLicenseCache(userId: string, snapshot: AccountLicenseSnapshot): void {
  if (typeof window === 'undefined' || !userId || snapshot.userId !== userId) return;
  try {
    // Purge any OTHER user's cached license envelope immediately (strict account isolation)
    const targetKey = `${SIGNED_LICENSE_CACHE_PREFIX}${userId}`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SIGNED_LICENSE_CACHE_PREFIX) && k !== targetKey) {
        localStorage.removeItem(k);
      }
    }

    const offlineGraceUntil = snapshot.offlineGraceUntil ?? computeOfflineGraceUntil(snapshot);
    const envelope: StoredSignedLicenseEnvelope = {
      userId,
      cachedAt: new Date().toISOString(),
      offlineGraceUntil,
      snapshot: {
        ...snapshot,
        offlineGraceUntil
      }
    };
    localStorage.setItem(targetKey, JSON.stringify(envelope));
  } catch {
    // Ignore storage quota errors
  }
}

export function validateOfflineLicenseEnvelope(
  userId: string,
  envelope: StoredSignedLicenseEnvelope | null,
  nowMs: number = Date.now()
): OfflineLicenseValidationResult {
  if (!envelope || !envelope.snapshot) {
    return { valid: false, reason: 'no_cache' };
  }
  if (!userId || envelope.userId !== userId || envelope.snapshot.userId !== userId) {
    return { valid: false, reason: 'user_mismatch' };
  }

  const snap = envelope.snapshot;
  const isDev = isDeveloperFlagEnabled(snap.isDeveloper);
  const effectiveLifecycle: LicenseLifecycleState = isDev ? 'active_lifetime' : snap.lifecycleState;
  const effectivePlan: LicensePlanId = isDev ? 'professional' : normalizePlanId(snap.plan);
  // Recompute entitlements strictly from plan & lifecycle state to prevent client JSON tampering
  const authoritativeEntitlements = computeEntitlements(effectiveLifecycle, effectivePlan);
  const hardenedSnapshot: AccountLicenseSnapshot = {
    ...snap,
    isDeveloper: isDev,
    lifecycleState: effectiveLifecycle,
    plan: effectivePlan,
    billingCycle: isDev ? 'lifetime' : snap.billingCycle,
    expiresAt: isDev ? null : snap.expiresAt,
    trialStart: isDev ? null : snap.trialStart,
    trialEnd: isDev ? null : snap.trialEnd,
    trialActive: isDev ? false : Boolean(snap.trialActive),
    entitlements: authoritativeEntitlements,
    beacon: isDev
      ? {
          status: 'authorized',
          maxDevices: Math.max(5, snap.beacon?.maxDevices || 5),
          activeDevices: Array.isArray(snap.beacon?.activeDevices) ? snap.beacon.activeDevices : []
        }
      : snap.beacon
  };

  if (!isDev) {
    if (
      hardenedSnapshot.lifecycleState === 'expired' ||
      hardenedSnapshot.lifecycleState === 'cancelled' ||
      hardenedSnapshot.lifecycleState === 'revoked' ||
      hardenedSnapshot.lifecycleState === 'no_paid_license' ||
      hardenedSnapshot.lifecycleState === 'pending_activation'
    ) {
      return {
        valid: false,
        reason: 'inactive_license',
        snapshot: hardenedSnapshot
      };
    }

    // Enforce license/trial expiration timestamp locally
    if (hardenedSnapshot.billingCycle !== 'lifetime' && hardenedSnapshot.expiresAt) {
      const expMs = Date.parse(hardenedSnapshot.expiresAt);
      if (!Number.isNaN(expMs) && nowMs >= expMs) {
        return {
          valid: false,
          reason: 'license_expired',
          snapshot: {
            ...hardenedSnapshot,
            lifecycleState: 'expired',
            entitlements: computeEntitlements('expired', hardenedSnapshot.plan)
          }
        };
      }
    }
  }

  // Enforce bounded offline grace period (max 7 days since last online verification)
  const graceIso = envelope.offlineGraceUntil || hardenedSnapshot.offlineGraceUntil || null;
  if (!graceIso) {
    return { valid: false, reason: 'offline_grace_expired', snapshot: hardenedSnapshot };
  }
  const graceMs = Date.parse(graceIso);
  if (Number.isNaN(graceMs) || nowMs >= graceMs) {
    return {
      valid: false,
      reason: 'offline_grace_expired',
      snapshot: hardenedSnapshot,
      offlineGraceUntil: graceIso
    };
  }

  return {
    valid: true,
    snapshot: hardenedSnapshot,
    offlineGraceUntil: graceIso
  };
}

export function readValidOfflineLicenseCache(
  userId: string,
  nowMs: number = Date.now()
): OfflineLicenseValidationResult {
  if (typeof window === 'undefined' || !userId) {
    return { valid: false, reason: 'no_cache' };
  }
  try {
    const raw = localStorage.getItem(`${SIGNED_LICENSE_CACHE_PREFIX}${userId}`);
    if (!raw) return { valid: false, reason: 'no_cache' };
    const parsed = JSON.parse(raw) as StoredSignedLicenseEnvelope;
    return validateOfflineLicenseEnvelope(userId, parsed, nowMs);
  } catch {
    return { valid: false, reason: 'no_cache' };
  }
}

/**
 * Purges ALL cached account licensing, trial, edition, and runtime entitlement state.
 * Must be called on logout and whenever switching authenticated user accounts.
 */
export async function clearAllAccountLicenseCache(userId?: string | null): Promise<void> {
  clearActiveRuntimeLicense();

  if (typeof window !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          k.startsWith(SIGNED_LICENSE_CACHE_PREFIX) ||
          k === 'zenter_trial_created_at' ||
          k === 'zenter_trial_expires_at' ||
          k === 'zenter_license_type' ||
          k === 'zenter_license_status' ||
          k === 'zenter_edition' ||
          k === 'zenter_backend_active' ||
          k === 'zenter_dev_cred_verified'
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {}
      });
    } catch {}

    // Also clear Electron main-process tamper-evident license cache if present
    try {
      const electronLicense = window.electronAPI?.license;
      if (electronLicense && typeof electronLicense.clearCache === 'function') {
        await electronLicense.clearCache({ userId: userId || undefined });
      }
    } catch {}
  }
}

/* ========================================================================== */
/* Authoritative Backend / Electron License API Callers                       */
/* ========================================================================== */

export interface LicenseApiResponse {
  success: boolean;
  snapshot?: AccountLicenseSnapshot;
  code?: string;
  error?: string;
  offlineFallback?: boolean;
  offlineValidation?: OfflineLicenseValidationResult;
  isNetworkFailure?: boolean;
}

async function getCurrentSessionToken(): Promise<{ token: string | null; userId: string | null }> {
  try {
    const { data } = await supabase.auth.getSession();
    return {
      token: data?.session?.access_token || null,
      userId: data?.session?.user?.id || null
    };
  } catch {
    return { token: null, userId: null };
  }
}

function getElectronLicenseBridge() {
  if (typeof window !== 'undefined' && window.electronAPI?.isElectron && window.electronAPI?.license) {
    return window.electronAPI.license;
  }
  return null;
}

export function normalizeSnapshotFromServer(raw: any): AccountLicenseSnapshot | null {
  if (!raw || typeof raw !== 'object' || !raw.userId) return null;
  const isDeveloper = isDeveloperFlagEnabled(raw.isDeveloper);
  const plan: LicensePlanId = isDeveloper ? 'professional' : normalizePlanId(raw.plan);
  const lifecycleState: LicenseLifecycleState = isDeveloper
    ? 'active_lifetime'
    : ((raw.lifecycleState || 'no_paid_license') as LicenseLifecycleState);
  const billingCycle: BillingCycle = isDeveloper ? 'lifetime' : (raw.billingCycle || null);
  const expiresAt: string | null = isDeveloper ? null : (raw.expiresAt || null);
  const entitlements = computeEntitlements(lifecycleState, plan);
  const beaconRaw = raw.beacon || {};

  const snapshot: AccountLicenseSnapshot = {
    serverTime: raw.serverTime || new Date().toISOString(),
    userId: String(raw.userId),
    email: String(raw.email || '').toLowerCase(),
    licenseId: raw.licenseId ? String(raw.licenseId) : null,
    licenseKeyMasked: raw.licenseKeyMasked ? String(raw.licenseKeyMasked) : null,
    lifecycleState,
    plan,
    billingCycle,
    priceInr: typeof raw.priceInr === 'number' ? raw.priceInr : null,
    startsAt: raw.startsAt || null,
    expiresAt,
    trialStart: isDeveloper ? null : (raw.trialStart || null),
    trialEnd: isDeveloper ? null : (raw.trialEnd || null),
    trialActive: isDeveloper ? false : Boolean(raw.trialActive),
    isDeveloper,
    workspaceCount: typeof raw.workspaceCount === 'number' ? raw.workspaceCount : 0,
    entitlements,
    beacon: {
      status: isDeveloper ? 'authorized' : ((beaconRaw.status || 'not_applicable') as LicenseBeaconStatus),
      maxDevices: isDeveloper
        ? Math.max(5, typeof beaconRaw.maxDevices === 'number' ? beaconRaw.maxDevices : 5)
        : (typeof beaconRaw.maxDevices === 'number' ? beaconRaw.maxDevices : entitlements.maxDevices),
      activeDevices: Array.isArray(beaconRaw.activeDevices) ? beaconRaw.activeDevices : []
    },
    signedAt: raw.signedAt,
    offlineGraceUntil: raw.offlineGraceUntil ?? null,
    signature: raw.signature
  };

  if (isDeveloper && !snapshot.offlineGraceUntil) {
    snapshot.offlineGraceUntil = computeOfflineGraceUntil(snapshot);
  }
  return snapshot;
}

async function fetchDirectSupabaseLicenseFallback(expectedUserId: string): Promise<AccountLicenseSnapshot | null> {
  try {
    const { data: userData } = await supabase.auth.getUser();
    const user = userData?.user;
    if (!user || user.id !== expectedUserId) return null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const [{ data: primaryProfile }, { data: licenseRows }, { data: companies }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).maybeSingle(),
      supabase.from('licenses').select('*').eq('user_id', user.id).limit(20),
      supabase
        .from('companies')
        .select('id')
        .eq('is_deleted', false)
        .or(`created_by.eq.${user.id},user_id.eq.${user.id}`)
    ]);

    let profile: any = primaryProfile || null;
    if (!profile) {
      try {
        const { data: byUserId } = await supabase.from('profiles').select('*').eq('user_id', user.id).maybeSingle();
        if (byUserId) profile = byUserId;
      } catch {}
    }

    const rows = Array.isArray(licenseRows) ? licenseRows : [];
    const scoreRow = (row: any): number => {
      const rawStatus = String(row.status || row.license_status || '').trim().toLowerCase();
      const rawCycle = String(row.billing_cycle || row.billing_period || '').trim().toLowerCase();
      const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
      const isUnexpired = rawCycle === 'lifetime' || !row.expires_at || Number.isNaN(expMs) || expMs > nowMs;
      if (isDeveloperFlagEnabled(row.is_developer) || isDeveloperFlagEnabled(row.metadata?.is_developer)) return 100;
      if ((rawStatus === 'active' || row.is_active === true) && isUnexpired) return 80;
      if (rawStatus === 'pending_activation' || rawStatus === 'pending') return 50;
      if (rawStatus === 'expired' || !isUnexpired) return 30;
      return 10;
    };
    const licRow = rows.length > 0 ? [...rows].sort((a, b) => scoreRow(b) - scoreRow(a))[0] : null;

    const isDeveloper =
      isBuiltinDeveloperEmail(user.email) ||
      isDeveloperFlagEnabled(profile?.is_developer) ||
      String(profile?.license_type || '').trim().toLowerCase() === 'developer' ||
      String(profile?.role || '').trim().toLowerCase() === 'developer' ||
      isDeveloperFlagEnabled(licRow?.is_developer) ||
      isDeveloperFlagEnabled(licRow?.metadata?.is_developer);

    // If profiles.is_developer is YES/true, bypass the trial system completely
    if (isDeveloper) {
      return normalizeSnapshotFromServer({
        serverTime: nowIso,
        userId: user.id,
        email: (user.email || '').toLowerCase(),
        licenseId: licRow?.id || null,
        licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
        lifecycleState: 'active_lifetime',
        plan: 'professional',
        billingCycle: 'lifetime',
        startsAt: licRow?.starts_at || licRow?.created_at || profile?.created_at || user.created_at || nowIso,
        expiresAt: null,
        trialStart: null,
        trialEnd: null,
        trialActive: false,
        isDeveloper: true,
        workspaceCount: Array.isArray(companies) ? companies.length : 0,
        beacon: { status: 'authorized', maxDevices: 5, activeDevices: [] }
      });
    }

    const trialStart = profile?.trial_start || profile?.created_at || user.created_at || nowIso;
    const startMs = Date.parse(trialStart);
    const trialEnd =
      profile?.trial_end ||
      new Date((Number.isNaN(startMs) ? nowMs : startMs) + 14 * 24 * 60 * 60 * 1000).toISOString();
    const trialEndMs = Date.parse(trialEnd);
    const trialActive = !Number.isNaN(trialEndMs) && trialEndMs > nowMs;

    let lifecycleState: LicenseLifecycleState = trialActive ? 'trial' : 'no_paid_license';
    let plan: LicensePlanId = trialActive ? 'trial' : 'none';
    let billingCycle: BillingCycle = trialActive ? 'trial' : null;
    let startsAt: string | null = trialStart;
    let expiresAt: string | null = trialEnd;

    if (licRow) {
      const rawStatus = String(licRow.status || licRow.license_status || '').trim().toLowerCase();
      const rawCycle = String(licRow.billing_cycle || licRow.billing_period || 'monthly').trim().toLowerCase();
      const normalized = normalizePlanId(licRow.plan || licRow.license_type);
      const paidPlan: LicensePlanId = normalized === 'professional' ? 'professional' : 'standard';
      const licExpMs = licRow.expires_at ? Date.parse(licRow.expires_at) : NaN;
      const isExpiredByTime = rawCycle !== 'lifetime' && !Number.isNaN(licExpMs) && licExpMs <= nowMs;

      if (rawStatus === 'revoked' || rawStatus === 'cancelled') {
        lifecycleState = rawStatus as LicenseLifecycleState;
        plan = paidPlan;
        billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? (rawCycle as BillingCycle) : 'monthly';
        startsAt = licRow.starts_at || licRow.created_at || startsAt;
        expiresAt = licRow.expires_at || null;
      } else if (rawStatus === 'pending_activation' || rawStatus === 'pending') {
        if (!trialActive) {
          lifecycleState = 'pending_activation';
          plan = paidPlan;
          billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? (rawCycle as BillingCycle) : 'monthly';
          startsAt = licRow.starts_at || licRow.created_at || startsAt;
          expiresAt = licRow.expires_at || null;
        }
      } else if (rawStatus === 'expired' || isExpiredByTime) {
        lifecycleState = 'expired';
        plan = paidPlan;
        billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? (rawCycle as BillingCycle) : 'monthly';
        startsAt = licRow.starts_at || licRow.created_at || startsAt;
        expiresAt = licRow.expires_at || null;
      } else if (rawStatus === 'active' || licRow.is_active === true) {
        plan = paidPlan;
        if (rawCycle === 'lifetime') {
          lifecycleState = 'active_lifetime';
          billingCycle = 'lifetime';
          expiresAt = null;
        } else if (rawCycle === 'yearly' || rawCycle === 'annual') {
          lifecycleState = 'active_yearly';
          billingCycle = 'yearly';
          expiresAt = licRow.expires_at || null;
        } else {
          lifecycleState = 'active_monthly';
          billingCycle = 'monthly';
          expiresAt = licRow.expires_at || null;
        }
        startsAt = licRow.starts_at || licRow.created_at || startsAt;
      }
    }

    const snap = normalizeSnapshotFromServer({
      serverTime: nowIso,
      userId: user.id,
      email: (user.email || '').toLowerCase(),
      licenseId: licRow?.id || null,
      licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
      lifecycleState,
      plan,
      billingCycle,
      priceInr: typeof licRow?.price_inr === 'number' ? licRow.price_inr : null,
      startsAt,
      expiresAt,
      trialStart,
      trialEnd,
      trialActive: lifecycleState === 'trial',
      isDeveloper: false,
      workspaceCount: Array.isArray(companies) ? companies.length : 0,
      beacon: {
        status: isActivePaidLifecycleState(lifecycleState) ? 'authorized' : 'not_applicable',
        maxDevices: computeEntitlements(lifecycleState, plan).maxDevices,
        activeDevices: []
      }
    });
    if (snap) {
      snap.offlineGraceUntil = computeOfflineGraceUntil(snap, nowMs);
    }
    return snap;
  } catch {
    return null;
  }
}

async function postLicenseEndpoint(
  endpoint: string,
  token: string,
  body: Record<string, any>
): Promise<LicenseApiResponse> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });

    const text = await response.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (response.ok && parsed?.success) {
      const snap = normalizeSnapshotFromServer(parsed.snapshot || parsed);
      if (snap) {
        return { success: true, snapshot: snap };
      }
    }

    return {
      success: false,
      code: parsed?.code,
      error: parsed?.error || `License service request failed (HTTP ${response.status}).`,
      isNetworkFailure: response.status === 404 || response.status >= 500
    };
  } catch {
    return {
      success: false,
      error: 'Unable to reach ZenterPrime licensing server. Check your internet connection.',
      isNetworkFailure: true
    };
  }
}

export async function fetchAccountLicenseState(expectedUserId?: string | null): Promise<LicenseApiResponse> {
  const { token, userId: sessionUserId } = await getCurrentSessionToken();
  const effectiveUserId = expectedUserId || sessionUserId;
  if (!token || !effectiveUserId) {
    return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();
  const offlineNow = isEffectivelyOffline();

  if (electronBridge) {
    try {
      const res = await electronBridge.status({
        token,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON_KEY,
        deviceFingerprint,
        deviceName,
        offlineHint: offlineNow
      });
      if (res?.success && res.snapshot) {
        const snap = normalizeSnapshotFromServer(res.snapshot);
        if (snap && snap.userId === effectiveUserId) {
          if (!res.offlineFallback) {
            saveSignedLicenseCache(effectiveUserId, snap);
          }
          return {
            success: true,
            snapshot: snap,
            offlineFallback: Boolean(res.offlineFallback),
            offlineValidation: res.offlineValidation
          };
        }
      }
      return {
        success: false,
        code: res?.code,
        error: res?.error || 'Could not retrieve account license state.',
        offlineFallback: Boolean(res?.offlineFallback),
        offlineValidation: res?.offlineValidation,
        isNetworkFailure: Boolean(res?.isNetworkFailure)
      };
    } catch {
      // Fall through to offline validation below
    }
  } else if (!offlineNow) {
    const apiRes = await postLicenseEndpoint('/api/license/status', token, {
      deviceFingerprint,
      deviceName
    });
    if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === effectiveUserId) {
      saveSignedLicenseCache(effectiveUserId, apiRes.snapshot);
      return apiRes;
    }
    if (apiRes.isNetworkFailure) {
      const directSnap = await fetchDirectSupabaseLicenseFallback(effectiveUserId);
      if (directSnap && directSnap.userId === effectiveUserId) {
        saveSignedLicenseCache(effectiveUserId, directSnap);
        return { success: true, snapshot: directSnap };
      }
    } else {
      return apiRes;
    }
  }

  // Offline bounded-grace validation (strictly user-scoped)
  const offlineCheck = readValidOfflineLicenseCache(effectiveUserId);
  if (offlineCheck.valid && offlineCheck.snapshot) {
    return {
      success: true,
      snapshot: offlineCheck.snapshot,
      offlineFallback: true,
      offlineValidation: offlineCheck
    };
  }

  return {
    success: false,
    code: offlineCheck.reason === 'offline_grace_expired' ? 'OFFLINE_GRACE_EXPIRED' : 'OFFLINE_UNVERIFIED',
    error:
      offlineCheck.reason === 'offline_grace_expired'
        ? 'Your 7-day offline verification window has ended. Connect to the internet to revalidate your license.'
        : offlineCheck.reason === 'license_expired'
        ? 'Your license or trial has expired. Connect to the internet to renew or activate a key.'
        : 'Internet connection is required to verify your account license.',
    offlineFallback: true,
    offlineValidation: offlineCheck,
    isNetworkFailure: true
  };
}

export async function activateLicenseKey(
  rawLicenseKey: string,
  options?: { forceTransfer?: boolean }
): Promise<LicenseApiResponse> {
  const format = validateLicenseKeyFormat(rawLicenseKey);
  if (!format.valid) {
    return { success: false, code: 'INVALID_KEY_FORMAT', error: format.error };
  }

  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId) {
    return {
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'Please sign in to your ZenterPrime account before activating a license key.'
    };
  }

  if (isEffectivelyOffline()) {
    return {
      success: false,
      code: 'OFFLINE',
      error: 'An active internet connection is required to verify and activate a license key.',
      isNetworkFailure: true
    };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();

  if (electronBridge) {
    const res = await electronBridge.activate({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      licenseKey: format.normalized,
      deviceFingerprint,
      deviceName,
      forceTransfer: Boolean(options?.forceTransfer)
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId) {
        saveSignedLicenseCache(userId, snap);
        return { success: true, snapshot: snap };
      }
    }
    return {
      success: false,
      code: res?.code,
      error: res?.error || 'License activation failed. Please check your key and try again.'
    };
  }

  const apiRes = await postLicenseEndpoint('/api/license/activate', token, {
    licenseKey: format.normalized,
    deviceFingerprint,
    deviceName,
    forceTransfer: Boolean(options?.forceTransfer)
  });

  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}

export async function sendLicenseBeaconHeartbeat(): Promise<LicenseApiResponse> {
  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId || isEffectivelyOffline()) {
    return { success: false, isNetworkFailure: true };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();

  if (electronBridge) {
    const res = await electronBridge.heartbeat({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      deviceFingerprint,
      deviceName
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId) {
        saveSignedLicenseCache(userId, snap);
        return { success: true, snapshot: snap };
      }
    }
    return { success: false, code: res?.code, error: res?.error };
  }

  const apiRes = await postLicenseEndpoint('/api/license/beacon/heartbeat', token, {
    deviceFingerprint,
    deviceName
  });
  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}

export async function transferLicenseBeaconSeat(releaseDeviceId?: string): Promise<LicenseApiResponse> {
  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId) {
    return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
  }
  if (isEffectivelyOffline()) {
    return {
      success: false,
      code: 'OFFLINE',
      error: 'An internet connection is required to transfer your license seat to this PC.',
      isNetworkFailure: true
    };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();

  if (electronBridge) {
    const res = await electronBridge.transfer({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      deviceFingerprint,
      deviceName,
      releaseDeviceId: releaseDeviceId || null
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId) {
        saveSignedLicenseCache(userId, snap);
        return { success: true, snapshot: snap };
      }
    }
    return { success: false, code: res?.code, error: res?.error || 'Could not transfer license seat.' };
  }

  const apiRes = await postLicenseEndpoint('/api/license/beacon/transfer', token, {
    deviceFingerprint,
    deviceName,
    releaseDeviceId: releaseDeviceId || null
  });
  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}
