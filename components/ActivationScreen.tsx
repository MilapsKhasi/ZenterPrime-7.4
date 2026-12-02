import React, { useState } from 'react';
import { Lock, AlertTriangle, ShieldAlert, KeyRound, Loader2, CheckCircle2, AlertCircle, WifiOff } from 'lucide-react';
import { useLicense } from '../context/LicenseContext';
import { PLAN_CATALOG } from '../lib/licensing';
import Modal from './Modal';

export const ActivationScreen: React.FC = () => {
  const {
    isExpired,
    expiresAt,
    daysRemaining,
    show5DayWarning,
    dismiss5DayWarning,
    devMode,
    lifecycleState,
    offlineFallback,
    offlineValidation,
    activateLicense,
    refreshLicense
  } = useLicense();

  const [isExpiredDismissed, setIsExpiredDismissed] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [activationSuccess, setActivationSuccess] = useState<string | null>(null);

  if (devMode) {
    return null;
  }

  const formattedExpiryDate = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      })
    : 'N/A';

  const isOfflineGraceExpired =
    offlineFallback && offlineValidation?.reason === 'offline_grace_expired';

  const getInactiveHeader = () => {
    if (isOfflineGraceExpired) {
      return {
        modalTitle: 'Online Revalidation Required',
        headline: 'Your 7-day offline verification window has ended',
        body: 'Connect to the internet to revalidate your ZenterPrime account license and restore editing access.'
      };
    }
    switch (lifecycleState) {
      case 'revoked':
        return {
          modalTitle: 'License Revoked',
          headline: 'This account license has been revoked',
          body: 'Your workspace data remains safe in read-only mode. Activate a valid license key or contact ZenterPrime support.'
        };
      case 'cancelled':
        return {
          modalTitle: 'Subscription Cancelled',
          headline: 'Your ZenterPrime subscription is cancelled',
          body: 'Your workspace and accounting records remain preserved in read-only mode. Enter a new activation key to resume editing.'
        };
      case 'pending_activation':
        return {
          modalTitle: 'License Activation Pending',
          headline: 'Your license key requires activation',
          body: 'Enter the activation key generated on the ZenterPrime website to unlock your account.'
        };
      case 'no_paid_license':
      case 'expired':
      default:
        return {
          modalTitle: 'License / Trial Expired',
          headline: `Your access expired on ${formattedExpiryDate}`,
          body: 'Your workspace and business data are completely safe. Activate a Standard or Professional license key to continue.'
        };
    }
  };

  const handleActivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseKey.trim()) return;
    setActivating(true);
    setActivationError(null);
    setActivationSuccess(null);

    const res = await activateLicense(licenseKey);
    if (res.success) {
      setActivationSuccess('License key verified and activated on your account.');
      setLicenseKey('');
      setTimeout(() => {
        setIsExpiredDismissed(true);
        dismiss5DayWarning();
      }, 900);
    } else {
      setActivationError(res.error || 'Could not verify license key. Please check and try again.');
    }
    setActivating(false);
  };

  const inactiveCopy = getInactiveHeader();

  return (
    <>
      {/* Trial Expiring Soon Modal (5 Days or less remaining) */}
      <Modal
        isOpen={show5DayWarning}
        onClose={dismiss5DayWarning}
        title="Trial Expiring Soon"
        maxWidth="max-w-md"
      >
        <div className="p-6 space-y-5 text-slate-800 dark:text-slate-100">
          <div className="flex items-start space-x-3 bg-amber-50 dark:bg-amber-950/40 p-4 rounded-xl border border-amber-200 dark:border-amber-900/60">
            <AlertTriangle className="w-7 h-7 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-semibold text-sm text-amber-900 dark:text-amber-200">
                14-Day Trial Ending Soon
              </h4>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-1 leading-relaxed">
                Your trial expires in {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'} ({formattedExpiryDate}).
                Activate a Standard (from ₹{PLAN_CATALOG.standard.pricing.monthly}/mo) or Professional (from ₹{PLAN_CATALOG.professional.pricing.monthly}/mo) key to continue without interruption.
              </p>
            </div>
          </div>

          <form onSubmit={handleActivateSubmit} className="space-y-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Activate License Key
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={licenseKey}
                onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                placeholder="Enter license key (e.g. ZP-PRO-XXXX-XXXX)"
                className="w-full pl-9 pr-3 py-2 text-xs font-mono uppercase border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg outline-none focus:border-primary"
                disabled={activating}
              />
            </div>

            {activationError && (
              <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{activationError}</span>
              </div>
            )}
            {activationSuccess && (
              <div className="flex items-start gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{activationSuccess}</span>
              </div>
            )}

            <div className="flex justify-end space-x-3 pt-2">
              <button
                type="button"
                onClick={dismiss5DayWarning}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs rounded-lg transition-colors"
              >
                Remind Me Later
              </button>
              <button
                type="submit"
                disabled={activating || !licenseKey.trim()}
                className="px-5 py-2 bg-primary hover:bg-primary-dark disabled:opacity-50 text-white font-bold text-xs rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
              >
                {activating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{activating ? 'Verifying...' : 'Activate License'}</span>
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* Expired / Revoked / Cancelled / Offline Grace Ended Modal */}
      <Modal
        isOpen={isExpired && !isExpiredDismissed}
        onClose={() => setIsExpiredDismissed(true)}
        title={inactiveCopy.modalTitle}
        maxWidth="max-w-md"
      >
        <div className="p-6 space-y-5 text-slate-800 dark:text-slate-100">
          <div className="flex items-start space-x-3 bg-rose-50 dark:bg-rose-950/40 p-4 rounded-xl border border-rose-200 dark:border-rose-900/60">
            {isOfflineGraceExpired ? (
              <WifiOff className="w-7 h-7 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-7 h-7 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <h4 className="font-semibold text-sm text-rose-900 dark:text-rose-200">
                {inactiveCopy.headline}
              </h4>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                {inactiveCopy.body}
              </p>
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 rounded-lg border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-1">
            <div className="flex items-center space-x-1.5 font-bold text-slate-800 dark:text-slate-200">
              <Lock className="w-3.5 h-3.5 text-rose-500" />
              <span>Read-Only Mode Active</span>
            </div>
            <p className="text-[11px] leading-relaxed">
              You can view existing invoices, bills, parties, and stock records. Creating or modifying records is locked until an active license is verified for your account.
            </p>
          </div>

          {isOfflineGraceExpired ? (
            <div className="flex items-center justify-end space-x-3 pt-1">
              <button
                type="button"
                onClick={() => setIsExpiredDismissed(true)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold text-xs rounded-lg"
              >
                Continue Read-Only
              </button>
              <button
                type="button"
                onClick={() => void refreshLicense()}
                className="flex-1 py-2 bg-primary hover:bg-primary-dark text-white font-bold text-xs rounded-lg shadow-sm"
              >
                Retry Online Verification
              </button>
            </div>
          ) : (
            <form onSubmit={handleActivateSubmit} className="space-y-3">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Enter License Activation Key
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                  placeholder="ZP-STD-XXXX-XXXX or ZP-PRO-XXXX-XXXX"
                  className="w-full pl-9 pr-3 py-2 text-xs font-mono uppercase border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg outline-none focus:border-primary"
                  disabled={activating}
                />
              </div>

              {activationError && (
                <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{activationError}</span>
                </div>
              )}
              {activationSuccess && (
                <div className="flex items-start gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{activationSuccess}</span>
                </div>
              )}

              <div className="flex items-center justify-end space-x-3 pt-1">
                <button
                  type="button"
                  onClick={() => setIsExpiredDismissed(true)}
                  className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs rounded-lg transition-colors"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={activating || !licenseKey.trim()}
                  className="flex-1 py-2.5 bg-primary hover:bg-primary-dark disabled:opacity-50 text-white font-bold text-xs rounded-lg shadow-sm transition-colors flex items-center justify-center gap-1.5"
                >
                  {activating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{activating ? 'Verifying Key...' : 'Verify & Activate License'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </Modal>
    </>
  );
};

export default ActivationScreen;
