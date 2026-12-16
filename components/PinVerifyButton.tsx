import React from 'react';
import { Lock } from 'lucide-react';

export type PinButtonAnimPhase = 'idle' | 'verifying' | 'success';

interface PinVerifyButtonProps {
  phase: PinButtonAnimPhase;
  disabled?: boolean;
  label?: string;
  lockedLabel?: string | null;
}

/**
 * Gradient CTA button for the Z-PIN screen with choreographed inside-button animation:
 * 1. Idle: "Verify and Continue"
 * 2. Verifying: Text slides out to the right, Lock icon slides in from the left
 * 3. Success: Lock icon shakes and transforms into an animated Tick icon
 */
export const PinVerifyButton: React.FC<PinVerifyButtonProps> = ({
  phase,
  disabled = false,
  label = 'Verify and Continue',
  lockedLabel = null
}) => {
  const isAnimating = phase === 'verifying' || phase === 'success';
  const displayLabel = lockedLabel || label;

  return (
    <button
      type="submit"
      disabled={disabled || isAnimating}
      aria-busy={phase === 'verifying'}
      className="zp-pin-cta-btn relative w-full h-[42px] rounded-[5px] bg-gradient-to-r from-[#2EC4B6] via-[#3A82D5] to-[#4338CA] hover:brightness-[1.04] active:brightness-[0.98] text-white font-medium text-[13.5px] overflow-hidden flex items-center justify-center cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 select-none"
      style={isAnimating ? { opacity: 1 } : undefined}
    >
      {/* Button Text: visible in idle, slides out cleanly to the right once verification begins */}
      {phase === 'idle' && (
        <span className="inline-flex items-center justify-center whitespace-nowrap">
          {displayLabel}
        </span>
      )}

      {phase === 'verifying' && (
        <>
          <span
            aria-hidden="true"
            className="zp-pin-text-slide-out absolute inset-0 flex items-center justify-center whitespace-nowrap pointer-events-none"
          >
            {displayLabel}
          </span>
          <span
            aria-label="Verifying PIN"
            className="zp-pin-lock-slide-in relative inline-flex items-center justify-center"
          >
            <Lock className="w-[18px] h-[18px] text-white" strokeWidth={2.2} />
          </span>
        </>
      )}

      {phase === 'success' && (
        <span
          aria-label="Verified"
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
        >
          {/* Lock icon shakes vigorously in the exact center, then shrinks & fades out */}
          <span className="zp-pin-lock-shake-out absolute inset-0 flex items-center justify-center">
            <Lock className="w-[18px] h-[18px] text-white" strokeWidth={2.2} />
          </span>

          {/* Centered Tick icon + "Verified" text emerge cleanly together in the middle of the button */}
          <span className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
            <span className="zp-pin-tick-pop-in inline-flex items-center justify-center">
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path
                  className="zp-pin-tick-path"
                  d="M5 13.2L9.6 17.8L19.2 7.4"
                  stroke="#FFFFFF"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="zp-pin-verified-text-in text-white font-medium text-[13.5px] tracking-[0.01em]">
              Verified
            </span>
          </span>
        </span>
      )}
    </button>
  );
};
