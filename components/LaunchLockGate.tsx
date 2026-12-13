import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, LogOut, ShieldCheck, Check, Loader2 } from 'lucide-react';
import { supabase, realSupabase } from '../lib/supabase';
import { performAppSignOut } from '../lib/deviceAuth';
import { isBuiltinDeveloperEmail, isDeveloperFlagEnabled } from '../lib/licensing';
import { HeaderBrandMark } from './DesktopWindowControls';
import {
  clearSessionLicenseReceipt,
  downloadLicenseReceiptFile,
  markSessionReceiptAutoDownloaded,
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

const LAUNCH_UNLOCK_AT_IST = '2026-12-31T00:00:00+05:30';
const LAUNCH_UNLOCK_AT_MS = Date.parse(LAUNCH_UNLOCK_AT_IST);

function splitRemainingTime(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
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
  const [loading, setLoading] = useState(true);
  const [lockData, setLockData] = useState<LaunchLockPayload | null>(null);
  const [liveRemainingMs, setLiveRemainingMs] = useState<number>(() =>
    Math.max(0, LAUNCH_UNLOCK_AT_MS - Date.now())
  );
  const [downloadedFileName, setDownloadedFileName] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const anchorRef = useRef<{ remainingMs: number; perfNow: number } | null>(null);
  const recheckingZeroRef = useRef(false);
  const autoDownloadTriggeredRef = useRef(false);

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

  const fetchLaunchStatus = useCallback(async () => {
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
              const remaining = isDev ? 0 : Math.max(0, Number(json.remainingMs ?? 0));
              const nextPayload: LaunchLockPayload = {
                isLocked: isDev ? false : Boolean(json.isLocked),
                isDeveloper: isDev,
                serverNow: String(json.serverNow || new Date().toISOString()),
                unlockAt: String(json.unlockAt || LAUNCH_UNLOCK_AT_IST),
                remainingMs: remaining,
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

              anchorRef.current = { remainingMs: remaining, perfNow: performance.now() };
              setLiveRemainingMs(remaining);
              setLockData(nextPayload);
              setLoading(false);
              recheckingZeroRef.current = false;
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
      let remaining = isDevFallback ? 0 : Math.max(0, LAUNCH_UNLOCK_AT_MS - Date.now());
      let isLocked = isDevFallback ? false : Date.now() < LAUNCH_UNLOCK_AT_MS;

      if (!isDevFallback) {
        try {
          const { data: rpcClock, error: rpcClockErr } = await realSupabase.rpc('get_launch_lock_status');
          if (!rpcClockErr && rpcClock && typeof rpcClock === 'object' && rpcClock.server_now) {
            const parsedNow = Date.parse(String(rpcClock.server_now));
            if (!Number.isNaN(parsedNow)) {
              serverNowIso = new Date(parsedNow).toISOString();
              remaining = Math.max(0, LAUNCH_UNLOCK_AT_MS - parsedNow);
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
        remainingMs: remaining,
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

      anchorRef.current = { remainingMs: remaining, perfNow: performance.now() };
      setLiveRemainingMs(remaining);
      setLockData(fallbackPayload);
    } finally {
      setLoading(false);
      recheckingZeroRef.current = false;
    }
  }, []);

  useEffect(() => {
    void fetchLaunchStatus();
  }, [fetchLaunchStatus]);

  // Smooth per-second countdown driven strictly by monotonic elapsed time since Supabase timestamptz sync
  useEffect(() => {
    if (!lockData?.isLocked) return;

    const timer = window.setInterval(() => {
      if (!anchorRef.current) return;
      const elapsed = Math.max(0, performance.now() - anchorRef.current.perfNow);
      const nextRemaining = Math.max(0, anchorRef.current.remainingMs - elapsed);
      setLiveRemainingMs(nextRemaining);

      if (nextRemaining === 0 && !recheckingZeroRef.current) {
        recheckingZeroRef.current = true;
        void fetchLaunchStatus();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [lockData?.isLocked, fetchLaunchStatus]);

  // One-shot automatic .txt license receipt download immediately after fresh login (only when launch-locked)
  useEffect(() => {
    if (loading || !lockData || !lockData.isLocked || lockData.isDeveloper || autoDownloadTriggeredRef.current) return;

    const stashed = readSessionLicenseKeyForReceipt(
      lockData.account.userId,
      lockData.license.email || lockData.account.email
    );

    if (stashed.shouldAutoDownload) {
      autoDownloadTriggeredRef.current = true;
      markSessionReceiptAutoDownloaded();
      const fileName = downloadLicenseReceiptFile(buildReceiptPayload(lockData));
      setDownloadedFileName(fileName);
    }
  }, [loading, lockData, buildReceiptPayload]);

  const handleManualDownload = () => {
    if (!lockData) return;
    const fileName = downloadLicenseReceiptFile(buildReceiptPayload(lockData));
    setDownloadedFileName(fileName);
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    clearSessionLicenseReceipt();
    await performAppSignOut();
  };

  if (loading) {
    return (
      <div className="min-h-screen w-full bg-[#F7F8FC] dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
          <Loader2 className="w-4 h-4 animate-spin text-[#1865E8]" />
          <span>Checking launch schedule...</span>
        </div>
      </div>
    );
  }

  // Developer accounts bypass launch lock directly; other accounts unlock once Supabase time >= 31 Dec 2026 00:00 IST
  if (lockData && (lockData.isDeveloper || !lockData.isLocked)) {
    return <>{children}</>;
  }

  const { days, hours, minutes, seconds } = splitRemainingTime(liveRemainingMs);
  const displayEmail = lockData?.license.email || lockData?.account.email || 'Authenticated Account';
  const displayPlan = formatPlanDisplay(lockData?.license.plan, lockData?.license.billingPeriod);
  const displayStatus = formatStatusDisplay(lockData?.license.status);
  const displayValidity = formatDateDisplay(lockData?.license.expiresAt, lockData?.license.billingPeriod);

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

          {/* Live Countdown Section (Synced with Supabase timestamptz) */}
          <div className="px-6 sm:px-10 py-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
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
                <div className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-tight text-[#1865E8] dark:text-blue-400">
                  {pad2(seconds)}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">Seconds</div>
              </div>
            </div>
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
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#1865E8] hover:bg-[#1357CE] text-white text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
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
