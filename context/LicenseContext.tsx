import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { supabase, getAuthUser, isEffectivelyOffline } from '../lib/supabase';
import { applyEditionTheme } from '../utils/themeHelper';
import { useDeviceVerification } from './DeviceVerificationContext';
import {
  type AccountLicenseSnapshot,
  type BillingCycle,
  type EntitlementKey,
  type LicenseApiResponse,
  type LicenseBeaconState,
  type LicenseEntitlements,
  type LicenseLifecycleState,
  type LicensePlanId,
  type OfflineLicenseValidationResult,
  type PaidPlanId,
  activateLicenseKey,
  clearAllAccountLicenseCache,
  clearActiveRuntimeLicense,
  computeEntitlements,
  fetchAccountLicenseState,
  fetchAccountTrialPlan,
  isActivePaidLifecycleState,
  isBuiltinDeveloperEmail,
  isDeveloperFlagEnabled,
  persistAccountTrialPlan,
  sendLicenseBeaconHeartbeat,
  setActiveRuntimeLicense,
  transferLicenseBeaconSeat
} from '../lib/licensing';

export interface TrialInfo {
  // Legacy-compatible properties preserved for existing components
  createdAt: string | null;
  expiresAt: string | null;
  licenseType: 'evaluation' | 'standard' | 'advanced';
  licenseStatus: 'active' | 'expired';
  daysRemaining: number;
  hoursRemaining: number;
  minutesRemaining: number;
  isExpired: boolean;
  isReadOnly: boolean;
  workspaceCount: number;
  isWorkspaceLimitReached: boolean;
  show5DayWarning: boolean;
  dismiss5DayWarning: () => void;
  loading: boolean;
  isLicenseResolved: boolean;
  devMode: boolean;
  isBackendActive: boolean;
  setDevMode: (active: boolean) => void;
  setDevTrialDuration: (durationMinutes: number) => Promise<void>;
  setDevEdition: (type: 'evaluation' | 'standard' | 'advanced', durationAmount: number, isMinutes?: boolean) => Promise<void>;
  refreshLicense: () => Promise<void>;

  // Account-based licensing, entitlements & License Beacon properties
  snapshot: AccountLicenseSnapshot | null;
  accountEmail: string | null;
  lifecycleState: LicenseLifecycleState;
  plan: LicensePlanId;
  trialPlan: PaidPlanId | null;
  isTrialPlanResolved: boolean;
  requiresTrialPlanSelection: boolean;
  billingCycle: BillingCycle;
  priceInr: number | null;
  licenseKeyMasked: string | null;
  entitlements: LicenseEntitlements;
  hasEntitlement: (feature: EntitlementKey) => boolean;
  beacon: LicenseBeaconState;
  offlineFallback: boolean;
  offlineValidation: OfflineLicenseValidationResult | null;
  licenseError: string | null;
  activateLicense: (licenseKey: string, options?: { forceTransfer?: boolean }) => Promise<LicenseApiResponse>;
  transferLicenseToThisDevice: (releaseDeviceId?: string) => Promise<LicenseApiResponse>;
  selectTrialPlan: (nextPlan: PaidPlanId) => Promise<{ success: boolean; error?: string }>;
  switchTrialPlan: (nextPlan: PaidPlanId) => Promise<{ success: boolean; error?: string }>;
}

const DEFAULT_ENTITLEMENTS: LicenseEntitlements = computeEntitlements('no_paid_license', 'none');
const DEFAULT_BEACON: LicenseBeaconState = {
  status: 'not_applicable',
  maxDevices: 1,
  activeDevices: []
};

const LicenseContext = createContext<TrialInfo | undefined>(undefined);

function mapPlanToLegacyType(plan: LicensePlanId, lifecycleState: LicenseLifecycleState): 'evaluation' | 'standard' | 'advanced' {
  if (plan === 'professional') return 'advanced';
  if (plan === 'standard') return 'standard';
  if (lifecycleState === 'trial') return 'evaluation';
  return 'evaluation';
}

