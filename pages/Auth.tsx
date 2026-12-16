import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Loader2,
  AlertCircle,
  KeyRound,
  X,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ArrowLeft,
  Mail,
  Lock
} from 'lucide-react';
import { supabase, setDeviceVerifiedSession } from '../lib/supabase';
import { ensureIDBUserScope } from '../lib/idb';
import { storeBrowserVerificationKey } from '../lib/deviceAuth';
import {
  clearAllAccountLicenseCache,
  getLicenseDeviceName,
  getOrCreateDeviceFingerprint,
  normalizeLicenseKey,
  validateLicenseKeyFormat
} from '../lib/licensing';
import { stashSessionLicenseKeyForReceipt } from '../lib/licenseReceipt';
import { useDeviceVerification } from '../context/DeviceVerificationContext';
import { useLicense } from '../context/LicenseContext';
import { PinVerifyButton, type PinButtonAnimPhase } from '../components/PinVerifyButton';

type AuthStep = 'login' | 'signup' | 'license_password' | 'license_zpin';

interface VerifiedLicenseInfo {
  id: string;
  email: string;
  plan: string;
  billingPeriod: string;
  status: string;
  businessName: string | null;
  expiresAt: string | null;
  hasZPin: boolean;
}

const Auth = () => {
  const [authStep, setAuthStep] = useState<AuthStep>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showLicenseField, setShowLicenseField] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // License activation login flow state
  const [verifiedLicense, setVerifiedLicense] = useState<VerifiedLicenseInfo | null>(null);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [pinStepToken, setPinStepToken] = useState<string | null>(null);
  const [licensePassword, setLicensePassword] = useState('');
  const [licenseConfirmPassword, setLicenseConfirmPassword] = useState('');
  const [pinDigits, setPinDigits] = useState<string[]>(['', '', '', '']);
  const [remainingPinAttempts, setRemainingPinAttempts] = useState<number | null>(null);
  const [pinCooldownSeconds, setPinCooldownSeconds] = useState<number>(0);
  const [pinBtnPhase, setPinBtnPhase] = useState<PinButtonAnimPhase>('idle');
  const pinInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const pinAnimTimersRef = useRef<number[]>([]);

  // Forgot password & Forgot Z-PIN modals
  const [showForgotPwdModal, setShowForgotPwdModal] = useState(false);
  const [forgotPwdEmail, setForgotPwdEmail] = useState('');
  const [forgotPwdMsg, setForgotPwdMsg] = useState<string | null>(null);
  const [forgotPwdLoading, setForgotPwdLoading] = useState(false);

  const [showForgotPinModal, setShowForgotPinModal] = useState(false);

  const navigate = useNavigate();
  const { refreshDeviceStatus } = useDeviceVerification();
  const { refreshLicense } = useLicense();

  useEffect(() => {
    const syncThemeClass = () => {
      const dark = localStorage.getItem('app_theme') === 'dark';
      document.documentElement.classList.toggle('dark', dark);
    };
    syncThemeClass();
    window.addEventListener('appSettingsChanged', syncThemeClass);
    window.addEventListener('storage', syncThemeClass);
    return () => {
      window.removeEventListener('appSettingsChanged', syncThemeClass);
      window.removeEventListener('storage', syncThemeClass);
    };
  }, []);

  useEffect(() => {
    if (pinCooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setPinCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pinCooldownSeconds]);

  useEffect(() => {
    if (authStep === 'license_zpin') {
      const focusTimer = window.setTimeout(() => {
        pinInputRefs.current[0]?.focus();
      }, 60);
      return () => window.clearTimeout(focusTimer);
    }
  }, [authStep]);

  useEffect(() => {
    return () => {
      pinAnimTimersRef.current.forEach((id) => window.clearTimeout(id));
      pinAnimTimersRef.current = [];
    };
  }, []);

  const clearPreAuthFlags = async () => {
    localStorage.removeItem('use_offline_mode');
    localStorage.removeItem('zenter_investigation_mode');
    localStorage.removeItem('device_last_verified');
    localStorage.removeItem('zenter_launch_lock_state_v1');
    localStorage.removeItem('zenter_launch_lock_state_v2');
    await clearAllAccountLicenseCache();
    if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
      localStorage.removeItem('activeCompanyId');
      localStorage.removeItem('activeCompanyName');
    }
  };

  const resetLicenseFlow = (targetStep: 'login' | 'signup' = 'login') => {
    setAuthStep(targetStep);
    setVerifiedLicense(null);
    setChallengeToken(null);
    setPinStepToken(null);
    setLicensePassword('');
    setLicenseConfirmPassword('');
    setPinDigits(['', '', '', '']);
    setRemainingPinAttempts(null);
    setPinCooldownSeconds(0);
    setPinBtnPhase('idle');
    setError(null);
  };

  // Step 1: Verify license key hint (first & last chars) + SHA-256 hash on server
  const handleLicenseKeyLookup = async (rawKey: string) => {
    const keyFormat = validateLicenseKeyFormat(rawKey);
    if (!keyFormat.valid) {
      setError(keyFormat.error || 'Invalid license key format.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/license/lookup-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: keyFormat.normalized })
      });

      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success || !data?.challengeToken || !data?.license) {
        setError(data?.error || 'Invalid license activation key. Please check your key and try again.');
        return;
      }

      setVerifiedLicense(data.license as VerifiedLicenseInfo);
      setChallengeToken(String(data.challengeToken));
      setPinStepToken(null);
      setLicensePassword('');
      setLicenseConfirmPassword('');
      setPinDigits(['', '', '', '']);
      setRemainingPinAttempts(null);
      setPinCooldownSeconds(0);
      setError(null);
      setAuthStep('license_password');
    } catch (err: any) {
      console.error('License lookup error:', err);
      setError('Connection Error: Unable to verify license key with the server. Please check your internet connection.');
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Validate newly created account password before Z-PIN confirmation
  const handleLicensePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken || !verifiedLicense) {
      resetLicenseFlow('login');
      setError('License verification session expired. Please enter your license key again.');
      return;
    }

    if (licensePassword.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    if (!/[A-Za-z]/.test(licensePassword) || !/\d/.test(licensePassword)) {
      setError('Password must include at least one letter and one number.');
      return;
    }

    if (licensePassword !== licenseConfirmPassword) {
      setError('Passwords do not match. Please re-enter the same password.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/license/verify-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken,
          password: licensePassword,
          confirmPassword: licenseConfirmPassword
        })
      });

      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success || !data?.pinStepToken) {
        if (data?.code === 'CHALLENGE_EXPIRED') {
          resetLicenseFlow('login');
        }
        setError(data?.error || 'Please choose a valid password and try again.');
        return;
      }

      setPinStepToken(String(data.pinStepToken));
      setPinDigits(['', '', '', '']);
      setRemainingPinAttempts(null);
      setPinCooldownSeconds(0);
      setError(null);
      setAuthStep('license_zpin');
    } catch (err: any) {
      console.error('License password setup error:', err);
      setError('Connection Error: Unable to reach server. Please check your internet connection.');
    } finally {
      setLoading(false);
    }
  };

  // Step 3: Verify 4-digit Z-PIN hash on server, bind/activate license, sign into account & open workspaces
  const handleLicenseZPinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinStepToken || !verifiedLicense) {
      resetLicenseFlow('login');
      setError('Verification session expired. Please enter your license key again.');
      return;
    }

    const pin = pinDigits.join('');
    if (!/^\d{4}$/.test(pin)) {
      setError('Please enter your 4-digit Z-PIN.');
      return;
    }

    if (pinCooldownSeconds > 0) {
      setError(`Too many failed attempts. Please wait ${pinCooldownSeconds} seconds.`);
      return;
    }

    const startedAt = Date.now();
    setLoading(true);
    setPinBtnPhase('verifying');
    setError(null);

    try {
      const response = await fetch('/api/license/verify-zpin-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pinStepToken,
          password: licensePassword,
          pin,
          deviceName: getLicenseDeviceName(),
          deviceFingerprint: getOrCreateDeviceFingerprint()
        })
      });

      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success || !data?.session?.access_token || !data?.session?.refresh_token) {
        if (data?.code === 'CHALLENGE_EXPIRED') {
          resetLicenseFlow('login');
        }
        if (typeof data?.remainingAttempts === 'number') {
          setRemainingPinAttempts(data.remainingAttempts);
        }
        if (typeof data?.retryAfterSeconds === 'number' && data.retryAfterSeconds > 0) {
          setPinCooldownSeconds(data.retryAfterSeconds);
        }
        setPinBtnPhase('idle');
        setLoading(false);
        setPinDigits(['', '', '', '']);
        window.setTimeout(() => pinInputRefs.current[0]?.focus(), 40);
        setError(data?.error || 'Incorrect Z-PIN. Please try again.');
        return;
      }

      const targetUserId = String(data.user?.id || '');
      await clearPreAuthFlags();
      if (targetUserId) {
        await ensureIDBUserScope(targetUserId);
      }
      if (data.browser_verification_key && targetUserId) {
        await storeBrowserVerificationKey(String(data.browser_verification_key), targetUserId);
      }
      setDeviceVerifiedSession(true);

      const { error: sessionErr } = await supabase.auth.setSession({
        access_token: String(data.session.access_token),
        refresh_token: String(data.session.refresh_token)
      });
      if (sessionErr) {
        throw sessionErr;
      }

      await refreshDeviceStatus(true);
      await refreshLicense();

      stashSessionLicenseKeyForReceipt({
        userId: targetUserId,
        email: verifiedLicense.email,
        plainLicenseKey: normalizeLicenseKey(licenseKey),
        autoDownload: true
      });

      const elapsed = Date.now() - startedAt;
      const waitSlideIn = Math.max(0, 460 - elapsed);

      const toSuccess = window.setTimeout(() => {
        setPinBtnPhase('success');
        const toNav = window.setTimeout(() => {
          setLicenseKey('');
          setLicensePassword('');
          setLicenseConfirmPassword('');
          setPinDigits(['', '', '', '']);
          setChallengeToken(null);
          setPinStepToken(null);
          setLoading(false);
          setPinBtnPhase('idle');
          navigate('/companies', { replace: true });
        }, 1300);
        pinAnimTimersRef.current.push(toNav);
      }, waitSlideIn);
      pinAnimTimersRef.current.push(toSuccess);
    } catch (err: any) {
      console.error('License Z-PIN login error:', err);
      setPinBtnPhase('idle');
      setLoading(false);
      setError(err?.message || 'Unable to complete sign-in. Please try again.');
    }
  };

  const handlePinDigitChange = (index: number, rawValue: string) => {
    const cleaned = rawValue.replace(/\D/g, '');
    if (!cleaned) {
      setPinDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    if (cleaned.length >= 4) {
      const chars = cleaned.slice(0, 4).split('');
      setPinDigits([chars[0] || '', chars[1] || '', chars[2] || '', chars[3] || '']);
      pinInputRefs.current[3]?.focus();
      return;
    }

    const nextDigit = cleaned.slice(-1);
    setPinDigits((prev) => {
      const next = [...prev];
      next[index] = nextDigit;
      return next;
    });
    if (index < 3 && nextDigit) {
      pinInputRefs.current[index + 1]?.focus();
    }
  };

  const handlePinKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pinDigits[index] && index > 0) {
      pinInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      pinInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 3) {
      pinInputRefs.current[index + 1]?.focus();
    }
  };

  // Submit Login — if a license activation key is entered, run the dedicated license key verification flow first
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedKey = licenseKey.trim();
    if (trimmedKey) {
      await handleLicenseKeyLookup(trimmedKey);
      return;
    }

    if (!email.trim() || !password) {
      setError('Please enter your email and password, or enter a license activation key.');
      return;
    }

    setLoading(true);
    setError(null);
    await clearPreAuthFlags();
    setDeviceVerifiedSession(false);

    try {
      const cleanEmail = email.trim().toLowerCase();
      const { data: authData, error: loginError } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password
      });

      if (loginError) {
        const rawMsg = String(loginError.message || 'Authentication failed.');
        let msg = rawMsg;
        if (rawMsg.includes('Failed to fetch') || rawMsg.includes('NetworkError')) {
          msg = 'Connection Error: Unable to reach server. Please check your internet connection.';
        } else if (rawMsg.toLowerCase().includes('invalid login credentials')) {
          msg = 'Invalid email or password. Please check your credentials, reset your password, or sign in with your License Activation Key.';
        } else if (rawMsg.toLowerCase().includes('email not confirmed')) {
          msg = 'Email address not yet confirmed. Please check your email inbox to verify your account.';
        } else if (rawMsg.toLowerCase().includes('rate limit') || rawMsg.toLowerCase().includes('too many requests')) {
          msg = 'Too many login attempts. Please wait a moment and try again.';
        }
        setError(msg);
        return;
      }

      if (authData?.user) {
        const userId = authData.user.id;
        await ensureIDBUserScope(userId);

        try {
          await supabase.from('users').upsert(
            {
              id: userId,
              email: authData.user.email || cleanEmail,
              created_at: authData.user.created_at || new Date().toISOString()
            },
            { onConflict: 'id' }
          );
        } catch (upsertErr) {
          console.warn('Upsert users table notice:', upsertErr);
        }

        await refreshDeviceStatus(true);

        stashSessionLicenseKeyForReceipt({
          userId,
          email: authData.user.email || cleanEmail,
          plainLicenseKey: null,
          autoDownload: true
        });
      }

      navigate('/companies');
    } catch (err: any) {
      const rawMsg = String(err?.message || 'Authentication failed.');
      let msg = rawMsg;
      if (rawMsg.includes('Failed to fetch') || rawMsg.includes('NetworkError') || err?.name === 'TypeError') {
        msg = 'Connection Error: Unable to reach server. Please check your internet connection.';
      } else if (rawMsg.toLowerCase().includes('invalid login credentials')) {
        msg = 'Invalid email or password. Please check your credentials, reset your password, or sign in with your License Activation Key.';
      } else if (rawMsg.toLowerCase().includes('email not confirmed')) {
        msg = 'Email address not yet confirmed. Please check your email inbox to verify your account.';
      } else {
        console.warn('Login notice:', rawMsg);
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  // Submit Signup — if a license key is provided, verify it via the license flow instead of starting a trial
  const handleSignupNext = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedKey = licenseKey.trim();
    if (trimmedKey) {
      await handleLicenseKeyLookup(trimmedKey);
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (!password || password.length < 6) {
      setError('Password must contain at least 6 characters.');
      return;
    }

    setLoading(true);
    await clearPreAuthFlags();
    setDeviceVerifiedSession(false);

    try {
      let activeUser: any = null;
      let activeSession: any = null;

      const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
        email: cleanEmail,
        password
      });

      if (signUpErr) {
        const errMsg = (signUpErr.message || '').toLowerCase();
        if (
          errMsg.includes('already registered') ||
          errMsg.includes('already exists') ||
          errMsg.includes('user already exists')
        ) {
          const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password
          });
          if (!signInErr && signInData?.user) {
            activeUser = signInData.user;
            activeSession = signInData.session;
          } else {
            setError('This email address is already registered. Please log in on the Login tab or use Forgot Password.');
            return;
          }
        } else {
          throw signUpErr;
        }
      } else {
        activeUser = signUpData?.user || null;
        activeSession = signUpData?.session || null;

        if (activeUser && !activeSession) {
          const { data: signInData } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password
          });
          if (signInData?.user) {
            activeUser = signInData.user;
            activeSession = signInData.session;
          }
        }
      }

      if (activeUser) {
        await ensureIDBUserScope(activeUser.id);

        const nowIso = activeUser.created_at || new Date().toISOString();
        const trialEnd = new Date(new Date(nowIso).getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();

        try {
          await supabase.from('users').upsert(
            {
              id: activeUser.id,
              email: cleanEmail,
              created_at: nowIso
            },
            { onConflict: 'id' }
          );

          // CRITICAL: ignoreDuplicates: true ensures existing accounts NEVER overwrite z_pin or trial metadata
          const { error: profInsertErr } = await supabase.from('profiles').upsert(
            {
              id: activeUser.id,
              full_name: cleanEmail.split('@')[0],
              trial_start: nowIso,
              trial_end: trialEnd,
              license_type: 'evaluation',
              license_status: 'active',
              created_at: nowIso
            },
            { onConflict: 'id', ignoreDuplicates: true }
          );
          if (profInsertErr) {
            await supabase.from('profiles').upsert(
              {
                id: activeUser.id,
                full_name: cleanEmail.split('@')[0],
                license_type: 'evaluation',
                license_status: 'active',
                created_at: nowIso
              },
              { onConflict: 'id', ignoreDuplicates: true }
            );
          }
        } catch (profErr) {
          console.warn('Account record sync note:', profErr);
        }

        await refreshDeviceStatus(true);

        stashSessionLicenseKeyForReceipt({
          userId: activeUser.id,
          email: cleanEmail,
          plainLicenseKey: null,
          autoDownload: true
        });
      }

      navigate('/companies');
    } catch (err: any) {
      const rawMsg = String(err?.message || 'Failed to initialize account.');
      let msg = rawMsg;
      if (rawMsg.includes('Failed to fetch') || rawMsg.includes('NetworkError') || err?.name === 'TypeError') {
        msg = 'Connection Error: Unable to reach server. Please check your internet connection.';
      } else {
        console.warn('Signup notice:', rawMsg);
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  // Forgot Password Action
  const handleForgotPwdSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotPwdEmail.trim()) return;
    setForgotPwdLoading(true);
    setForgotPwdMsg(null);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(forgotPwdEmail.trim());
      if (error) throw error;
      setForgotPwdMsg('Password recovery link sent! Please check your email inbox.');
    } catch (err: any) {
      setForgotPwdMsg(err.message || 'Failed to send recovery email.');
    } finally {
      setForgotPwdLoading(false);
    }
  };

  const hasLicenseKeyInput = licenseKey.trim().length > 0;
  const formattedPlanLabel = verifiedLicense
    ? `${verifiedLicense.plan === 'professional' ? 'Professional' : 'Standard'} · ${
        verifiedLicense.billingPeriod
          ? verifiedLicense.billingPeriod.charAt(0).toUpperCase() + verifiedLicense.billingPeriod.slice(1)
          : 'Licensed'
      }`
    : '';

  const isPinStep = authStep === 'license_zpin' && Boolean(verifiedLicense);

  return (
    <div className="min-h-screen bg-[#EEF0F4] dark:bg-slate-950 flex items-center justify-center p-4 sm:p-8 font-sans transition-colors">
      <div className="w-full max-w-[1000px] bg-white dark:bg-slate-900 border border-[#D4D7DF] dark:border-slate-800 rounded-[10px] shadow-[0_3px_0_0_rgba(15,23,42,0.06)] dark:shadow-[0_3px_0_0_rgba(0,0,0,0.45)] p-6 sm:p-[28px] transition-colors">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_520px] gap-6 md:gap-8 items-stretch min-h-[508px]">
          {/* Left Column (Brand & Secondary Actions) */}
          <div className="flex flex-col justify-between py-3 sm:py-4 pl-2 sm:pl-5 pr-2 text-left">
            {isPinStep ? (
              <>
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
                    onClick={() => resetLicenseFlow('login')}
                    className="text-[13.5px] font-normal text-[#EF4444] hover:text-[#DC2626] dark:text-rose-400 dark:hover:text-rose-300 cursor-pointer transition-colors"
                  >
                    Back to Sign in
                  </button>
                </div>
              </>
            ) : (
              <>
                <div>
                  <h1 className="text-[22px] sm:text-[24px] font-normal text-[#1E1E24] dark:text-slate-100 leading-[1.3] tracking-[-0.01em]">
                    Welcome to
                  </h1>
                  <h2 className="text-[34px] sm:text-[38px] font-bold text-primary dark:text-[var(--primary-on-dark)] leading-[1.15] tracking-[-0.02em] mt-1.5">
                    ZenterPrime
                  </h2>
                </div>

                <div className="mt-10 md:mt-0 space-y-3.5">
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowForgotPinModal(true)}
                      className="text-[13px] font-normal text-[#334155] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white cursor-pointer transition-colors"
                    >
                      Forgot Z-PIN ?{' '}
                      <span className="font-bold text-[#0F172A] dark:text-white">Reset</span>
                    </button>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotPwdEmail(verifiedLicense?.email || email);
                        setShowForgotPwdModal(true);
                      }}
                      className="inline-flex items-center bg-[#F1F3F7] hover:bg-[#E7E9F0] dark:bg-slate-800 dark:hover:bg-slate-700/80 text-[#334155] dark:text-slate-200 text-[13px] font-normal px-4 py-2.5 rounded-[5px] transition-colors cursor-pointer"
                    >
                      Forgot password ?{' '}
                      <span className="font-bold text-[#0F172A] dark:text-white ml-1">Reset</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Right Column (Inset Soft-Gray Form Card) */}
          <div className="bg-[#F4F5F8] dark:bg-slate-800/60 border border-[#E0E3EB] dark:border-slate-700/80 rounded-[8px] w-full min-h-[508px] p-6 sm:p-[34px] flex flex-col justify-between transition-colors">
            {(authStep === 'login' || authStep === 'signup') && (
              <div className="grid grid-cols-2 bg-[#ECEEF3] dark:bg-slate-900/70 p-[3px] rounded-[7px]">
                <button
                  type="button"
                  onClick={() => {
                    setAuthStep('login');
                    setError(null);
                  }}
                  className={`py-[10px] px-3 text-[13px] rounded-[5px] transition-all cursor-pointer whitespace-nowrap truncate ${
                    authStep === 'login'
                      ? 'bg-white dark:bg-slate-800 text-[#111827] dark:text-white font-medium shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                      : 'bg-transparent text-[#4B5563] dark:text-slate-400 hover:text-[#111827] dark:hover:text-slate-200 font-normal'
                  }`}
                >
                  Login to existing account
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAuthStep('signup');
                    setError(null);
                  }}
                  className={`py-[10px] px-3 text-[13px] rounded-[5px] transition-all cursor-pointer whitespace-nowrap truncate ${
                    authStep === 'signup'
                      ? 'bg-white dark:bg-slate-800 text-[#111827] dark:text-white font-medium shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                      : 'bg-transparent text-[#4B5563] dark:text-slate-400 hover:text-[#111827] dark:hover:text-slate-200 font-normal'
                  }`}
                >
                  Create new account
                </button>
              </div>
            )}

            {error && (
              <div className="p-3 mt-4 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-[12.5px] rounded-[6px] flex items-start gap-2 text-left">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                <span>{error}</span>
              </div>
            )}

            {/* FORM: Login */}
            {authStep === 'login' && (
              <form onSubmit={handleLoginSubmit} className="flex-1 flex flex-col justify-between mt-9 text-left">
                <div className="space-y-6">
                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-2 block">
                      Enter registered email
                    </label>
                    <input
                      type="email"
                      required={!hasLicenseKeyInput}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter email address"
                      className="zp-auth-input w-full h-[42px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-2 block">
                      Enter account password
                    </label>
                    <input
                      type="password"
                      required={!hasLicenseKeyInput}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your account password"
                      className="zp-auth-input w-full h-[42px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                    />
                  </div>

                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setShowLicenseField((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-[13px] font-normal text-primary dark:text-[var(--primary-on-dark)] hover:text-primary-dark cursor-pointer transition-colors"
                    >
                      <span>Already have a license / product key ?</span>
                      {showLicenseField ? (
                        <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      )}
                    </button>

                    {showLicenseField && (
                      <div className="mt-2.5">
                        <input
                          type="text"
                          value={licenseKey}
                          onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                          placeholder="Enter your license / product key"
                          className="zp-auth-input w-full h-[40px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13px] font-mono uppercase text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                        />
                        <p className="text-[12px] text-[#6B7280] dark:text-slate-400 mt-1.5 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                          <span>Enter your license key and click Get Started to set up your account.</span>
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-auto pt-8">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-[42px] bg-primary hover:bg-primary-dark text-white font-medium text-[13.5px] rounded-[5px] transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        <span>{hasLicenseKeyInput ? 'Verifying License Key...' : 'Signing In...'}</span>
                      </>
                    ) : (
                      <span>Get Started</span>
                    )}
                  </button>
                </div>
              </form>
            )}

            {/* FORM: Signup */}
            {authStep === 'signup' && (
              <form onSubmit={handleSignupNext} className="flex-1 flex flex-col justify-between mt-9 text-left">
                <div className="space-y-6">
                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-2 block">
                      Enter email address
                    </label>
                    <input
                      type="email"
                      required={!hasLicenseKeyInput}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter email address"
                      className="zp-auth-input w-full h-[42px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-2 block">
                      Create account password
                    </label>
                    <input
                      type="password"
                      required={!hasLicenseKeyInput}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a password (min 6 characters)"
                      className="zp-auth-input w-full h-[42px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                    />
                  </div>

                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setShowLicenseField((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-[13px] font-normal text-primary dark:text-[var(--primary-on-dark)] hover:text-primary-dark cursor-pointer transition-colors"
                    >
                      <span>Already have a license / product key ?</span>
                      {showLicenseField ? (
                        <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      )}
                    </button>

                    {showLicenseField && (
                      <div className="mt-2.5">
                        <input
                          type="text"
                          value={licenseKey}
                          onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                          placeholder="Enter your license / product key"
                          className="zp-auth-input w-full h-[40px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13px] font-mono uppercase text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                        />
                        <p className="text-[12px] text-[#6B7280] dark:text-slate-400 mt-1.5 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                          <span>Leave blank to start your 14-day free trial automatically.</span>
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-auto pt-8">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-[42px] bg-primary hover:bg-primary-dark text-white font-medium text-[13.5px] rounded-[5px] transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        <span>{hasLicenseKeyInput ? 'Verifying License Key...' : 'Creating Account...'}</span>
                      </>
                    ) : (
                      <span>Get Started</span>
                    )}
                  </button>
                </div>
              </form>
            )}

            {/* STEP 2: License Verified -> Setup Account Password */}
            {authStep === 'license_password' && verifiedLicense && (
              <form onSubmit={handleLicensePasswordSubmit} className="flex-1 flex flex-col justify-between text-left">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => resetLicenseFlow('login')}
                      className="inline-flex items-center gap-1.5 text-[13px] font-normal text-[#4B5563] dark:text-slate-400 hover:text-[#111827] dark:hover:text-slate-200 cursor-pointer transition-colors"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Sign In</span>
                    </button>
                    <span className="text-[12px] text-[#6B7280] dark:text-slate-400">
                      Step 1 of 2
                    </span>
                  </div>

                  <div>
                    <h3 className="text-[17px] font-semibold text-[#111827] dark:text-white tracking-tight">
                      Setup your account password
                    </h3>
                    <p className="text-[12.5px] text-[#6B7280] dark:text-slate-400 mt-0.5">
                      {formattedPlanLabel}
                    </p>
                  </div>

                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-1.5 block">
                      Licensed Account Email
                    </label>
                    <div className="w-full h-[42px] px-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 rounded-[6px] text-[13.5px] text-[#374151] dark:text-slate-200 flex items-center gap-2.5 select-all">
                      <Mail className="w-4 h-4 text-[#9CA3AF] shrink-0" />
                      <span className="truncate">{verifiedLicense.email}</span>
                    </div>
                  </div>

                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-1.5 block">
                      Create New Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="password"
                        required
                        autoFocus
                        minLength={8}
                        value={licensePassword}
                        onChange={(e) => setLicensePassword(e.target.value)}
                        placeholder="Min 8 chars, letters & numbers"
                        className="zp-auth-input w-full h-[42px] pl-10 pr-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200 mb-1.5 block">
                      Confirm Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={licenseConfirmPassword}
                        onChange={(e) => setLicenseConfirmPassword(e.target.value)}
                        placeholder="Re-enter your new password"
                        className="zp-auth-input w-full h-[42px] pl-10 pr-3.5 bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[13.5px] text-[#111827] dark:text-slate-100 placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary"
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-auto pt-6">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-[42px] bg-primary hover:bg-primary-dark text-white font-medium text-[13.5px] rounded-[5px] transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        <span>Validating Password...</span>
                      </>
                    ) : (
                      <span>Continue to Z-PIN</span>
                    )}
                  </button>
                </div>
              </form>
            )}

            {/* STEP 3: Confirm 4-Digit Z-PIN -> Animated Verify & Open Workspaces */}
            {authStep === 'license_zpin' && verifiedLicense && (
              <form onSubmit={handleLicenseZPinSubmit} className="flex-1 flex flex-col justify-between text-left">
                <div className="pt-12 sm:pt-[86px]">
                  <div className="flex items-center justify-between mb-3">
                    <label className="text-[13px] font-normal text-[#1F2937] dark:text-slate-200">
                      Setup / enter your 4-digit Security PIN
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setAuthStep('license_password');
                        setPinDigits(['', '', '', '']);
                        setPinBtnPhase('idle');
                        setError(null);
                      }}
                      className="text-[12px] text-[#6B7280] hover:text-[#111827] dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                    >
                      Back
                    </button>
                  </div>

                  <div className="flex items-center justify-start gap-3">
                    {pinDigits.map((digit, index) => (
                      <input
                        key={index}
                        ref={(el) => {
                          pinInputRefs.current[index] = el;
                        }}
                        type="password"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={4}
                        disabled={loading || pinCooldownSeconds > 0}
                        value={digit}
                        onChange={(e) => handlePinDigitChange(index, e.target.value)}
                        onKeyDown={(e) => handlePinKeyDown(index, e)}
                        placeholder="0"
                        aria-label={`Z-PIN digit ${index + 1}`}
                        className="zp-pin-input w-[48px] h-[44px] text-center font-medium bg-white dark:bg-slate-900 border border-[#ECEEF2] dark:border-slate-700 text-[#111827] dark:text-white placeholder:text-[#A3A8B4] dark:placeholder:text-slate-500 outline-none focus:border-primary disabled:opacity-50 tabular-nums"
                      />
                    ))}
                  </div>

                  {pinCooldownSeconds > 0 ? (
                    <p className="text-[12.5px] text-rose-600 dark:text-rose-400 mt-3">
                      Too many failed attempts. Try again in {pinCooldownSeconds}s.
                    </p>
                  ) : remainingPinAttempts !== null ? (
                    <p className="text-[12.5px] text-amber-600 dark:text-amber-400 mt-3">
                      {remainingPinAttempts} {remainingPinAttempts === 1 ? 'attempt' : 'attempts'} remaining.
                    </p>
                  ) : null}
                </div>

                <div className="mt-auto pt-8">
                  <PinVerifyButton
                    phase={pinBtnPhase}
                    disabled={loading || pinDigits.join('').length !== 4 || pinCooldownSeconds > 0}
                    lockedLabel={pinCooldownSeconds > 0 ? `Locked (${pinCooldownSeconds}s)` : null}
                  />
                </div>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Forgot Password Modal */}
      {showForgotPwdModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-sm w-full p-6 text-left shadow-xl border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Reset Account Password</h3>
              <button
                onClick={() => setShowForgotPwdModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 mb-4">
              Enter your registered email address to receive password reset instructions.
            </p>
            {forgotPwdMsg && (
              <div className="p-3 mb-4 bg-primary/10 border border-primary/25 text-primary dark:text-[var(--primary-on-dark)] text-xs rounded-xl">
                {forgotPwdMsg}
              </div>
            )}
            <form onSubmit={handleForgotPwdSubmit} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1 block">Registered Email</label>
                <input
                  type="email"
                  required
                  value={forgotPwdEmail}
                  onChange={(e) => setForgotPwdEmail(e.target.value)}
                  placeholder="your.email@example.com"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl text-xs outline-none focus:border-primary"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowForgotPwdModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={forgotPwdLoading}
                  className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-dark text-white rounded-lg shadow-sm flex items-center cursor-pointer disabled:opacity-50"
                >
                  {forgotPwdLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
                  <span>Send Reset Email</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Forgot Z-PIN Modal */}
      {showForgotPinModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-sm w-full p-6 text-left shadow-xl border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <KeyRound className="w-4 h-4" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Z-PIN Reset Information</h3>
              </div>
              <button
                onClick={() => setShowForgotPinModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="py-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                Your 4-digit Z-PIN is cryptographically stored to secure accounting ledgers on unknown or unregistered browsers.
              </p>
              <div className="p-3 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl space-y-1.5 text-[11.5px]">
                <p className="font-semibold text-slate-800 dark:text-slate-200">To reset or re-enroll your Z-PIN:</p>
                <ol className="list-decimal pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>Log in from an existing recognized browser where your device key is saved.</li>
                  <li>Navigate to <strong>Settings &gt; Registered Devices</strong>.</li>
                  <li>You can re-enroll your Z-PIN or revoke old devices.</li>
                </ol>
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowForgotPinModal(false)}
                className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-dark text-white rounded-lg cursor-pointer"
              >
                Understood
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Auth;
