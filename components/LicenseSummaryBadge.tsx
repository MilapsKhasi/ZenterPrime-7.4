import React, { useState, useEffect } from 'react';
import { Clock, ShieldCheck, Calendar, CheckCircle2, Zap, Sparkles, BadgeCheck, KeyRound, Loader2, AlertCircle, Monitor, WifiOff } from 'lucide-react';
import { useLicense } from '../context/LicenseContext';
import { getAuthUser } from '../lib/supabase';
import { formatLifecycleStateLabel, isActivePaidLifecycleState } from '../lib/licensing';
import Modal from './Modal';

export const LicenseSummaryBadge: React.FC = () => {
  const {
    createdAt,
    expiresAt,
    daysRemaining,
    isExpired,
    devMode,
    lifecycleState,
    plan,
    billingCycle,
    licenseKeyMasked,
    accountEmail,
    beacon,
    offlineFallback,
    activateLicense
  } = useLicense();

  const [isOpen, setIsOpen] = useState(false);
  const [userEmail, setUserEmail] = useState<string>('');
  const [keyInput, setKeyInput] = useState('');
  const [activating, setActivating] = useState(false);
  const [actError, setActError] = useState<string | null>(null);
  const [actSuccess, setActSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (accountEmail) {
      setUserEmail(accountEmail);
    } else {
      getAuthUser().then((u) => {
        if (u?.email) setUserEmail(u.email);
      });
    }
  }, [accountEmail]);

  if (devMode) {
    return null;
  }

  const formatDateTime = (dateStr: string | null) => {
    if (!dateStr) return 'N/A';
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch {
      return 'N/A';
    }
  };

  const isPaidActive = isActivePaidLifecycleState(lifecycleState);
  const isProf = plan === 'professional';
  const isLifetime = lifecycleState === 'active_lifetime' || billingCycle === 'lifetime';

  const planDisplayName =
    plan === 'professional'
      ? 'Professional'
      : plan === 'standard'
      ? 'Standard'
      : lifecycleState === 'trial'
      ? 'Free Trial'
      : 'No Plan';

  const getTagStatusText = () => {
    if (isLifetime) return 'Lifetime';
    if (isPaidActive) return billingCycle === 'yearly' ? 'Yearly Active' : 'Monthly Active';
    if (lifecycleState === 'trial') return `${daysRemaining}/14 Days Left`;
    return formatLifecycleStateLabel(lifecycleState);
  };

  const handleQuickActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    setActivating(true);
    setActError(null);
    setActSuccess(null);
    const res = await activateLicense(keyInput);
    if (res.success) {
      setActSuccess('License activated and linked to your account.');
      setKeyInput('');
    } else {
      setActError(res.error || 'Could not verify license key.');
    }
    setActivating(false);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={`flex items-center space-x-1.5 py-1 px-2.5 rounded-lg text-xs font-bold transition-all border cursor-pointer select-none ${
          isPaidActive
            ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 shadow-2xs'
            : isExpired
            ? 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900/60'
            : isProf
            ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 border-transparent hover:border-slate-200 dark:hover:border-slate-700'
            : 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 border-transparent hover:border-slate-200 dark:hover:border-slate-700'
        }`}
        title="Click to view account license details"
      >
        {isPaidActive ? (
          <BadgeCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        ) : isProf ? (
          <Zap className="w-3.5 h-3.5 shrink-0 text-blue-500 fill-blue-500/20" />
        ) : (
          <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-indigo-500" />
        )}
        <span className="font-bold tracking-tight flex items-center gap-1.5">
          <span>{planDisplayName}</span>
          <span className="opacity-50">•</span>
          <span>{getTagStatusText()}</span>
        </span>
      </button>

      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title="Account License Summary"
        maxWidth="max-w-md"
      >
        <div className="p-6 space-y-4 text-slate-800 dark:text-slate-100">
          <div
            className={`p-4 rounded-xl border flex items-center space-x-3.5 ${
              isPaidActive
                ? 'bg-emerald-50/90 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800'
                : isExpired
                ? 'bg-rose-50/80 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900/50'
                : 'bg-indigo-50/80 dark:bg-indigo-950/40 border-indigo-200/80 dark:border-indigo-900/50'
            }`}
          >
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-sm ${
                isPaidActive ? 'bg-emerald-600 text-white' : isExpired ? 'bg-rose-600 text-white' : 'bg-indigo-600 text-white'
              }`}
            >
              {isPaidActive ? <BadgeCheck className="w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center text-sm font-bold text-slate-900 dark:text-white">
                <span>ZenterPrime {planDisplayName}</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium truncate mt-0.5">
                {userEmail || 'Authenticated Account'}
              </p>
            </div>
          </div>

          {offlineFallback && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>Offline mode: showing verified account license snapshot within offline grace window.</span>
            </div>
          )}

          {lifecycleState === 'trial' && (
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-slate-800 dark:text-slate-200 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                  14-Day Account Trial
                </span>
                <span className="text-slate-700 dark:text-slate-300 font-mono font-bold">
                  {daysRemaining} / 14 Days Left
                </span>
              </div>
              <div className="w-full bg-slate-100 dark:bg-slate-800 h-2 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full bg-indigo-600 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(0, (daysRemaining / 14) * 100))}%` }}
                />
              </div>
            </div>
          )}

          <div className="bg-slate-50/50 dark:bg-slate-900/50 rounded-xl border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            <div className="flex items-center justify-between p-3">
              <span className="text-slate-600 dark:text-slate-300 font-medium flex items-center">
                <CheckCircle2 className="w-4 h-4 mr-2 text-slate-400 shrink-0" />
                License Status
              </span>
              <span className="font-bold text-slate-900 dark:text-white">
                {formatLifecycleStateLabel(lifecycleState)}
              </span>
            </div>

            {licenseKeyMasked && (
              <div className="flex items-center justify-between p-3">
                <span className="text-slate-600 dark:text-slate-300 font-medium flex items-center">
                  <KeyRound className="w-4 h-4 mr-2 text-slate-400 shrink-0" />
                  License Key
                </span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {licenseKeyMasked}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between p-3">
              <span className="text-slate-600 dark:text-slate-300 font-medium flex items-center">
                <Calendar className="w-4 h-4 mr-2 text-slate-400 shrink-0" />
                Started
              </span>
              <span className="font-semibold text-slate-900 dark:text-white font-mono">
                {formatDateTime(createdAt)}
              </span>
            </div>

            <div className="flex items-center justify-between p-3">
              <span className="text-slate-600 dark:text-slate-300 font-medium flex items-center">
                <Calendar className="w-4 h-4 mr-2 text-slate-400 shrink-0" />
                Valid Until
              </span>
              <span className="font-semibold text-slate-900 dark:text-white font-mono">
                {isLifetime ? 'Lifetime (No Expiry)' : formatDateTime(expiresAt)}
              </span>
            </div>

            {isPaidActive && (
              <div className="flex items-center justify-between p-3">
                <span className="text-slate-600 dark:text-slate-300 font-medium flex items-center">
                  <Monitor className="w-4 h-4 mr-2 text-slate-400 shrink-0" />
                  Windows PC Seats
                </span>
                <span className="font-semibold text-slate-900 dark:text-white font-mono">
                  {beacon.activeDevices.length || 1} / {beacon.maxDevices} PC{beacon.maxDevices > 1 ? 's' : ''}
                </span>
              </div>
            )}
          </div>

          {!(isProf && isLifetime) && (
            <form onSubmit={handleQuickActivate} className="space-y-2 pt-1">
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
                Activate or Upgrade License Key
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value.toUpperCase())}
                  placeholder="ZP-PRO-XXXX-XXXX"
                  className="flex-1 px-3 py-2 text-xs font-mono uppercase border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg outline-none focus:border-primary"
                  disabled={activating}
                />
                <button
                  type="submit"
                  disabled={activating || !keyInput.trim()}
                  className="px-3.5 py-2 bg-primary hover:bg-primary-dark disabled:opacity-50 text-white text-xs font-semibold rounded-lg flex items-center gap-1"
                >
                  {activating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Activate</span>
                </button>
              </div>
              {actError && (
                <p className="text-[11px] text-rose-600 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{actError}</span>
                </p>
              )}
              {actSuccess && (
                <p className="text-[11px] text-emerald-600 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{actSuccess}</span>
                </p>
              )}
            </form>
          )}

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="w-full py-2.5 rounded-lg font-semibold text-xs text-white bg-primary hover:bg-primary-dark transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default LicenseSummaryBadge;