function applyTrialPlanToSnapshot(
  snap: AccountLicenseSnapshot,
  chosenTrialPlan: PaidPlanId | null
): AccountLicenseSnapshot {
  if (isDeveloperFlagEnabled(snap.isDeveloper) || snap.lifecycleState !== 'trial') {
    return snap;
  }
  const resolvedPlan: LicensePlanId = chosenTrialPlan || 'trial';
  return {
    ...snap,
    plan: resolvedPlan,
    entitlements: computeEntitlements('trial', chosenTrialPlan || 'standard')
  };
}

export const LicenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUserId, isDeviceVerified } = useDeviceVerification();

  const [snapshot, setSnapshot] = useState<AccountLicenseSnapshot | null>(null);
  const [trialPlan, setTrialPlan] = useState<PaidPlanId | null>(null);
  const [isTrialPlanResolved, setIsTrialPlanResolved] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [hasResolvedLicense, setHasResolvedLicense] = useState<boolean>(false);
  const [warningDismissed, setWarningDismissed] = useState<boolean>(false);
  const [devModeOverride, setDevModeOverride] = useState<boolean>(false);
  const [offlineFallback, setOfflineFallback] = useState<boolean>(false);
  const [offlineValidation, setOfflineValidation] = useState<OfflineLicenseValidationResult | null>(null);
  const [licenseError, setLicenseError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const lastUserIdRef = useRef<string | null>(null);

  const applySnapshotState = useCallback((userId: string, nextSnap: AccountLicenseSnapshot | null) => {
    setSnapshot(nextSnap);
    if (nextSnap && nextSnap.userId === userId) {
      setActiveRuntimeLicense(userId, nextSnap);
      const isDevAccount =
        isDeveloperFlagEnabled(nextSnap.isDeveloper) || isBuiltinDeveloperEmail(nextSnap.email);
      if (isDevAccount) {
        applyEditionTheme('developer', { isDeveloper: true });
      } else if (nextSnap.plan === 'professional') {
        applyEditionTheme('professional');
      } else {
        applyEditionTheme('standard');
      }
    } else {
      clearActiveRuntimeLicense();
      applyEditionTheme('standard');
    }
  }, []);

  // Strict account-switching & logout isolation: immediately purge previous account state
  useEffect(() => {
    const prevUserId = lastUserIdRef.current;
    if (prevUserId && prevUserId !== currentUserId) {
      clearActiveRuntimeLicense();
      setSnapshot(null);
      setTrialPlan(null);
      setIsTrialPlanResolved(false);
      setHasResolvedLicense(false);
      setDevModeOverride(false);
      setOfflineFallback(false);
      setOfflineValidation(null);
      setLicenseError(null);
      setWarningDismissed(false);
      void clearAllAccountLicenseCache(prevUserId);
    }
    if (!currentUserId) {
      clearActiveRuntimeLicense();
      setSnapshot(null);
      setTrialPlan(null);
      setIsTrialPlanResolved(false);
      setHasResolvedLicense(false);
      setDevModeOverride(false);
      setOfflineFallback(false);
      setOfflineValidation(null);
      setLicenseError(null);
      setWarningDismissed(false);
      applyEditionTheme('standard');
    }
    lastUserIdRef.current = currentUserId || null;
  }, [currentUserId]);

  const refreshLicense = useCallback(async () => {
    if (!currentUserId || !isDeviceVerified) {
      if (!currentUserId) {
        clearActiveRuntimeLicense();
        setSnapshot(null);
        setTrialPlan(null);
        setIsTrialPlanResolved(false);
        setHasResolvedLicense(false);
        setDevModeOverride(false);
        setOfflineFallback(false);
        setOfflineValidation(null);
        setLicenseError(null);
      }
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const result = await fetchAccountLicenseState(currentUserId);
      if (result.success && result.snapshot && result.snapshot.userId === currentUserId) {
        const baseSnap = result.snapshot;
        let effectiveSnap = baseSnap;

        if (!isDeveloperFlagEnabled(baseSnap.isDeveloper) && baseSnap.lifecycleState === 'trial') {
          const chosen = await fetchAccountTrialPlan(currentUserId);
          setTrialPlan(chosen);
          setIsTrialPlanResolved(true);
          effectiveSnap = applyTrialPlanToSnapshot(baseSnap, chosen);
        } else {
          setTrialPlan(null);
          setIsTrialPlanResolved(true);
        }

        applySnapshotState(currentUserId, effectiveSnap);
        setOfflineFallback(Boolean(result.offlineFallback));
        setOfflineValidation(result.offlineValidation || null);
        setLicenseError(null);
      } else {
        // Fail safely without granting unauthorized paid access
        setOfflineFallback(Boolean(result.offlineFallback));
        setOfflineValidation(result.offlineValidation || null);
        setLicenseError(result.error || 'Unable to verify account license.');
        if (result.offlineValidation?.snapshot && result.offlineValidation.snapshot.userId === currentUserId) {
          const offlineSnap = result.offlineValidation.snapshot;
          let effectiveSnap = offlineSnap;
          if (!isDeveloperFlagEnabled(offlineSnap.isDeveloper) && offlineSnap.lifecycleState === 'trial') {
            const chosen = await fetchAccountTrialPlan(currentUserId);
            setTrialPlan(chosen);
            setIsTrialPlanResolved(true);
            effectiveSnap = applyTrialPlanToSnapshot(offlineSnap, chosen);
          } else {
            setTrialPlan(null);
            setIsTrialPlanResolved(true);
          }
          applySnapshotState(currentUserId, effectiveSnap);
        } else {
          setTrialPlan(null);
          setIsTrialPlanResolved(true);
          applySnapshotState(currentUserId, null);
        }
      }
    } catch (err: any) {
      console.error('[LicenseContext] License refresh error:', err);
      setLicenseError('Unable to verify account license.');
      setIsTrialPlanResolved(true);
    } finally {
      setHasResolvedLicense(true);
      setLoading(false);
    }
  }, [currentUserId, isDeviceVerified, applySnapshotState]);

  useEffect(() => {
    void refreshLicense();
    const handleOnline = () => {
      void refreshLicense();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [refreshLicense]);

  // Real-time countdown & local expiry/offline-grace enforcement ticker
  useEffect(() => {
    const interval = setInterval(() => {
      setNowTick(Date.now());
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  // Periodic License Beacon heartbeat every 5 minutes when online on an active paid license
  useEffect(() => {
    if (!currentUserId || !isDeviceVerified || !snapshot) return;
    if (!isActivePaidLifecycleState(snapshot.lifecycleState)) return;

    const heartbeatInterval = setInterval(async () => {
      if (isEffectivelyOffline()) return;
      const res = await sendLicenseBeaconHeartbeat();
      if (res.success && res.snapshot && res.snapshot.userId === currentUserId) {
        applySnapshotState(currentUserId, res.snapshot);
        setOfflineFallback(false);
        setOfflineValidation(null);
      }
    }, 5 * 60 * 1000);

    return () => clearInterval(heartbeatInterval);
  }, [currentUserId, isDeviceVerified, snapshot?.lifecycleState, applySnapshotState]);

  const activateLicense = useCallback(
    async (licenseKey: string, options?: { forceTransfer?: boolean }): Promise<LicenseApiResponse> => {
      const res = await activateLicenseKey(licenseKey, options);
      if (res.success && res.snapshot && (!currentUserId || res.snapshot.userId === currentUserId)) {
        setTrialPlan(null);
        setIsTrialPlanResolved(true);
        applySnapshotState(res.snapshot.userId, res.snapshot);
        setOfflineFallback(false);
        setOfflineValidation(null);
        setLicenseError(null);
      }
      return res;
    },
    [currentUserId, applySnapshotState]
  );

  const transferLicenseToThisDevice = useCallback(
    async (releaseDeviceId?: string): Promise<LicenseApiResponse> => {
      const res = await transferLicenseBeaconSeat(releaseDeviceId);
      if (res.success && res.snapshot && (!currentUserId || res.snapshot.userId === currentUserId)) {
        applySnapshotState(res.snapshot.userId, res.snapshot);
        setOfflineFallback(false);
        setOfflineValidation(null);
        setLicenseError(null);
      }
      return res;
    },
    [currentUserId, applySnapshotState]
  );

  const commitTrialPlanSelection = useCallback(
    async (nextPlan: PaidPlanId): Promise<{ success: boolean; error?: string }> => {
      if (!currentUserId) {
        return { success: false, error: 'Account session not found. Please sign in again.' };
      }
      const res = await persistAccountTrialPlan(currentUserId, nextPlan);
      if (!res.success) {
        return res;
      }
      setTrialPlan(nextPlan);
      setIsTrialPlanResolved(true);
      if (snapshot && snapshot.userId === currentUserId) {
        const updatedSnap = applyTrialPlanToSnapshot(snapshot, nextPlan);
        applySnapshotState(currentUserId, updatedSnap);
      }
      return { success: true };
    },
    [currentUserId, snapshot, applySnapshotState]
  );

  const selectTrialPlan = useCallback(
    async (nextPlan: PaidPlanId) => commitTrialPlanSelection(nextPlan),
    [commitTrialPlanSelection]
  );

  const switchTrialPlan = useCallback(
    async (nextPlan: PaidPlanId) => commitTrialPlanSelection(nextPlan),
    [commitTrialPlanSelection]
  );

  // Developer controls (strictly honored only if backend marked account as isDeveloper)
  const isBackendDeveloper = isDeveloperFlagEnabled(snapshot?.isDeveloper);
  const devMode = isBackendDeveloper || devModeOverride;
  const setDevMode = (active: boolean) => {
    if (isBackendDeveloper) {
      setDevModeOverride(active);
    } else {
      setDevModeOverride(false);
    }
  };

  const setDevEdition = async (
    type: 'evaluation' | 'standard' | 'advanced',
    durationAmount: number,
    isMinutes: boolean = false
  ) => {
    if (!isBackendDeveloper) return;
    const user = await getAuthUser();
    if (!user) return;

    const start = new Date();
    const durationMs = isMinutes ? durationAmount * 60 * 1000 : durationAmount * 24 * 60 * 60 * 1000;
    const end = new Date(start.getTime() + durationMs);

    try {
      await supabase.from('profiles').upsert({
        id: user.id,
        trial_start: start.toISOString(),
        trial_end: end.toISOString(),
        license_type: type,
        license_status: 'active'
      });
    } catch (err) {
      console.error('Error setting dev edition:', err);
    }
    await refreshLicense();
  };

  const setDevTrialDuration = async (durationMinutes: number) => {
    await setDevEdition('evaluation', durationMinutes, true);
  };

  // Compute effective live lifecycle state (including local clock expiration while offline)
  const rawLifecycleState: LicenseLifecycleState = isBackendDeveloper
    ? 'active_lifetime'
    : (snapshot?.lifecycleState || 'no_paid_license');
  const plan: LicensePlanId = isBackendDeveloper
    ? 'professional'
    : rawLifecycleState === 'trial'
    ? (trialPlan || 'trial')
    : (snapshot?.plan || 'none');
  const billingCycle: BillingCycle = isBackendDeveloper ? 'lifetime' : (snapshot?.billingCycle || null);
  const expiresAt: string | null = isBackendDeveloper ? null : (snapshot?.expiresAt || null);
  const createdAt: string | null = snapshot?.startsAt || snapshot?.trialStart || null;

  const isLocallyPastExpiry =
    !isBackendDeveloper &&
    billingCycle !== 'lifetime' &&
    Boolean(expiresAt) &&
    !Number.isNaN(Date.parse(expiresAt as string)) &&
    nowTick >= Date.parse(expiresAt as string);

  const isOfflineGraceExpired =
    !isBackendDeveloper &&
    offlineFallback &&
    (offlineValidation?.reason === 'offline_grace_expired' ||
      (Boolean(snapshot?.offlineGraceUntil) && nowTick >= Date.parse(snapshot!.offlineGraceUntil!)));

  const lifecycleState: LicenseLifecycleState = isBackendDeveloper
    ? 'active_lifetime'
    : isLocallyPastExpiry && (isActivePaidLifecycleState(rawLifecycleState) || rawLifecycleState === 'trial')
    ? 'expired'
    : rawLifecycleState;

  const isPaidActive = isBackendDeveloper || isActivePaidLifecycleState(lifecycleState);
  const isBackendActive = isBackendDeveloper || (isPaidActive && !isOfflineGraceExpired);
  const effectiveEntitlements: LicenseEntitlements = isBackendDeveloper
    ? computeEntitlements('active_lifetime', 'professional')
    : isOfflineGraceExpired
    ? DEFAULT_ENTITLEMENTS
    : computeEntitlements(lifecycleState, lifecycleState === 'trial' ? (trialPlan || 'standard') : plan);

  const beacon: LicenseBeaconState = isBackendDeveloper
    ? {
        status: 'authorized',
        maxDevices: Math.max(5, snapshot?.beacon?.maxDevices || 5),
        activeDevices: snapshot?.beacon?.activeDevices || []
      }
    : (snapshot?.beacon || DEFAULT_BEACON);
  const isBeaconBlocked =
    !isBackendDeveloper &&
    isPaidActive &&
    (beacon.status === 'transfer_required' || beacon.status === 'revoked');

  const hasEntitlement = useCallback(
    (feature: EntitlementKey): boolean => {
      if (isBackendDeveloper) return true;
      if (isOfflineGraceExpired || isBeaconBlocked) return false;
      return Boolean(effectiveEntitlements[feature]);
    },
    [isBackendDeveloper, isOfflineGraceExpired, isBeaconBlocked, effectiveEntitlements]
  );

  // Remaining time calculations
  const endTimeMs = expiresAt ? Date.parse(expiresAt) : 0;
  const diffMs = expiresAt && !Number.isNaN(endTimeMs) ? Math.max(0, endTimeMs - nowTick) : 0;
  const rawDaysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  const daysRemaining = lifecycleState === 'trial' ? Math.min(14, rawDaysRemaining) : rawDaysRemaining;
  const hoursRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60)));
  const minutesRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60)));

  const isInactiveState =
    lifecycleState === 'expired' ||
    lifecycleState === 'cancelled' ||
    lifecycleState === 'revoked' ||
    lifecycleState === 'no_paid_license' ||
    lifecycleState === 'pending_activation';

  const isLicenseResolved = Boolean(hasResolvedLicense && !loading);
  const isExpired =
    !isBackendDeveloper &&
    hasResolvedLicense &&
    (isInactiveState || isOfflineGraceExpired);
  const isReadOnly = !isBackendDeveloper && hasResolvedLicense && (isExpired || !effectiveEntitlements.canWrite);

  const requiresTrialPlanSelection =
    !isBackendDeveloper &&
    isLicenseResolved &&
    isTrialPlanResolved &&
    lifecycleState === 'trial' &&
    !isExpired &&
    trialPlan === null;

  const workspaceCount = snapshot?.workspaceCount || 0;
  const maxWorkspaces = effectiveEntitlements.maxWorkspaces;
  const isWorkspaceLimitReached =
    !isBackendDeveloper && maxWorkspaces !== null && workspaceCount >= maxWorkspaces;

  const show5DayWarning =
    !isBackendDeveloper &&
    hasResolvedLicense &&
    lifecycleState === 'trial' &&
    !isExpired &&
    daysRemaining <= 5 &&
    !warningDismissed;

  const dismiss5DayWarning = () => setWarningDismissed(true);

  const licenseType = mapPlanToLegacyType(plan, lifecycleState);
  const licenseStatus: 'active' | 'expired' = isExpired ? 'expired' : 'active';

  return (
    <LicenseContext.Provider
      value={{
        createdAt,
        expiresAt,
        licenseType,
        licenseStatus,
        daysRemaining,
        hoursRemaining,
        minutesRemaining,
        isExpired,
        isReadOnly,
        workspaceCount,
        isWorkspaceLimitReached,
        show5DayWarning,
        dismiss5DayWarning,
        loading,
        isLicenseResolved,
        devMode,
        isBackendActive,
        setDevMode,
        setDevTrialDuration,
        setDevEdition,
        refreshLicense,
        snapshot,
        accountEmail: snapshot?.email || null,
        lifecycleState,
        plan,
        trialPlan,
        isTrialPlanResolved,
        requiresTrialPlanSelection,
        billingCycle,
        priceInr: snapshot?.priceInr ?? null,
        licenseKeyMasked: snapshot?.licenseKeyMasked ?? null,
        entitlements: effectiveEntitlements,
        hasEntitlement,
        beacon,
        offlineFallback,
        offlineValidation,
        licenseError,
        activateLicense,
        transferLicenseToThisDevice,
        selectTrialPlan,
        switchTrialPlan
      }}
    >
      {children}
    </LicenseContext.Provider>
  );
};

export const useLicense = () => {
  const context = useContext(LicenseContext);
  if (context === undefined) {
    throw new Error('useLicense must be used within a LicenseProvider');
  }
  return context;
};
