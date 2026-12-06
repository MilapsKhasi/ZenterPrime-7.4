import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, AlertCircle, KeyRound, X, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import { supabase, setDeviceVerifiedSession } from '../lib/supabase';
import { ensureIDBUserScope } from '../lib/idb';
import { activateLicenseKey, clearAllAccountLicenseCache, validateLicenseKeyFormat } from '../lib/licensing';
import { useDeviceVerification } from '../context/DeviceVerificationContext';

type AuthStep = 'login' | 'signup';

const Auth = () => {
  const [authStep, setAuthStep] = useState<AuthStep>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showLicenseField, setShowLicenseField] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Forgot password & Forgot Z-PIN modals
  const [showForgotPwdModal, setShowForgotPwdModal] = useState(false);
  const [forgotPwdEmail, setForgotPwdEmail] = useState('');
  const [forgotPwdMsg, setForgotPwdMsg] = useState<string | null>(null);
  const [forgotPwdLoading, setForgotPwdLoading] = useState(false);

  const [showForgotPinModal, setShowForgotPinModal] = useState(false);

  const navigate = useNavigate();
  const { refreshDeviceStatus } = useDeviceVerification();

  React.useEffect(() => {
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

  const clearPreAuthFlags = async () => {
    localStorage.removeItem('use_offline_mode');
    localStorage.removeItem('zenter_investigation_mode');
    localStorage.removeItem('device_last_verified');
    await clearAllAccountLicenseCache();
    if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
      localStorage.removeItem('activeCompanyId');
      localStorage.removeItem('activeCompanyName');
    }
  };

  // Submit Login — delegates all Z-PIN setup vs verification checks to the authoritative DeviceVerificationContext + Gate
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }

    const trimmedKey = licenseKey.trim();
    if (trimmedKey) {
      const keyFormat = validateLicenseKeyFormat(trimmedKey);
      if (!keyFormat.valid) {
        setError(keyFormat.error || 'Invalid license key format.');
        return;
      }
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

      if (loginError) throw loginError;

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

        if (trimmedKey) {
          const activationRes = await activateLicenseKey(trimmedKey);
          if (!activationRes.success) {
            setError(activationRes.error || 'License key verification failed. Check your key or clear the field to sign in without activating.');
            return;
          }
        }

        if (trimmedKey) {
          const activationRes = await activateLicenseKey(trimmedKey);
          if (!activationRes.success) {
            setError(activationRes.error || 'Account created, but license key verification failed. Check the key or clear it to continue on your 14-day trial.');
            return;
          }
        }

        await refreshDeviceStatus(true);
      }

      navigate('/companies');
    } catch (err: any) {
      console.error('Login error:', err);
      let msg = err.message || 'Authentication failed.';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || err.name === 'TypeError') {
        msg = 'Connection Error: Unable to reach server. Please check your internet connection.';
      } else if (msg.includes('Invalid login credentials')) {
        msg = 'Invalid email or password. Please verify your credentials or create a new account.';
      } else if (msg.includes('Email not confirmed')) {
        msg = 'Email address not yet confirmed. Please check your email inbox to verify your account.';
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  // Submit Signup — creates or signs into existing matching account, safely ensures profile row without overwriting z_pin,
  // and lets DeviceVerificationGate present Z-PIN Setup (new account) or Z-PIN Entry (existing configured account).
  const handleSignupNext = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (!password || password.length < 6) {
      setError('Password must contain at least 6 characters.');
      return;
    }

    const trimmedKey = licenseKey.trim();
    if (trimmedKey) {
      const keyFormat = validateLicenseKeyFormat(trimmedKey);
      if (!keyFormat.valid) {
        setError(keyFormat.error || 'Invalid license key format.');
        return;
      }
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
      }

      navigate('/companies');
    } catch (err: any) {
      console.error('Signup error:', err);
      let msg = err.message || 'Failed to initialize account.';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || err.name === 'TypeError') {
        msg = 'Connection Error: Unable to reach server. Please check your internet connection.';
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

  return (
    <div className="min-h-screen bg-[#F0F2F6] dark:bg-slate-950 flex items-center justify-center p-4 sm:p-8 font-sans transition-colors">
      <div className="w-full max-w-[1040px] rounded-[15px] p-5 sm:p-7 transition-all duration-300 bg-[#1865E8] dark:bg-[#144bb3]">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch min-h-[500px]">
          {/* Left Column (Brand & Heading) */}
          <div className="md:col-span-5 flex flex-col justify-between py-6 px-4 sm:px-6 text-left">
            <div>
              <h1 className="text-white text-2xl sm:text-3xl font-medium tracking-tight">
                Welcome to
              </h1>
              <h2 className="text-white text-3xl sm:text-4xl font-bold tracking-tight mt-0.5">
                ZenterPrime
              </h2>
              <p className="text-white/80 text-xs sm:text-sm mt-4 font-normal">
                Your Digital Finance Desk
              </p>
            </div>

            <div className="mt-8 space-y-3">
              <div>
                <button
                  type="button"
                  onClick={() => setShowForgotPinModal(true)}
                  className="text-white/90 hover:text-white text-xs font-normal cursor-pointer transition-colors"
                >
                  Forgot Z-PIN ? <span className="underline font-bold">Reset</span>
                </button>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => {
                    setForgotPwdEmail(email);
                    setShowForgotPwdModal(true);
                  }}
                  className="bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 border border-transparent dark:border-slate-700/80 text-xs font-semibold px-6 py-3 rounded-xl shadow-sm transition-all cursor-pointer inline-block"
                >
                  Forgot Password ? <span className="text-[#1865E8] dark:text-blue-400 font-bold underline">Reset</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right Column (Inner Card Form) */}
          <div className="md:col-span-7 bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-[10px] w-[568px] max-w-full h-[500px] overflow-y-auto p-6 sm:p-10 flex flex-col justify-between transition-colors">
            <div>
              <div className="flex items-center gap-4 mb-8">
                <button
                  type="button"
                  onClick={() => {
                    setAuthStep('login');
                    setError(null);
                  }}
                  className={`text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                    authStep === 'login'
                      ? 'bg-[#1865E8] text-white px-7 py-2.5 rounded-xl shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white px-4 py-2.5'
                  }`}
                >
                  Login to Existing Account
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAuthStep('signup');
                    setError(null);
                  }}
                  className={`text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                    authStep === 'signup'
                      ? 'bg-[#1865E8] text-white px-7 py-2.5 rounded-xl shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white px-4 py-2.5'
                  }`}
                >
                  Create New Account
                </button>
              </div>

              {error && (
                <div className="p-3 mb-5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-xs rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                  <span>{error}</span>
                </div>
              )}

              {/* FORM: Login */}
              {authStep === 'login' && (
                <form onSubmit={handleLoginSubmit} className="space-y-6 text-left">
                  <div>
                    <label className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Enter Registered Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter email"
                      className="w-full px-4 py-3 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                    />
                  </div>

                  <div>
                    <label className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Enter Registered Account Password
                    </label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      className="w-full px-4 py-3 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                    />
                  </div>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowLicenseField((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1865E8] dark:text-blue-400 hover:text-[#1357CE] dark:hover:text-blue-300 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>Have a License Activation Key? (Optional)</span>
                      {showLicenseField ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>

                    {showLicenseField && (
                      <div className="mt-2.5">
                        <input
                          type="text"
                          value={licenseKey}
                          onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                          placeholder="Enter license key from ZenterPrime website (e.g. ZP-PRO-XXXX-XXXX)"
                          className="w-full px-4 py-2.5 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-xs font-mono uppercase text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                        />
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0" />
                          <span>Verified securely against your account email after login.</span>
                        </p>
                      </div>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3.5 bg-[#1865E8] hover:bg-[#1357CE] text-white font-semibold text-sm rounded-xl transition-all shadow-sm flex items-center justify-center cursor-pointer disabled:opacity-50 mt-6"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        <span>{licenseKey.trim() ? 'Verifying Account & License...' : 'Verifying Credentials...'}</span>
                      </>
                    ) : (
                      <span>Get Started &gt;</span>
                    )}
                  </button>
                </form>
              )}

              {/* FORM: Signup */}
              {authStep === 'signup' && (
                <form onSubmit={handleSignupNext} className="space-y-6 text-left">
                  <div>
                    <label className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Register Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Create or register with existing email"
                      className="w-full px-4 py-3 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                    />
                  </div>

                  <div>
                    <label className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2 block">
                      Register Account Password
                    </label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create or enter password (min 6 characters)"
                      className="w-full px-4 py-3 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                    />
                  </div>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowLicenseField((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1865E8] dark:text-blue-400 hover:text-[#1357CE] dark:hover:text-blue-300 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>Have a License Activation Key? (Optional)</span>
                      {showLicenseField ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>

                    {showLicenseField && (
                      <div className="mt-2.5">
                        <input
                          type="text"
                          value={licenseKey}
                          onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
                          placeholder="Enter license key from ZenterPrime website (e.g. ZP-STD-XXXX-XXXX)"
                          className="w-full px-4 py-2.5 bg-[#F2F4F8] dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 rounded-xl text-xs font-mono uppercase text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-[#1865E8] dark:focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800/90 transition-all"
                        />
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0" />
                          <span>Leave blank to start your 14-day free trial automatically.</span>
                        </p>
                      </div>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3.5 bg-[#1865E8] hover:bg-[#1357CE] text-white font-semibold text-sm rounded-xl transition-all shadow-sm flex items-center justify-center cursor-pointer mt-6 disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        <span>{licenseKey.trim() ? 'Activating Account & License...' : 'Checking Account...'}</span>
                      </>
                    ) : (
                      <span>Next &gt;</span>
                    )}
                  </button>
                </form>
              )}
            </div>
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
              <div className="p-3 mb-4 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300 text-xs rounded-xl">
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
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl text-xs outline-none focus:border-[#1865E8] dark:focus:border-blue-500"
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
                  className="px-4 py-2 text-xs font-semibold bg-[#1865E8] hover:bg-[#1357CE] text-white rounded-lg shadow-sm flex items-center cursor-pointer disabled:opacity-50"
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
                className="px-4 py-2 text-xs font-semibold bg-[#1865E8] hover:bg-[#1357CE] text-white rounded-lg cursor-pointer"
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
