import React, { useState, useEffect, useRef } from 'react';
import { X, Lock, Mail, KeyRound, AlertCircle, Loader2, Check, ArrowRightLeft } from 'lucide-react';
import { verifyZPinWithServer } from '../lib/deviceAuth';
import { PLAN_CATALOG, type PaidPlanId } from '../lib/licensing';

interface SwitchTrialPlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentPlan: PaidPlanId;
  accountEmail: string;
  userId: string | null;
  onConfirmSwitch: (targetPlan: PaidPlanId) => Promise<{ success: boolean; error?: string }>;
}

export const SwitchTrialPlanModal: React.FC<SwitchTrialPlanModalProps> = ({
  isOpen,
  onClose,
  currentPlan,
  accountEmail,
  userId,
  onConfirmSwitch,
}) => {
  const defaultTarget: PaidPlanId = currentPlan === 'professional' ? 'standard' : 'professional';
  const [targetPlan, setTargetPlan] = useState<PaidPlanId>(defaultTarget);
  const [emailInput, setEmailInput] = useState('');
  const [pinDigits, setPinDigits] = useState<string[]>(['', '', '', '']);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pinRefs = [
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
  ];

  useEffect(() => {
    if (isOpen) {
      setTargetPlan(currentPlan === 'professional' ? 'standard' : 'professional');
      setEmailInput('');
      setPinDigits(['', '', '', '']);
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen, currentPlan]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const handlePinChange = (index: number, value: string) => {
    const cleaned = value.replace(/\D/g, '');
    if (!cleaned) {
      const next = [...pinDigits];
      next[index] = '';
      setPinDigits(next);
      return;
    }
    if (cleaned.length > 1) {
      const chars = cleaned.slice(0, 4).split('');
      const next = ['', '', '', ''];
      chars.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setPinDigits(next);
      const focusIdx = Math.min(chars.length, 3);
      pinRefs[focusIdx].current?.focus();
      return;
    }
    const next = [...pinDigits];
    next[index] = cleaned;
    setPinDigits(next);
    if (index < 3) {
      pinRefs[index + 1].current?.focus();
    }
  };

  const handlePinKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pinDigits[index] && index > 0) {
      pinRefs[index - 1].current?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (targetPlan === currentPlan) {
      setError(`Your trial is already on the ${PLAN_CATALOG[currentPlan].name} plan.`);
      return;
    }

    const enteredEmail = emailInput.trim().toLowerCase();
    const expectedEmail = accountEmail.trim().toLowerCase();

    if (!enteredEmail) {
      setError('Please enter your ZenterPrime account email.');
      return;
    }

    if (!expectedEmail || enteredEmail !== expectedEmail) {
      setError('The entered email does not match your signed-in ZenterPrime account.');
      return;
    }

    const pin = pinDigits.join('');
    if (!/^\d{4}$/.test(pin)) {
      setError('Please enter your complete 4-digit Z-PIN.');
      return;
    }

    setSubmitting(true);
    try {
      const verifyResult = await verifyZPinWithServer(pin, userId);
      if (!verifyResult.verified) {
        setPinDigits(['', '', '', '']);
        pinRefs[0].current?.focus();
        if (verifyResult.locked) {
          const waitSec = verifyResult.retryAfterSeconds ? Math.ceil(verifyResult.retryAfterSeconds / 60) : 5;
          setError(verifyResult.error || `Too many incorrect attempts. Try again in ${waitSec} minute(s).`);
        } else if (typeof verifyResult.remainingAttempts === 'number') {
          setError(
            `${verifyResult.error || 'Incorrect Z-PIN.'} (${verifyResult.remainingAttempts} ${
              verifyResult.remainingAttempts === 1 ? 'attempt' : 'attempts'
            } remaining)`
          );
        } else {
          setError(verifyResult.error || 'Incorrect Z-PIN. Please try again.');
        }
        return;
      }

      const switchRes = await onConfirmSwitch(targetPlan);
      if (!switchRes.success) {
        setError(switchRes.error || 'Could not switch plan. Please try again.');
        return;
      }

      onClose();
    } catch (err: any) {
      setError(err?.message || 'Verification failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[260] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="switch-plan-modal-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-[460px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary dark:text-[var(--primary-on-dark)] flex items-center justify-center shrink-0">
              <ArrowRightLeft className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="switch-plan-modal-title"
                className="text-sm font-bold text-slate-900 dark:text-white truncate"
              >
                Switch Trial Plan
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Verify your account email and 4-digit Z-PIN to continue
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Plan Choice */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Select Plan
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              {(['standard', 'professional'] as PaidPlanId[]).map((planId) => {
                const catalog = PLAN_CATALOG[planId];
                const isSelected = targetPlan === planId;
                const isCurrent = currentPlan === planId;
                const isProOption = planId === 'professional';
                return (
                  <button
                    key={planId}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setTargetPlan(planId);
                      setError(null);
                    }}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      isSelected
                        ? isProOption
                          ? 'border-[#2563eb] dark:border-blue-500 bg-[#eff6ff] dark:bg-blue-950/40'
                          : 'border-[#4338ca] dark:border-indigo-500 bg-[#eef2ff] dark:bg-indigo-950/40'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        {catalog.name}
                      </span>
                      {isSelected && (
                        <span
                          className={`w-4 h-4 rounded-full text-white flex items-center justify-center shrink-0 ${
                            isProOption ? 'bg-[#2563eb]' : 'bg-[#4338ca]'
                          }`}
                        >
                          <Check className="w-2.5 h-2.5 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <div
                      className={`text-xs font-semibold tabular-nums mt-1 ${
                        isProOption
                          ? 'text-[#2563eb] dark:text-blue-400'
                          : 'text-[#4338ca] dark:text-indigo-400'
                      }`}
                    >
                      ₹{catalog.pricing.yearly.toLocaleString('en-IN')}/yr
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {isCurrent ? 'Current plan' : isProOption ? 'All Standard + Pro' : 'Core features only'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Account Email Verification */}
          <div className="space-y-1.5">
            <label
              htmlFor="switch-plan-email"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
            >
              <Mail className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
              <span>Account Email</span>
            </label>
            <input
              id="switch-plan-email"
              type="email"
              required
              autoComplete="email"
              value={emailInput}
              onChange={(e) => {
                setEmailInput(e.target.value);
                if (error) setError(null);
              }}
              disabled={submitting}
              placeholder="Enter your registered account email"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs outline-none focus:border-primary transition-colors"
            />
          </div>

          {/* 4-Digit Z-PIN Verification */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
              <span>4-Digit Z-PIN</span>
            </label>
            <div className="grid grid-cols-4 gap-2.5">
              {pinDigits.map((digit, idx) => (
                <input
                  key={idx}
                  ref={pinRefs[idx]}
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={digit}
                  disabled={submitting}
                  onChange={(e) => {
                    handlePinChange(idx, e.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={(e) => handlePinKeyDown(idx, e)}
                  aria-label={`Z-PIN digit ${idx + 1}`}
                  className="h-11 text-center text-base font-bold font-mono tracking-widest rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:border-primary transition-colors"
                />
              ))}
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Security Notice */}
          <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-2">
            <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400 dark:text-slate-500" />
            <span>
              Switching to <strong>{PLAN_CATALOG[targetPlan].name}</strong> immediately updates the enabled modules and permissions for your 14-day trial.
            </span>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || targetPlan === currentPlan}
              className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                targetPlan === 'professional'
                  ? 'bg-[#2563eb] hover:bg-[#1d4ed8]'
                  : 'bg-[#4338ca] hover:bg-[#3730a3]'
              }`}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Verifying...</span>
                </>
              ) : (
                <span>Verify &amp; Switch to {PLAN_CATALOG[targetPlan].name}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default SwitchTrialPlanModal;
