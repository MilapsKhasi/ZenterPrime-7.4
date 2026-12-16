import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, LogOut, ShieldCheck, Check } from 'lucide-react';
import { supabase, realSupabase, readPersistedSupabaseSession } from '../lib/supabase';
import { performAppSignOut } from '../lib/deviceAuth';
import { isBuiltinDeveloperEmail, isDeveloperFlagEnabled } from '../lib/licensing';
import { applyEditionTheme } from '../utils/themeHelper';
import { HeaderBrandMark } from './DesktopWindowControls';
import {
  clearSessionLicenseReceipt,
  downloadLicenseReceiptFile,
  readSessionLicenseKeyForReceipt,
  type LaunchLicenseReceiptData
} from '../lib/licenseReceipt';

interface LaunchLockGateProps {
  children: React.ReactNode;
}

interface LaunchLockPayload {
  isLocked: boolean;
  isDeveloper: boolean;
  serverNow: string;
  unlockAt: string;
  remainingMs: number;
  account: {
    userId: string;
    email: string;
  };
  license: {
    id: string | null;
    email: string;
    businessName: string | null;
    plan: string | null;
    billingPeriod: string | null;
    status: string | null;
    activatedAt: string | null;
    expiresAt: string | null;
    createdAt: string | null;
    plainLicenseKey: string | null;
  };
}

interface PersistedLaunchState {
  userId: string;
  email: string;
  targetUnlockMs: number;
  lockData: LaunchLockPayload;
}

type LaunchPhase = 'counting' | 'cinematic' | 'exiting' | 'unlocked';

const LAUNCH_UNLOCK_AT_IST = '2026-12-31T00:00:00+05:30';
const LAUNCH_UNLOCK_AT_MS = Date.parse(LAUNCH_UNLOCK_AT_IST);

// Production schedule: countdown to 31 December 2026, 00:00:00 IST (synced with Supabase timestamptz)
const LAUNCH_PREVIEW_LAST_10_SECONDS = false;
const LAUNCH_PREVIEW_DURATION_MS = 10_000;

// Starts with `zenter_` so sign-out automatically clears persisted countdown state
const PERSISTED_LAUNCH_STATE_KEY = 'zenter_launch_lock_state_v2';
const LEGACY_LAUNCH_STATE_KEY = 'zenter_launch_lock_state_v1';

// Cinematic sequence timing (matches CSS keyframes in /index.css)
const CINEMATIC_FADE_OUT_AT_MS = 4850;
const CINEMATIC_NAVIGATE_LOGIN_AT_MS = 5480;

const SPEED_RAY_ANGLES = [
  0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165,
  180, 195, 210, 225, 240, 255, 270, 285, 300, 315, 330, 345
];

