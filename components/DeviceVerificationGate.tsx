import React, { useState, useEffect, useRef } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Loader2, AlertCircle, LogOut, Lock, RefreshCw } from 'lucide-react';
import { useDeviceVerification } from '../context/DeviceVerificationContext';
import { performAppSignOut } from '../lib/deviceAuth';
import { PinVerifyButton, type PinButtonAnimPhase } from './PinVerifyButton';

export const DeviceVerificationGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const navigate = useNavigate();
  const {
    isCheckingDevice,
    isDeviceVerified,
    deviceCheckError,
    requiresVerification,
    requiresEnrollment,
    currentUserId,
    rateLimit,
    verifyPin,
    enrollPin,
    refreshDeviceStatus
  } = useDeviceVerification();

  const [pinDigits, setPinDigits] = useState<string[]>(['', '', '', '']);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pinBtnPhase, setPinBtnPhase] = useState<PinButtonAnimPhase>('idle');
  const [holdGateForAnimation, setHoldGateForAnimation] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(0);

  const digitInputsRef = useRef<(HTMLInputElement | null)[]>([]);
  const animTimersRef = useRef<number[]>([]);

  const clearAnimTimers = () => {
    animTimersRef.current.forEach((id) => window.clearTimeout(id));
    animTimersRef.current = [];
  };

  useEffect(() => {
    return () => {
      clearAnimTimers();
    };
  }, []);

  // Reset form digits and errors whenever active user changes
  useEffect(() => {
    clearAnimTimers();
    setPinDigits(['', '', '', '']);
    setPinBtnPhase('idle');
    setHoldGateForAnimation(false);
    setIsSubmitting(false);
    setErrorMessage(null);
    setCooldownSeconds(0);
  }, [currentUserId]);

  // Cooldown countdown timer
  useEffect(() => {
    if (rateLimit && !rateLimit.allowed && rateLimit.retryAfterSeconds) {
      setCooldownSeconds(rateLimit.retryAfterSeconds);
    }
  }, [rateLimit]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          refreshDeviceStatus(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds, refreshDeviceStatus]);

  // Focus first PIN box when gate becomes visible
  useEffect(() => {
    if (isCheckingDevice || deviceCheckError || holdGateForAnimation) return;
    if (requiresVerification || requiresEnrollment) {
      const t = window.setTimeout(() => {
        digitInputsRef.current[0]?.focus();
      }, 120);
      return () => window.clearTimeout(t);
    }
  }, [requiresVerification, requiresEnrollment, isCheckingDevice, deviceCheckError, currentUserId, holdGateForAnimation]);

  // Digit input handling
  const handleDigitChange = (index: number, value: string) => {
    const clean = value.replace(/\D/g, '');
    if (!clean) {
      setPinDigits((prev) => {
        const copy = [...prev];
        copy[index] = '';
        return copy;
      });
      return;
    }

    if (clean.length >= 4) {
      const chars = clean.slice(0, 4).split('');
      setPinDigits([chars[0] || '', chars[1] || '', chars[2] || '', chars[3] || '']);
      digitInputsRef.current[3]?.focus();
      return;
    }

    const nextDigit = clean.slice(-1);
    setPinDigits((prev) => {
      const copy = [...prev];
      copy[index] = nextDigit;
      return copy;
    });

    if (index < 3 && nextDigit) {
      digitInputsRef.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pinDigits[index] && index > 0) {
      digitInputsRef.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      digitInputsRef.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 3) {
      digitInputsRef.current[index + 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 4);
    if (!pasted) return;

    const copy = ['', '', '', ''];
    for (let i = 0; i < pasted.length; i++) {
      copy[i] = pasted[i];
    }
    setPinDigits(copy);
    const nextIdx = Math.min(3, pasted.length);
    digitInputsRef.current[nextIdx]?.focus();
  };

  // Unified Submit: Verify existing PIN or Setup new PIN, with inside-button lock-shake-to-tick animation
  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || holdGateForAnimation) return;

    const fullPin = pinDigits.join('');
    if (fullPin.length !== 4) {
      setErrorMessage('Please enter all 4 digits of your Security PIN.');
      return;
    }

    if (cooldownSeconds > 0) {
      setErrorMessage(`Please wait ${cooldownSeconds}s before retrying.`);
      return;
    }

    clearAnimTimers();
    const startedAt = Date.now();
    setHoldGateForAnimation(true);
    setPinBtnPhase('verifying');
    setIsSubmitting(true);
    setErrorMessage(null);

    const res = requiresEnrollment
      ? await enrollPin(fullPin, fullPin)
      : await verifyPin(fullPin);

    if (!res.success) {
      setIsSubmitting(false);
      setHoldGateForAnimation(false);
      setPinBtnPhase('idle');
      setErrorMessage(
        res.error || (requiresEnrollment ? 'Failed to setup Security PIN.' : 'Verification failed.')
      );
      setPinDigits(['', '', '', '']);
      window.setTimeout(() => digitInputsRef.current[0]?.focus(), 40);
      return;
    }

    // Ensure the lock slide-in animation finishes cleanly before shaking and turning into the tick icon
    const elapsed = Date.now() - startedAt;
    const waitSlideInMs = Math.max(0, 460 - elapsed);

    const toSuccessTimer = window.setTimeout(() => {
      setPinBtnPhase('success');

      // Lock shakes (0-560ms) -> morphs into Tick + "Verified" (450-840ms) -> redirect directly to workspace screen
      const toRedirectTimer = window.setTimeout(() => {
        setIsSubmitting(false);
        setHoldGateForAnimation(false);
        setPinBtnPhase('idle');
        navigate('/companies', { replace: true });
      }, 1300);

      animTimersRef.current.push(toRedirectTimer);
    }, waitSlideInMs);

    animTimersRef.current.push(toSuccessTimer);
  };

  const handleSignOut = async () => {
    clearAnimTimers();
    setHoldGateForAnimation(false);
    setPinBtnPhase('idle');
    setIsSubmitting(true);
    await performAppSignOut();
  };

  // 1. If not currently checking and no authenticated user session exists, redirect immediately to /login
  if (!isCheckingDevice && !currentUserId) {
    return <Navigate to="/login" replace />;
  }

  // 2. Always complete in-progress server check before granting access
  if (isCheckingDevice && !holdGateForAnimation) {
    return (
      <div className="min-h-screen bg-[#EEF0F4] dark:bg-slate-950 flex items-center justify-center p-4 font-sans transition-colors">
        <div className="bg-white dark:bg-slate-900 rounded-[10px] p-8 border border-[#D4D7DF] dark:border-slate-800 max-w-sm w-full text-center transition-colors">
          <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary dark:text-[var(--primary-on-dark)] flex items-center justify-center mx-auto mb-4">
            <Loader2 className="w-6 h-6 animate-spin text-primary dark:text-[var(--primary-on-dark)]" />
          </div>
          <h2 className="text-base font-semibold text-slate-800 dark:text-white">
            Verifying Device Security
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Validating browser credentials...
          </p>
        </div>
      </div>
    );
  }

  // 3. Verified session: Grant Access only after any active button success animation completes
  if (isDeviceVerified && !holdGateForAnimation) {
    return <>{children}</>;
  }

  // 4. Fail-closed error card when security service could not confirm PIN/device status
  if (deviceCheckError && !holdGateForAnimation) {
    return (
      <div className="min-h-screen bg-[#EEF0F4] dark:bg-slate-950 flex items-center justify-center p-4 font-sans transition-colors">
        <div className="bg-white dark:bg-slate-900 rounded-[10px] p-8 border border-[#D4D7DF] dark:border-slate-800 max-w-md w-full text-center transition-colors">
          <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-base font-semibold text-slate-800 dark:text-white">
            Device Security Check Unavailable
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
            {deviceCheckError}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 mt-6">
            <button
              type="button"
              onClick={() => refreshDeviceStatus(true)}
              className="w-full sm:w-auto px-5 py-2.5 bg-primary hover:bg-primary-dark text-white text-xs font-medium rounded-[6px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Verification</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={isSubmitting}
              className="w-full sm:w-auto px-5 py-2.5 bg-[#F1F3F7] hover:bg-[#E7E9F0] dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-[6px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 5. Unified Z-PIN Setup / Verification Screen (Pixel-perfect reference layout + button animation)
  if (requiresEnrollment || requiresVerification || holdGateForAnimation) {
    return (
      <div className="min-h-screen bg-[#EEF0F4] dark:bg-slate-950 flex items-center justify-center p-4 sm:p-8 font-sans transition-colors">
        <div className="w-full max-w-[1000px] bg-white dark:bg-slate-900 border border-[#D4D7DF] dark:border-slate-800 rounded-[10px] shadow-[0_3px_0_0_rgba(15,23,42,0.06)] dark:shadow-[0_3px_0_0_rgba(0,0,0,0.45)] p-6 sm:p-[28px] transition-colors">
          <div className="grid grid-cols-1 md:grid-cols-[1fr_520px] gap-6 md:gap-8 items-stretch min-h-[508px]">
            {/* Left Column (Privacy Heading, Copy, Sign Out) */}
            <div className="flex flex-col justify-between py-3 sm:py-4 pl-2 sm:pl-5 pr-2 text-left">
              <div>
                <h1 className="text-[22px] sm:text-[24px] font-normal text-[#1E1E24] dark:text-slate-100 leading-[1.3] tracking-[-0.01em]">
                  We respect
                </h1>
                <h2 className="inline-block text-[34px] sm:text-[38px] font-bold leading-[1.15] tracking-[-0.02em] mt-1 bg-gradient-to-r from-[#2EC4B6] via-[#3A82D5] to-[#4338CA] bg-clip-text text-transparent">
                  your privacy
                </h2>
                <p className="mt-4 text-[13px] leading-[1.55] text-[#6B7280] dark:text-slate-400 max-w-[295px]">
                  We recommend you to setup your Z-PIN before you start managing your business to stay protected.
                </p>
              </div>

              <div className="mt-10 md:mt-0">
                <button
                  type="button"
                  onClick={handleSignOut}
                  disabled={isSubmitting || holdGateForAnimation}
                  className="text-[13.5px] font-normal text-[#EF4444] hover:text-[#DC2626] dark:text-rose-400 dark:hover:text-rose-300 cursor-pointer transition-colors disabled:opacity-50"
                >
                  Sign out
                </button>
              </div>
            </div>

            {/* Right Column (Inset Soft-Gray PIN Panel) */}
            <div className="bg-[#F4F5F8] dark:bg-slate-800/60 border border-[#E0E3EB] dark:border-slate-700/80 rounded-[8px] w-full min-h-[508px] p-6 sm:p-[34px] flex flex-col justify-between text-left transition-colors">
              <form onSubmit={handlePinSubmit} className="flex-1 flex flex-col justify-between">
                <div className="pt-14 sm:pt-[96px]">
                  {cooldownSeconds > 0 ? (
                    <div className="p-3 mb-5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-[12.5px] rounded-[6px] flex items-start gap-2">
                      <Lock className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                      <div>
                        <p className="font-semibold">Verification Temporarily Locked</p>
                        <p className="mt-0.5">
                          Too many failed attempts. Try again in{' '}
                          <span className="font-mono font-semibold tabular-nums">{cooldownSeconds}s</span>.
                        </p>
                      </div>
                    </div>
                  ) : errorMessage ? (
                    <div className="p-3 mb-5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-[12.5px] rounded-[6px] flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                      <span>{errorMessage}</span>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-2 mb-3.5">
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200">
                      Setup / enter your 4-digit Security PIN
                    </label>
                    {rateLimit && cooldownSeconds === 0 && rateLimit.remainingAttempts < 5 && (
                      <span className="text-[12px] text-[#6B7280] dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {rateLimit.remainingAttempts} left
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    {[0, 1, 2, 3].map((idx) => (
                      <input
                        key={`pin-digit-${idx}`}
                        ref={(el) => {
                          digitInputsRef.current[idx] = el;
                        }}
                        type="password"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={4}
                        disabled={cooldownSeconds > 0 || isSubmitting || holdGateForAnimation}
                        value={pinDigits[idx]}
                        onChange={(e) => handleDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => handleKeyDown(idx, e)}
                        onPaste={handlePaste}
                        placeholder="0"
                        aria-label={`Security PIN digit ${idx + 1}`}
                        className="zp-pin-input w-[48px] h-[44px] text-center font-medium bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[#111827] dark:text-white placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary disabled:opacity-60 tabular-nums"
                      />
                    ))}
                  </div>
                </div>

                <div className="mt-auto pt-8">
                  <PinVerifyButton
                    phase={pinBtnPhase}
                    disabled={isSubmitting || cooldownSeconds > 0 || pinDigits.join('').length !== 4}
                    lockedLabel={cooldownSeconds > 0 ? `Locked (${cooldownSeconds}s)` : null}
                  />
                </div>
              </form>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Fail-closed fallback: never render children unless explicitly verified
  return (
    <div className="min-h-screen bg-[#EEF0F4] dark:bg-slate-950 flex items-center justify-center p-4 font-sans transition-colors">
      <div className="bg-white dark:bg-slate-900 rounded-[10px] p-8 border border-[#D4D7DF] dark:border-slate-800 max-w-sm w-full text-center transition-colors">
        <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary dark:text-[var(--primary-on-dark)] flex items-center justify-center mx-auto mb-4">
          <Loader2 className="w-6 h-6 animate-spin text-primary dark:text-[var(--primary-on-dark)]" />
        </div>
        <h2 className="text-base font-semibold text-slate-800 dark:text-white">
          Checking Device Security
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Please wait...
        </p>
      </div>
    </div>
  );
};
