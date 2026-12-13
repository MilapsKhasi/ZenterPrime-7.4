import React, { useEffect, useRef, useState } from 'react';

interface SplashScreenProps {
  /** True once real app initialization (auth session & active workspace hydration) has finished */
  isAppReady: boolean;
  /** Called after the exit fade-out finishes so the overlay can unmount cleanly */
  onComplete: () => void;
}

const SPLASH_SEEN_KEY = 'zp_splash_seen';

export const SplashScreen: React.FC<SplashScreenProps> = ({ isAppReady, onComplete }) => {
  const [isFirstVisit] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SPLASH_SEEN_KEY) !== '1';
    } catch {
      return true;
    }
  });

  const [minTimeReached, setMinTimeReached] = useState(false);
  const [showLoader, setShowLoader] = useState(false);
  const [isExiting, setIsExiting] = useState(false);

  const isAppReadyRef = useRef(isAppReady);
  isAppReadyRef.current = isAppReady;

  const hasCompletedRef = useRef(false);

  // Sync saved dark/light theme immediately on boot so t=0.0s matches user preference
  useEffect(() => {
    try {
      const isDark = localStorage.getItem('app_theme') === 'dark';
      document.documentElement.classList.toggle('dark', isDark);
    } catch {}
  }, []);

  // Choreography timers:
  // First launch: 0.0–0.3s clean canvas -> 0.3–1.0s logo -> 0.8–1.3s title/tagline -> 1.7–2.0s exit fade
  // Repeat launch: compact ~1.0s sequence (exit starts at 0.75s, completes at 1.0s)
  useEffect(() => {
    const minHoldMs = isFirstVisit ? 1700 : 750;

    const minTimer = window.setTimeout(() => {
      setMinTimeReached(true);
    }, minHoldMs);

    // Only show the subtle hairline loader if real startup exceeds 1.0s
    const loaderTimer = window.setTimeout(() => {
      if (!isAppReadyRef.current) {
        setShowLoader(true);
      }
    }, 1000);

    return () => {
      window.clearTimeout(minTimer);
      window.clearTimeout(loaderTimer);
    };
  }, [isFirstVisit]);

  // Begin dissolve once both minimum choreography and real app readiness are complete
  useEffect(() => {
    if (!minTimeReached || !isAppReady || isExiting) return;

    setShowLoader(false);
    setIsExiting(true);

    const exitDurationMs = isFirstVisit ? 300 : 250;
    const finishTimer = window.setTimeout(() => {
      if (hasCompletedRef.current) return;
      hasCompletedRef.current = true;
      try {
        localStorage.setItem(SPLASH_SEEN_KEY, '1');
      } catch {}
      onComplete();
    }, exitDurationMs);

    return () => {
      window.clearTimeout(finishTimer);
    };
  }, [minTimeReached, isAppReady, isExiting, isFirstVisit, onComplete]);

  return (
    <div
      role="status"
      aria-label="Opening ZenterPrime"
      className={[
        'fixed inset-0 z-[9999] flex flex-col items-center justify-center select-none',
        'bg-[#FAFAFB] dark:bg-[#0B0F19]',
        'zp-splash-overlay',
        isFirstVisit ? 'zp-splash-mode-full' : 'zp-splash-mode-quick',
        isExiting ? 'zp-splash-exiting pointer-events-none' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex flex-col items-center text-center px-6">
        {/* Brand Mark — solid accent color, zero gradient, zero glow, zero shadow */}
        <div className="zp-splash-logo w-14 h-14 rounded-[14px] bg-[#4338CA] flex items-center justify-center">
          <svg
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path
              d="M7.5 8H20.5L8 20H20.5"
              stroke="#FFFFFF"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        {/* Wordmark & Tagline — gentle upward slide + fade */}
        <div className="zp-splash-brand mt-5 flex flex-col items-center">
          <h1 className="text-[22px] font-medium tracking-[-0.02em] text-[#111827] dark:text-[#F8FAFC] leading-tight">
            ZenterPrime
          </h1>
          <p className="mt-1.5 text-[13.5px] font-normal tracking-[-0.005em] text-[#6B7280] dark:text-[#94A3B8] leading-snug">
            Your Digital Finance Desk
          </p>
        </div>

        {/* Fixed-height slot prevents layout shift; hairline bar only appears if real loading > 1.0s */}
        <div className="mt-7 h-[2px] w-28 flex items-center justify-center">
          <div
            className={`w-full h-[2px] rounded-full bg-[#E5E7EB] dark:bg-slate-800 overflow-hidden zp-splash-loader-track ${
              showLoader && !isExiting ? 'zp-splash-loader-visible' : 'opacity-0'
            }`}
            aria-hidden={!showLoader}
          >
            <div className="h-full w-1/2 rounded-full bg-[#4338CA] zp-splash-loader-bar" />
          </div>
        </div>
      </div>
    </div>
  );
};

export default SplashScreen;