function readPersistedLaunchState(expectedUserId?: string | null): PersistedLaunchState | null {
  if (typeof window === 'undefined') return null;
  try {
    localStorage.removeItem(LEGACY_LAUNCH_STATE_KEY);
    const raw = localStorage.getItem(PERSISTED_LAUNCH_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedLaunchState;
    if (!parsed || typeof parsed.targetUnlockMs !== 'number' || !parsed.lockData) return null;
    if (expectedUserId && parsed.userId && parsed.userId !== expectedUserId) return null;
    if (!LAUNCH_PREVIEW_LAST_10_SECONDS && parsed.lockData.unlockAt !== LAUNCH_UNLOCK_AT_IST) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedLaunchState(state: PersistedLaunchState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PERSISTED_LAUNCH_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function clearPersistedLaunchState(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PERSISTED_LAUNCH_STATE_KEY);
    localStorage.removeItem(LEGACY_LAUNCH_STATE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function createInitialLaunchPayload(userId: string, email: string, isDeveloper: boolean, remainingMs: number): LaunchLockPayload {
  return {
    isLocked: isDeveloper ? false : remainingMs > 0 || LAUNCH_PREVIEW_LAST_10_SECONDS,
    isDeveloper,
    serverNow: new Date().toISOString(),
    unlockAt: LAUNCH_UNLOCK_AT_IST,
    remainingMs: isDeveloper ? 0 : remainingMs,
    account: {
      userId,
      email
    },
    license: {
      id: null,
      email,
      businessName: null,
      plan: isDeveloper ? 'professional' : 'standard',
      billingPeriod: isDeveloper ? 'lifetime' : 'monthly',
      status: 'active',
      activatedAt: null,
      expiresAt: null,
      createdAt: null,
      plainLicenseKey: null
    }
  };
}

function resolveInitialSnapshot(): {
  phase: LaunchPhase;
  lockData: LaunchLockPayload;
  targetUnlockMs: number;
  remainingMs: number;
} {
  const persistedSession = readPersistedSupabaseSession();
  const userId = String(persistedSession?.user?.id || '');
  const email = String(persistedSession?.user?.email || '').trim().toLowerCase();

  // Built-in developer emails bypass immediately with zero flicker
  if (isBuiltinDeveloperEmail(email)) {
    const devPayload = createInitialLaunchPayload(userId, email, true, 0);
    return {
      phase: 'unlocked',
      lockData: devPayload,
      targetUnlockMs: Date.now(),
      remainingMs: 0
    };
  }

  // Restore exact persisted countdown across reloads, tab switches, or tab reopens
  const saved = readPersistedLaunchState(userId || null);
  if (saved) {
    if (saved.lockData.isDeveloper || !saved.lockData.isLocked) {
      return {
        phase: 'unlocked',
        lockData: saved.lockData,
        targetUnlockMs: saved.targetUnlockMs,
        remainingMs: 0
      };
    }

    const remaining = Math.max(0, saved.targetUnlockMs - Date.now());
    return {
      phase: remaining === 0 && LAUNCH_PREVIEW_LAST_10_SECONDS ? 'cinematic' : 'counting',
      lockData: saved.lockData,
      targetUnlockMs: saved.targetUnlockMs,
      remainingMs: remaining
    };
  }

  // First render on a fresh login: start countdown immediately without any loading screen
  const initialDuration = LAUNCH_PREVIEW_LAST_10_SECONDS
    ? LAUNCH_PREVIEW_DURATION_MS
    : Math.max(0, LAUNCH_UNLOCK_AT_MS - Date.now());
  const targetUnlockMs = Date.now() + initialDuration;
  const initialPayload = createInitialLaunchPayload(userId, email, false, initialDuration);

  if (userId) {
    writePersistedLaunchState({
      userId,
      email,
      targetUnlockMs,
      lockData: initialPayload
    });
  }

  return {
    phase: initialDuration === 0 ? 'unlocked' : 'counting',
    lockData: initialPayload,
    targetUnlockMs,
    remainingMs: initialDuration
  };
}

function splitRemainingTime(ms: number) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { days, hours, minutes, seconds };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatPlanDisplay(plan?: string | null, billing?: string | null): string {
  const p = String(plan || '').trim().toLowerCase();
  const b = String(billing || '').trim().toLowerCase();
  const planName =
    p === 'professional' || p === 'advanced' || p === 'pro'
      ? 'Professional'
      : p === 'trial'
      ? '14-Day Free Trial'
      : p === 'standard'
      ? 'Standard'
      : p
      ? p.charAt(0).toUpperCase() + p.slice(1)
      : 'Standard';

  if (p === 'trial' || b === 'trial') return '14-Day Free Trial';
  const billingName =
    b === 'yearly' || b === 'annual'
      ? 'Yearly'
      : b === 'lifetime'
      ? 'Lifetime'
      : b === 'monthly'
      ? 'Monthly'
      : '';
  return billingName ? `${planName} · ${billingName}` : planName;
}

function formatStatusDisplay(status?: string | null): string {
  const s = String(status || '').trim().toLowerCase();
  if (!s || s === 'active' || s.startsWith('active_')) return 'Active';
  if (s === 'pending_activation') return 'Pending Activation';
  if (s === 'trial') return 'Trial Active';
  return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDateDisplay(iso?: string | null, billing?: string | null): string {
  if (String(billing || '').trim().toLowerCase() === 'lifetime') return 'Lifetime';
  if (!iso) return 'Active';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(parsed));
  } catch {
    return new Date(parsed).toLocaleDateString();
  }
}

export const LaunchLockGate: React.FC<LaunchLockGateProps> = ({ children }) => {
  const navigate = useNavigate();
  const initialSnapshotRef = useRef<ReturnType<typeof resolveInitialSnapshot> | null>(null);
  if (!initialSnapshotRef.current) {
    initialSnapshotRef.current = resolveInitialSnapshot();
  }

  const [lockData, setLockData] = useState<LaunchLockPayload>(() => initialSnapshotRef.current!.lockData);
  const [liveRemainingMs, setLiveRemainingMs] = useState<number>(() => initialSnapshotRef.current!.remainingMs);
  const [launchPhase, setLaunchPhase] = useState<LaunchPhase>(() => initialSnapshotRef.current!.phase);
  const [downloadedFileName, setDownloadedFileName] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const targetUnlockMsRef = useRef<number>(initialSnapshotRef.current.targetUnlockMs);
  const recheckingZeroRef = useRef(false);
  const cinematicStartedRef = useRef(false);
  const cinematicTimersRef = useRef<number[]>([]);

  const startCinematicLaunchSequence = useCallback(() => {
    if (cinematicStartedRef.current) return;
    cinematicStartedRef.current = true;
    setLaunchPhase('cinematic');

    const fadeTimer = window.setTimeout(() => {
      setLaunchPhase('exiting');
    }, CINEMATIC_FADE_OUT_AT_MS);

    const loginNavTimer = window.setTimeout(() => {
      clearPersistedLaunchState();
      applyEditionTheme('standard');
      navigate('/login', { replace: true });
    }, CINEMATIC_NAVIGATE_LOGIN_AT_MS);

    cinematicTimersRef.current.push(fadeTimer, loginNavTimer);
  }, [navigate]);

  // Sync app-wide primary theme to Standard (#4338ca), Professional (#2563eb), or Developer (#1946ba)
  useEffect(() => {
    if (lockData.isDeveloper) {
      applyEditionTheme('developer', { isDeveloper: true });
    } else if (lockData.license.plan) {
      applyEditionTheme(lockData.license.plan);
    }
  }, [lockData.isDeveloper, lockData.license.plan]);

  // If persisted timer already hit 00 before mount/reopen, run the cinematic launch intro immediately
  useEffect(() => {
    if (initialSnapshotRef.current?.phase === 'cinematic') {
      startCinematicLaunchSequence();
    }
    return () => {
      cinematicTimersRef.current.forEach((id) => window.clearTimeout(id));
      cinematicTimersRef.current = [];
    };
  }, [startCinematicLaunchSequence]);

  const buildReceiptPayload = useCallback((data: LaunchLockPayload): LaunchLicenseReceiptData => {
    const stashed = readSessionLicenseKeyForReceipt(data.account.userId, data.license.email || data.account.email);
    const plainKey = stashed.plainLicenseKey || data.license.plainLicenseKey || null;

    return {
      email: data.license.email || data.account.email,
      businessName: data.license.businessName,
      licenseId: data.license.id,
      plan: data.license.plan,
      billingPeriod: data.license.billingPeriod,
      status: data.license.status,
      activatedAt: data.license.activatedAt,
      expiresAt: data.license.expiresAt,
      createdAt: data.license.createdAt,
      plainLicenseKey: plainKey,
      serverNow: data.serverNow,
      unlockAt: data.unlockAt
    };
  }, []);

  const applyResolvedStatus = useCallback(
    (nextPayload: LaunchLockPayload, isZeroRecheck: boolean) => {
      const uid = nextPayload.account.userId;
      const mail = nextPayload.account.email;

      if (nextPayload.isDeveloper) {
        setLockData(nextPayload);
        setLaunchPhase('unlocked');
        if (uid) {
          writePersistedLaunchState({
            userId: uid,
            email: mail,
            targetUnlockMs: Date.now(),
            lockData: nextPayload
          });
        }
        return;
      }

      if (!nextPayload.isLocked) {
        setLockData(nextPayload);
        if (isZeroRecheck) {
          startCinematicLaunchSequence();
        } else {
          clearPersistedLaunchState();
          setLaunchPhase('unlocked');
        }
        return;
      }

      // Preserve existing countdown target in preview mode so reloads / background syncs never reset the 10s timer
      const existingSaved = readPersistedLaunchState(uid || null);
      let resolvedTargetMs = targetUnlockMsRef.current;

      if (LAUNCH_PREVIEW_LAST_10_SECONDS) {
        if (existingSaved && existingSaved.userId === uid) {
          resolvedTargetMs = existingSaved.targetUnlockMs;
        } else if (!resolvedTargetMs || resolvedTargetMs <= Date.now()) {
          resolvedTargetMs = Date.now() + LAUNCH_PREVIEW_DURATION_MS;
        }
      } else {
        resolvedTargetMs = Date.now() + Math.max(0, nextPayload.remainingMs);
      }

      targetUnlockMsRef.current = resolvedTargetMs;
      const syncedRemaining = Math.max(0, resolvedTargetMs - Date.now());

      const enrichedPayload: LaunchLockPayload = {
        ...nextPayload,
        remainingMs: syncedRemaining
      };

      setLockData(enrichedPayload);
      setLiveRemainingMs(syncedRemaining);

      if (uid) {
        writePersistedLaunchState({
          userId: uid,
          email: mail,
          targetUnlockMs: resolvedTargetMs,
          lockData: enrichedPayload
        });
      }

      if (syncedRemaining === 0 && !cinematicStartedRef.current) {
        startCinematicLaunchSequence();
      }
    },
    [startCinematicLaunchSequence]
  );

  const fetchLaunchStatus = useCallback(
    async (isZeroRecheck = false) => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData?.session;
        const accessToken = session?.access_token;
        const fallbackUserId = session?.user?.id || '';
        const fallbackEmail = (session?.user?.email || '').trim().toLowerCase();

        if (accessToken) {
          try {
            const response = await fetch('/api/launch-lock/status', {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json'
              },
              cache: 'no-store'
            });

            if (response.ok) {
              const json = await response.json();
              if (json?.success) {
                const isDev = Boolean(json.isDeveloper) || isBuiltinDeveloperEmail(json.account?.email || fallbackEmail);
                const serverLocked = isDev ? false : Boolean(json.isLocked);
                const serverRemaining = isDev ? 0 : Math.max(0, Number(json.remainingMs ?? 0));

                const nextPayload: LaunchLockPayload = {
                  isLocked: serverLocked,
                  isDeveloper: isDev,
                  serverNow: String(json.serverNow || new Date().toISOString()),
                  unlockAt: String(json.unlockAt || LAUNCH_UNLOCK_AT_IST),
                  remainingMs: serverRemaining,
                  account: {
                    userId: String(json.account?.userId || fallbackUserId),
                    email: String(json.account?.email || fallbackEmail)
                  },
                  license: {
                    id: json.license?.id ? String(json.license.id) : null,
                    email: String(json.license?.email || json.account?.email || fallbackEmail),
                    businessName: json.license?.businessName ? String(json.license.businessName) : null,
                    plan: json.license?.plan ? String(json.license.plan) : null,
                    billingPeriod: json.license?.billingPeriod ? String(json.license.billingPeriod) : null,
                    status: json.license?.status ? String(json.license.status) : null,
                    activatedAt: json.license?.activatedAt ? String(json.license.activatedAt) : null,
                    expiresAt: json.license?.expiresAt ? String(json.license.expiresAt) : null,
                    createdAt: json.license?.createdAt ? String(json.license.createdAt) : null,
                    plainLicenseKey: json.license?.plainLicenseKey ? String(json.license.plainLicenseKey) : null
                  }
                };

                applyResolvedStatus(nextPayload, isZeroRecheck);
                return;
              }
            }
          } catch {
            // Fall through to direct Supabase RPC / profile fallback
          }
        }

        // Direct Supabase fallback: check developer status in DB + Supabase timestamptz
        let isDevFallback = isBuiltinDeveloperEmail(fallbackEmail);
        if (!isDevFallback && fallbackUserId) {
          try {
            const { data: rpcInfo } = await realSupabase.rpc('get_my_launch_license_info');
            if (rpcInfo && isDeveloperFlagEnabled(rpcInfo.isDeveloper)) {
              isDevFallback = true;
            }
          } catch {}
        }
        if (!isDevFallback && fallbackUserId) {
          try {
            const [{ data: profRow }, { data: usrRow }] = await Promise.all([
              supabase.from('profiles').select('is_developer, license_type').eq('id', fallbackUserId).maybeSingle(),
              supabase.from('users').select('*').eq('id', fallbackUserId).maybeSingle()
            ]);
            if (
              isDeveloperFlagEnabled(profRow?.is_developer) ||
              String(profRow?.license_type || '').trim().toLowerCase() === 'developer' ||
              isDeveloperFlagEnabled(usrRow?.is_developer) ||
              String(usrRow?.role || '').trim().toLowerCase() === 'developer'
            ) {
              isDevFallback = true;
            }
          } catch {}
        }

        let serverNowIso = new Date().toISOString();
        let serverRemaining = isDevFallback ? 0 : Math.max(0, LAUNCH_UNLOCK_AT_MS - Date.now());
        let isLocked = isDevFallback ? false : Date.now() < LAUNCH_UNLOCK_AT_MS;

        if (!isDevFallback) {
          try {
            const { data: rpcClock, error: rpcClockErr } = await realSupabase.rpc('get_launch_lock_status');
            if (!rpcClockErr && rpcClock && typeof rpcClock === 'object' && rpcClock.server_now) {
              const parsedNow = Date.parse(String(rpcClock.server_now));
              if (!Number.isNaN(parsedNow)) {
                serverNowIso = new Date(parsedNow).toISOString();
                serverRemaining = Math.max(0, LAUNCH_UNLOCK_AT_MS - parsedNow);
                isLocked = parsedNow < LAUNCH_UNLOCK_AT_MS;
              }
            }
          } catch {
            // Keep fail-closed fallback
          }
        }

        const fallbackPayload: LaunchLockPayload = {
          isLocked,
          isDeveloper: isDevFallback,
          serverNow: serverNowIso,
          unlockAt: LAUNCH_UNLOCK_AT_IST,
          remainingMs: serverRemaining,
          account: {
            userId: fallbackUserId,
            email: fallbackEmail
          },
          license: {
            id: null,
            email: fallbackEmail,
            businessName: null,
            plan: isDevFallback ? 'professional' : 'standard',
            billingPeriod: isDevFallback ? 'lifetime' : 'monthly',
            status: 'active',
            activatedAt: null,
            expiresAt: null,
            createdAt: null,
            plainLicenseKey: null
          }
        };

        applyResolvedStatus(fallbackPayload, isZeroRecheck);
      } finally {
        recheckingZeroRef.current = false;
      }
    },
    [applyResolvedStatus]
  );

  // Silent background sync on mount (never flashes a loading overlay)
  useEffect(() => {
    void fetchLaunchStatus(false);
  }, [fetchLaunchStatus]);

  // Wall-clock precision countdown: stays completely continuous across tab switches, reloads, and reopens
  useEffect(() => {
    if (!lockData.isLocked || lockData.isDeveloper || launchPhase !== 'counting') return;

    const tick = () => {
      const nextRemaining = Math.max(0, targetUnlockMsRef.current - Date.now());
      setLiveRemainingMs(nextRemaining);

      if (nextRemaining === 0) {
        if (LAUNCH_PREVIEW_LAST_10_SECONDS) {
          startCinematicLaunchSequence();
        } else if (!recheckingZeroRef.current) {
          recheckingZeroRef.current = true;
          void fetchLaunchStatus(true);
        }
      }
    };

    tick();
    const timer = window.setInterval(tick, 80);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [lockData.isLocked, lockData.isDeveloper, launchPhase, fetchLaunchStatus, startCinematicLaunchSequence]);

  const handleManualDownload = () => {
    const fileName = downloadLicenseReceiptFile(buildReceiptPayload(lockData));
    setDownloadedFileName(fileName);
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    clearPersistedLaunchState();
    clearSessionLicenseReceipt();
    await performAppSignOut();
  };

  // Developer accounts or unlocked production state bypass cleanly
  if (launchPhase === 'unlocked' || lockData.isDeveloper) {
    return <>{children}</>;
  }

  // Cinematic 5-Act Launch Sequence when countdown hits 00:
  // 1. Zoom in to speed -> 2. Gate opens first -> 3. Rays emerge from middle & grow up slowly ->
  // 4. ZenterPrime logo & text appear -> 5. Fade directly into Login panel
  if (launchPhase === 'cinematic' || launchPhase === 'exiting') {
    const isExiting = launchPhase === 'exiting';
    return (
      <div className="fixed inset-0 z-[9999] bg-[#F0F2F6] dark:bg-[#0B0F19]">
        <div
          role="status"
          aria-live="polite"
          aria-label="ZenterPrime launch sequence"
          className={`zp-launch-overlay fixed inset-0 overflow-hidden bg-[#04060E] select-none flex items-center justify-center ${
            isExiting ? 'zp-launch-exiting pointer-events-none' : ''
          }`}
        >
        {/* Camera container for smooth zoom-in acceleration */}
        <div className="zp-launch-camera relative w-full h-full flex items-center justify-center overflow-hidden">
          {/* Deep architectural chamber backdrop revealed behind the opening gate */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                'radial-gradient(ellipse 74% 64% at 50% 48%, rgba(49, 46, 129, 0.34) 0%, rgba(15, 23, 42, 0.78) 48%, #04060E 100%)'
            }}
          />

          {/* Act 3: Soft diffused ambient gradient light expanding gently from the center (no hard torch rays) */}
          <div
            className="zp-launch-soft-rise absolute left-1/2 top-1/2 w-[92vw] max-w-[1040px] h-[68vh] max-h-[680px] rounded-full pointer-events-none"
            style={{
              background:
                'radial-gradient(ellipse 68% 58% at 50% 50%, rgba(199, 210, 254, 0.24) 0%, rgba(99, 102, 241, 0.16) 36%, rgba(67, 56, 202, 0.06) 66%, rgba(4, 6, 14, 0) 84%)',
              filter: 'blur(48px)'
            }}
          />

          {/* Soft centered radiance cradling the ZenterPrime logo & wordmark */}
          <div
            className="zp-launch-halo absolute left-1/2 top-1/2 w-[480px] h-[480px] sm:w-[640px] sm:h-[640px] rounded-full pointer-events-none"
            style={{
              background:
                'radial-gradient(circle, rgba(224, 231, 255, 0.22) 0%, rgba(129, 140, 248, 0.14) 38%, rgba(67, 56, 202, 0.05) 64%, rgba(4, 6, 14, 0) 80%)',
              filter: 'blur(36px)'
            }}
          />

          {/* Act 2: Monumental Architectural Vault Gate — parts smoothly left & right first */}
          <div className="absolute inset-0 z-20 flex pointer-events-none">
            {/* Left Gate Door */}
            <div
              className="zp-launch-gate-left relative w-1/2 h-full border-r border-indigo-200/25 overflow-hidden"
              style={{
                background:
                  'linear-gradient(135deg, #060913 0%, #0B1121 55%, #11182E 100%)',
                boxShadow: 'inset -18px 0 40px rgba(0, 0, 0, 0.65)'
              }}
            >
              {/* Recessed architectural panel lines */}
              <div className="absolute inset-y-[12%] right-8 left-[14%] border border-slate-700/25" />
              <div className="absolute top-1/2 right-0 -translate-y-1/2 w-12 h-[1px] bg-indigo-300/30" />
            </div>

            {/* Right Gate Door */}
            <div
              className="zp-launch-gate-right relative w-1/2 h-full border-l border-indigo-200/25 overflow-hidden"
              style={{
                background:
                  'linear-gradient(225deg, #060913 0%, #0B1121 55%, #11182E 100%)',
                boxShadow: 'inset 18px 0 40px rgba(0, 0, 0, 0.65)'
              }}
            >
              {/* Recessed architectural panel lines */}
              <div className="absolute inset-y-[12%] left-8 right-[14%] border border-slate-700/25" />
              <div className="absolute top-1/2 left-0 -translate-y-1/2 w-12 h-[1px] bg-indigo-300/30" />
            </div>

            {/* Igniting center vertical light seam between the parting gates */}
            <div
              className="zp-launch-seam-beam absolute left-1/2 top-0 bottom-0 -translate-x-1/2 w-[3px]"
              style={{
                background:
                  'linear-gradient(to bottom, rgba(99, 102, 241, 0) 0%, rgba(165, 180, 252, 0.9) 22%, #FFFFFF 50%, rgba(165, 180, 252, 0.9) 78%, rgba(99, 102, 241, 0) 100%)',
                boxShadow: '0 0 28px 6px rgba(129, 140, 248, 0.75)'
              }}
            />
          </div>

          {/* Act 1: Kinetic Zoom-in Speed Streaks & Focus Ring */}
          <div className="zp-launch-speed-streaks absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
            <svg
              viewBox="0 0 800 800"
              className="w-[140vmax] h-[140vmax]"
              fill="none"
              aria-hidden="true"
            >
              {SPEED_RAY_ANGLES.map((angle) => (
                <line
                  key={angle}
                  x1="400"
                  y1="400"
                  x2="400"
                  y2="24"
                  stroke="url(#zpSpeedGrad)"
                  strokeWidth={angle % 45 === 0 ? '1.6' : '0.9'}
                  strokeLinecap="round"
                  transform={`rotate(${angle} 400 400)`}
                />
              ))}
              <defs>
                <linearGradient id="zpSpeedGrad" x1="400" y1="400" x2="400" y2="24" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#818CF8" stopOpacity="0" />
                  <stop offset="32%" stopColor="#A5B4FC" stopOpacity="0.12" />
                  <stop offset="72%" stopColor="#E0E7FF" stopOpacity="0.6" />
                  <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
                </linearGradient>
              </defs>
            </svg>
          </div>
          <div className="zp-launch-speed-ring absolute z-30 w-[260px] h-[260px] rounded-full border border-indigo-200/35 pointer-events-none" />

          {/* Act 4: ZenterPrime Logo & Brand Text Reveal */}
          <div className="relative z-40 flex flex-col items-center text-center px-6">
            <div
              className="zp-launch-logo-wrap w-20 h-20 sm:w-24 sm:h-24 rounded-[20px] bg-primary flex items-center justify-center border border-indigo-300/35"
              style={{
                boxShadow:
                  '0 0 0 1px rgba(255, 255, 255, 0.14), 0 20px 60px rgba(67, 56, 202, 0.65), 0 0 42px rgba(129, 140, 248, 0.45)'
              }}
            >
              <svg
                width="44"
                height="44"
                viewBox="0 0 28 28"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path
                  className="zp-launch-z-path"
                  d="M7.5 8H20.5L8 20H20.5"
                  stroke="#FFFFFF"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            <h1 className="zp-launch-title mt-7 text-4xl sm:text-5xl font-semibold text-white leading-tight">
              ZenterPrime
            </h1>

            <div className="zp-launch-subtitle mt-3.5 flex flex-col items-center gap-2.5">
              <div className="w-12 h-[1px] bg-indigo-300/50" />
              <p className="text-sm sm:text-base font-normal text-indigo-100/80 tracking-[0.04em]">
                Your Digital Finance Desk
              </p>
            </div>
          </div>
        </div>
        </div>
      </div>
    );
  }

  const { days, hours, minutes, seconds } = splitRemainingTime(liveRemainingMs);
  const displayEmail = lockData.license.email || lockData.account.email || 'Authenticated Account';
  const displayPlan = formatPlanDisplay(lockData.license.plan, lockData.license.billingPeriod);
  const displayStatus = formatStatusDisplay(lockData.license.status);
  const displayValidity = formatDateDisplay(lockData.license.expiresAt, lockData.license.billingPeriod);
  const progressRatio = LAUNCH_PREVIEW_LAST_10_SECONDS
    ? Math.min(1, Math.max(0, 1 - liveRemainingMs / LAUNCH_PREVIEW_DURATION_MS))
    : null;

  return (
    <div className="min-h-screen w-full bg-[#F7F8FC] dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="w-full px-6 py-4 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-[#F7F8FC] dark:bg-slate-950">
        <HeaderBrandMark />
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[12px] overflow-hidden">
          {/* Header Section */}
          <div className="px-6 sm:px-10 pt-8 sm:pt-10 pb-6">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-3">
              <span>Scheduled Launch</span>
              <span aria-hidden="true">·</span>
              <span>31 December 2026, 00:00 IST</span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
              Application access opens on 31 December
            </h1>

            <p className="mt-3 text-sm sm:text-[15px] leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
              ZenterPrime cannot be accessed until 31 December 2026 at 00:00 IST. Your license is safe and linked to your account.
            </p>
          </div>

          {/* Live Countdown Section */}
          <div className="relative px-6 sm:px-10 py-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
            <div className="grid grid-cols-4 divide-x divide-slate-200 dark:divide-slate-800">
              <div className="pr-3 sm:pr-5">
                <div className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white">
                  {pad2(days)}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">Days</div>
              </div>
              <div className="px-3 sm:px-5">
                <div className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white">
                  {pad2(hours)}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">Hours</div>
              </div>
              <div className="px-3 sm:px-5">
                <div className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white">
                  {pad2(minutes)}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">Minutes</div>
              </div>
              <div className="pl-3 sm:pl-5">
                <div className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-tight text-primary dark:text-[var(--primary-on-dark)]">
                  {pad2(seconds)}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">Seconds</div>
              </div>
            </div>

            {progressRatio !== null && (
              <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-slate-200/70 dark:bg-slate-800 overflow-hidden">
                <div
                  className="zp-launch-countdown-bar h-full w-full bg-primary origin-left"
                  style={{ transform: `scaleX(${progressRatio})` }}
                />
              </div>
            )}
          </div>

          {/* License & Account Summary */}
          <div className="px-6 sm:px-10 py-6 border-t border-slate-100 dark:border-slate-800">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-4 gap-x-8 text-sm">
              <div className="min-w-0">
                <p className="text-xs text-slate-500 dark:text-slate-400">Licensed Account</p>
                <p className="mt-1 font-medium text-slate-900 dark:text-white truncate">{displayEmail}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-slate-500 dark:text-slate-400">Plan &amp; Billing</p>
                <p className="mt-1 font-medium text-slate-900 dark:text-white truncate">{displayPlan}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-slate-500 dark:text-slate-400">License Status</p>
                <p className="mt-1 font-medium text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>{displayStatus} · Protected</span>
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-slate-500 dark:text-slate-400">Valid Until</p>
                <p className="mt-1 font-medium text-slate-900 dark:text-white tabular-nums">{displayValidity}</p>
              </div>
            </div>
          </div>

          {/* Receipt Download & Footer Action */}
          <div className="px-6 sm:px-10 py-6 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {downloadedFileName ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>Saved {downloadedFileName}</span>
                </span>
              ) : (
                <span>Download a copy of your license details and key for safekeeping.</span>
              )}
            </div>

            <button
              type="button"
              onClick={handleManualDownload}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-primary hover:bg-primary-dark text-white text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Download License Info (.txt)</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
