import React, { useState, useEffect } from 'react';
import { Check, Loader2, Lock, X, AlertCircle } from 'lucide-react';
import { PLAN_CATALOG, type PaidPlanId } from '../lib/licensing';

interface EditionSelectionModalProps {
  isOpen: boolean;
  onClose?: () => void;
  onSelect: (edition: PaidPlanId) => Promise<void> | void;
  loading?: boolean;
  mandatory?: boolean;
  daysRemaining?: number;
  error?: string | null;
}

export const EditionSelectionModal: React.FC<EditionSelectionModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  loading = false,
  mandatory = false,
  daysRemaining = 14,
  error = null,
}) => {
  const [selectingPlan, setSelectingPlan] = useState<PaidPlanId | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setSelectingPlan(null);
      return;
    }
    try {
      const savedTheme = localStorage.getItem('app_theme');
      if (savedTheme === 'dark') {
        document.documentElement.classList.add('dark');
      } else if (savedTheme === 'light') {
        document.documentElement.classList.remove('dark');
      }
    } catch {}
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || mandatory || !onClose) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, mandatory, onClose]);

  if (!isOpen) return null;

  const handleConfirmSelect = async (edition: PaidPlanId) => {
    if (loading || selectingPlan) return;
    setSelectingPlan(edition);
    try {
      await onSelect(edition);
    } finally {
      setSelectingPlan(null);
    }
  };

  const isBusy = loading || selectingPlan !== null;

  return (
    <div
      className="fixed inset-0 z-[240] flex items-center justify-center p-4 sm:p-6 bg-slate-950/65 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trial-plan-modal-title"
      onClick={!mandatory && onClose ? onClose : undefined}
    >
      <div
        className="w-full max-w-[820px] my-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 bg-[#f7f8fe] dark:bg-slate-900/90">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4338ca] dark:text-indigo-400">
              14-Day Free Trial
            </p>
            <h2
              id="trial-plan-modal-title"
              className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white mt-0.5 leading-snug"
            >
              Choose Your Trial Experience
            </h2>
            <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-400 mt-1">
              Choose which features you&apos;d like to explore during your 14-day free trial. No payment required.
            </p>
          </div>
          {!mandatory && onClose && (
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 bg-[#F7F8FC] dark:bg-slate-950/70 space-y-5">
          {error && (
            <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
            {/* Standard Plan Card */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between transition-colors">
              <div>
                <div className="text-center pb-4 border-b border-slate-100 dark:border-slate-800">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    {PLAN_CATALOG.standard.name}
                  </h3>
                </div>

                <ul className="mt-5 space-y-3">
                  {PLAN_CATALOG.standard.features.map((feature) => (
                    <li
                      key={feature}
                      className="flex items-start gap-2.5 text-[13px] leading-snug text-slate-700 dark:text-slate-200"
                    >
                      <span className="mt-0.5 w-[17px] h-[17px] rounded-[3px] bg-emerald-500 text-white flex items-center justify-center shrink-0">
                        <Check className="w-3 h-3 stroke-[3]" />
                      </span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleConfirmSelect('standard')}
                className="mt-7 w-full h-11 px-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-[13.5px] font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {selectingPlan === 'standard' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Continuing with Standard...</span>
                  </>
                ) : (
                  <span>Continue with Standard</span>
                )}
              </button>
            </div>

            {/* Professional Plan Card */}
            <div className="bg-white dark:bg-slate-900 border-2 border-[#3b2fd9] dark:border-indigo-500 rounded-xl p-6 flex flex-col justify-between transition-colors">
              <div>
                <div className="text-center pb-4 border-b border-slate-100 dark:border-slate-800">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    {PLAN_CATALOG.professional.name}
                  </h3>
                </div>

                <ul className="mt-5 space-y-3">
                  {PLAN_CATALOG.professional.features.map((feature) => (
                    <li
                      key={feature}
                      className="flex items-start gap-2.5 text-[13px] leading-snug text-slate-700 dark:text-slate-200"
                    >
                      <span className="mt-0.5 w-[17px] h-[17px] rounded-[3px] bg-emerald-500 text-white flex items-center justify-center shrink-0">
                        <Check className="w-3 h-3 stroke-[3]" />
                      </span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleConfirmSelect('professional')}
                className="mt-7 w-full h-11 px-4 rounded-lg bg-[#3b2fd9] hover:bg-[#3126b8] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-[13.5px] font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {selectingPlan === 'professional' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Continuing with Professional...</span>
                  </>
                ) : (
                  <span>Continue with Professional</span>
                )}
              </button>
            </div>
          </div>

          <div className="space-y-1.5 text-center pt-1">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              You can purchase a subscription anytime after exploring your free trial.
            </p>
            <div className="flex items-center justify-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
              <Lock className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
              <span>
                You can also switch trial plans later inside Settings → License after verifying your email and 4-digit Z-PIN.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EditionSelectionModal;
