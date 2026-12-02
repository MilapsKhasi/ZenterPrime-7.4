import { getMetaIDB, setMetaIDB, deleteMetaIDB, clearAllDataStoresIDB } from './idb';
import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase';
import { clearAllAccountLicenseCache } from './licensing';

export const BROWSER_VERIFICATION_KEY_NAME = 'browser_verification_key';

export interface RateLimitInfo {
  allowed: boolean;
  remainingAttempts: number;
  retryAfterSeconds?: number;
  lockedUntil?: string;
}

export interface DeviceCheckResult {
  success: boolean;
  retryable?: boolean;
  offlineVerified?: boolean;
  pinEnrolled: boolean;
  deviceVerified: boolean;
  deviceId?: string;
  deviceName?: string;
  rateLimit?: RateLimitInfo;
  error?: string;
}

export interface PinVerifyResult {
  verified: boolean;
  browser_verification_key?: string;
  deviceId?: string;
  deviceName?: string;
  remainingAttempts?: number;
  locked?: boolean;
  retryAfterSeconds?: number;
  lockedUntil?: string;
  error?: string;
}

export interface PinEnrollResult {
  success: boolean;
  alreadyEnrolled?: boolean;
  browser_verification_key?: string;
  deviceId?: string;
  deviceName?: string;
  error?: string;
}

export interface RegisteredDeviceItem {
  id: string;
  deviceName: string;
  createdAt: string;
  lastVerifiedAt: string;
  isRevoked: boolean;
  isCurrentDevice?: boolean;
}

async function resolveTargetUserId(userId?: string | null): Promise<string | null> {
  if (userId && userId.trim().length > 0) {
    return userId.trim();
  }
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.user?.id || null;
  } catch {
    return null;
  }
}

/**
 * 1. IndexedDB Browser Verification Key Persistence (Strictly scoped per user account)
 */
export async function getStoredBrowserVerificationKey(userId?: string | null): Promise<string | null> {
  const targetUserId = await resolveTargetUserId(userId);
  if (!targetUserId) {
    return null;
  }

  const scopedKeyName = `browser_verification_key_${targetUserId}`;
  try {
    const val = await getMetaIDB(scopedKeyName);
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  } catch (err) {
    console.warn('[DeviceAuth] Error reading scoped browser key from IndexedDB:', err);
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const localVal = localStorage.getItem(scopedKeyName);
      if (typeof localVal === 'string' && localVal.trim().length > 0) {
        setMetaIDB(scopedKeyName, localVal.trim()).catch(() => {});
        return localVal.trim();
      }
    }
  } catch (err) {
    console.warn('[DeviceAuth] Error reading scoped browser key from localStorage:', err);
  }

  return null;
}

export async function storeBrowserVerificationKey(key: string, userId?: string | null): Promise<void> {
  const cleanKey = key.trim();
  const targetUserId = await resolveTargetUserId(userId);
  if (!targetUserId || !cleanKey) {
    return;
  }

  const scopedKeyName = `browser_verification_key_${targetUserId}`;
  try {
    await setMetaIDB(scopedKeyName, cleanKey);
  } catch (err) {
    console.error('[DeviceAuth] Error saving scoped browser key to IndexedDB:', err);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(scopedKeyName, cleanKey);
    }
  } catch (err) {
    console.warn('[DeviceAuth] Error saving scoped browser key to localStorage:', err);
  }
}

export async function clearStoredBrowserVerificationKey(userId?: string | null): Promise<void> {
  const targetUserId = userId || (await resolveTargetUserId(null));
  if (targetUserId) {
    const scopedKeyName = `browser_verification_key_${targetUserId}`;
    try {
      await deleteMetaIDB(scopedKeyName);
    } catch {}
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(scopedKeyName);
      }
    } catch {}
  }

  // Clean up any legacy unscoped key left from prior versions
  try {
    await deleteMetaIDB(BROWSER_VERIFICATION_KEY_NAME);
  } catch {}
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(BROWSER_VERIFICATION_KEY_NAME);
    }
  } catch {}
}

/**
 * Helper to obtain the current active access token
 */
async function getAuthToken(): Promise<{ token: string | null; userId: string | null }> {
  try {
    const { data } = await supabase.auth.getSession();
    return {
      token: data?.session?.access_token || null,
      userId: data?.session?.user?.id || null
    };
  } catch {
    return { token: null, userId: null };
  }
}

function getElectronDeviceSecurity() {
  if (typeof window !== 'undefined' && window.electronAPI?.isElectron && window.electronAPI?.deviceSecurity) {
    return window.electronAPI.deviceSecurity;
  }
  return null;
}

function getClientDeviceDescription(): string {
  const isElectron =
    (typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron)) ||
    (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'));

  if (typeof navigator === 'undefined') {
    return isElectron ? 'ZenterPrime Desktop' : 'Desktop Browser';
  }
  const ua = navigator.userAgent;
  let browser = isElectron ? 'ZenterPrime Desktop' : 'Browser';
  if (!isElectron) {
    if (ua.includes('Firefox')) browser = 'Firefox';
    else if (ua.includes('Edg')) browser = 'Microsoft Edge';
    else if (ua.includes('Chrome')) browser = 'Google Chrome';
    else if (ua.includes('Safari')) browser = 'Apple Safari';
    else if (ua.includes('Opera') || ua.includes('OPR')) browser = 'Opera';
  }

  let os = 'OS';
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
  if (platform === 'win32' || ua.includes('Win')) os = 'Windows';
  else if (platform === 'darwin' || ua.includes('Mac')) os = 'macOS';
  else if (platform === 'linux' || ua.includes('Linux')) os = 'Linux';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

  return `${browser} on ${os}`;
}

/**
 * 2. Server API Operations (Fail-closed, no insecure client bypasses)
 */

interface ParsedApiResponse {
  data: any;
  rawText: string;
  contentType: string;
  isHtml: boolean;
}

async function parseJsonSafely(response: Response, endpoint: string): Promise<ParsedApiResponse> {
  const contentType = response.headers.get('content-type') || '';
  let rawText = '';
  try {
    rawText = await response.text();
  } catch (readErr) {
    console.warn(`[DeviceAuth] Failed reading response body from ${endpoint}:`, readErr);
    return { data: null, rawText: '', contentType, isHtml: false };
  }

  const trimmed = rawText.trim();
  const isHtml =
    contentType.toLowerCase().includes('text/html') ||
    trimmed.startsWith('<!') ||
    trimmed.toLowerCase().startsWith('<html');

  if (!trimmed) {
    return { data: null, rawText: '', contentType, isHtml };
  }

  try {
    const data = JSON.parse(trimmed);
    return { data, rawText, contentType, isHtml };
  } catch (parseErr) {
    console.warn(
      `[DeviceAuth] Non-JSON response from ${endpoint} (status=${response.status}, contentType=${contentType || 'unknown'}):`,
      trimmed.slice(0, 200),
      parseErr
    );
    return { data: null, rawText, contentType, isHtml };
  }
}

function formatUnexpectedResponseError(
  actionLabel: string,
  response: Response,
  parsed: ParsedApiResponse
): string {
  if (parsed.data?.error && typeof parsed.data.error === 'string') {
    return parsed.data.error;
  }
  if (parsed.isHtml || (response.ok && parsed.data === null)) {
    return `${actionLabel}: received an unexpected HTML/proxy response instead of the security API (HTTP ${response.status}). Please refresh the page and retry.`;
  }
  return `${actionLabel} (${response.status}).`;
}

export async function checkDeviceAuthorization(userId?: string | null): Promise<DeviceCheckResult> {
  const { token, userId: sessionUserId } = await getAuthToken();
  const effectiveUserId = userId || sessionUserId;
  if (!token || !effectiveUserId) {
    return {
      success: false,
      retryable: false,
      pinEnrolled: false,
      deviceVerified: false,
      error: 'Unauthenticated session'
    };
  }

  const browserKey = await getStoredBrowserVerificationKey(effectiveUserId);
  const electronSecurity = getElectronDeviceSecurity();

  if (electronSecurity) {
    try {
      const data = await electronSecurity.check({
        token,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON_KEY,
        browser_verification_key: browserKey,
        offlineHint: typeof navigator !== 'undefined' && !navigator.onLine
      });
      if (data && data.success) {
        return data as DeviceCheckResult;
      }
      return {
        success: false,
        retryable: Boolean(data?.retryable ?? true),
        pinEnrolled: false,
        deviceVerified: false,
        error: data?.error || 'Device security check failed. Please retry.'
      };
    } catch (err: any) {
      console.warn('[DeviceAuth] Electron IPC check error:', err);
      return {
        success: false,
        retryable: true,
        pinEnrolled: false,
        deviceVerified: false,
        error: 'Unable to reach desktop device security service. Please retry.'
      };
    }
  }

  try {
    const response = await fetch('/api/auth/device/check', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        browser_verification_key: browserKey
      })
    });

    const parsed = await parseJsonSafely(response, '/api/auth/device/check');
    const data = parsed.data;

    if (response.ok && data && data.success) {
      return data as DeviceCheckResult;
    }

    const isHtmlOrMalformedOk = parsed.isHtml || (response.ok && data === null);

    return {
      success: false,
      retryable: response.status >= 500 || isHtmlOrMalformedOk || Boolean(data?.retryable),
      pinEnrolled: false,
      deviceVerified: false,
      error: formatUnexpectedResponseError('Device security check failed', response, parsed)
    };
  } catch (err: any) {
    console.warn('[DeviceAuth] Server check network error:', err);
    return {
      success: false,
      retryable: true,
      pinEnrolled: false,
      deviceVerified: false,
      error: 'Unable to reach device security service. Please retry.'
    };
  }
}

export async function verifyZPinWithServer(pin: string, userId?: string | null): Promise<PinVerifyResult> {
  const { token, userId: sessionUserId } = await getAuthToken();
  const effectiveUserId = userId || sessionUserId;
  if (!token || !effectiveUserId) {
    return { verified: false, error: 'Authentication session expired. Please sign in again.' };
  }

  const electronSecurity = getElectronDeviceSecurity();
  if (electronSecurity) {
    try {
      const data = await electronSecurity.verifyPin({
        token,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON_KEY,
        pin,
        deviceName: getClientDeviceDescription()
      });
      if (data?.verified) {
        if (data.browser_verification_key) {
          await storeBrowserVerificationKey(data.browser_verification_key, effectiveUserId);
        }
        return data as PinVerifyResult;
      }
      return {
        verified: false,
        error: data?.error || 'Incorrect PIN',
        remainingAttempts: data?.remainingAttempts,
        locked: data?.locked,
        retryAfterSeconds: data?.retryAfterSeconds,
        lockedUntil: data?.lockedUntil
      };
    } catch (err: any) {
      console.error('[DeviceAuth] Electron IPC verify error:', err);
      return { verified: false, error: 'Unable to reach desktop verification service. Please retry.' };
    }
  }

  try {
    const response = await fetch('/api/auth/device/verify-pin', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        pin,
        deviceName: getClientDeviceDescription()
      })
    });

    const parsed = await parseJsonSafely(response, '/api/auth/device/verify-pin');
    const data = parsed.data;

    if (response.ok && data?.verified) {
      if (data.browser_verification_key) {
        await storeBrowserVerificationKey(data.browser_verification_key, effectiveUserId);
      }
      return data as PinVerifyResult;
    }

    return {
      verified: false,
      error:
        data?.error ||
        (parsed.isHtml || (response.ok && data === null)
          ? formatUnexpectedResponseError('Z-PIN verification failed', response, parsed)
          : 'Incorrect PIN'),
      remainingAttempts: data?.remainingAttempts,
      locked: data?.locked,
      retryAfterSeconds: data?.retryAfterSeconds,
      lockedUntil: data?.lockedUntil
    };
  } catch (err: any) {
    console.error('[DeviceAuth] Server verify error:', err);
    return { verified: false, error: 'Unable to reach verification server. Please retry.' };
  }
}

export async function enrollZPinWithServer(pin: string, confirmPin: string, userId?: string | null): Promise<PinEnrollResult> {
  if (pin !== confirmPin) {
    return { success: false, error: 'Z-PIN and confirmation PIN do not match.' };
  }
  if (!/^\d{4}$/.test(pin.trim())) {
    return { success: false, error: 'Z-PIN must contain exactly 4 numeric digits.' };
  }

  const { token, userId: sessionUserId } = await getAuthToken();
  const effectiveUserId = userId || sessionUserId;
  if (!token || !effectiveUserId) {
    return { success: false, error: 'Authentication session expired. Please sign in again.' };
  }

  const electronSecurity = getElectronDeviceSecurity();
  if (electronSecurity) {
    try {
      const data = await electronSecurity.enrollPin({
        token,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON_KEY,
        pin,
        confirmPin,
        deviceName: getClientDeviceDescription()
      });
      if (data?.success) {
        if (data.browser_verification_key) {
          await storeBrowserVerificationKey(data.browser_verification_key, effectiveUserId);
        }
        return data as PinEnrollResult;
      }
      return {
        success: false,
        alreadyEnrolled: Boolean(data?.alreadyEnrolled),
        error: data?.error || 'Failed to configure Z-PIN. Please retry.'
      };
    } catch (err: any) {
      console.error('[DeviceAuth] Electron IPC enroll error:', err);
      return { success: false, error: 'Unable to reach desktop security service during PIN setup.' };
    }
  }

  try {
    const response = await fetch('/api/auth/device/enroll-pin', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        pin,
        confirmPin,
        deviceName: getClientDeviceDescription()
      })
    });

    const parsed = await parseJsonSafely(response, '/api/auth/device/enroll-pin');
    const data = parsed.data;

    if (response.ok && data?.success) {
      if (data.browser_verification_key) {
        await storeBrowserVerificationKey(data.browser_verification_key, effectiveUserId);
      }
      return data as PinEnrollResult;
    }

    if (response.ok && !data?.success) {
      console.warn('[DeviceAuth] Unexpected HTTP 200 during enroll-pin without success=true:', {
        status: response.status,
        contentType: parsed.contentType,
        data,
        rawSnippet: parsed.rawText.slice(0, 200)
      });
    }

    return {
      success: false,
      alreadyEnrolled: Boolean(data?.alreadyEnrolled),
      error: formatUnexpectedResponseError('Failed to configure Z-PIN', response, parsed)
    };
  } catch (err: any) {
    console.error('[DeviceAuth] Server enroll error:', err);
    return { success: false, error: 'Unable to reach security server during PIN setup.' };
  }
}

export async function listUserDevices(): Promise<RegisteredDeviceItem[]> {
  const { token, userId: currentUserId } = await getAuthToken();
  const currentLocalKey = await getStoredBrowserVerificationKey(currentUserId);
  const currentClientDesc = getClientDeviceDescription();

  let devices: RegisteredDeviceItem[] = [];

  // 1. Try Electron IPC or server endpoint
  if (token) {
    const electronSecurity = getElectronDeviceSecurity();
    if (electronSecurity) {
      try {
        const res = await electronSecurity.list({
          token,
          supabaseUrl: SUPABASE_URL,
          supabaseAnonKey: SUPABASE_ANON_KEY
        });
        if (res?.success && Array.isArray(res.devices)) {
          devices = res.devices;
        }
      } catch {}
    } else {
      try {
        const res = await fetch('/api/auth/device/list', {
          method: 'GET',
          credentials: 'same-origin',
          headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`
          }
        });
        if (res.ok) {
          const parsed = await parseJsonSafely(res, '/api/auth/device/list');
          if (Array.isArray(parsed.data?.devices)) {
            devices = parsed.data.devices;
          }
        }
      } catch {}
    }
  }

  // 2. Direct Supabase fallback if server list returned empty
  if (devices.length === 0 && currentUserId) {
    try {
      const { data: verifs, error } = await supabase
        .from('login_verifications')
        .select('id, device_name, created_at, last_verified_at, expires_at, browser_verification_key')
        .eq('user_id', currentUserId)
        .order('created_at', { ascending: false });

      if (!error && verifs && verifs.length > 0) {
        devices = verifs.map((v: any) => ({
          id: v.id,
          deviceName: v.device_name || 'Authorized Browser',
          createdAt: v.created_at || v.last_verified_at || new Date().toISOString(),
          lastVerifiedAt: v.last_verified_at || v.created_at || new Date().toISOString(),
          isRevoked: false,
          isCurrentDevice: currentLocalKey ? v.browser_verification_key === currentLocalKey : false
        }));
      }
    } catch (e) {
      console.warn('[DeviceAuth] Direct Supabase device query error:', e);
    }
  }

  // 3. Clean and mark current browser session
  let foundCurrent = false;
  const cleaned: RegisteredDeviceItem[] = [];
  const seenActiveNames = new Set<string>();

  for (const d of devices) {
    let isCurrent = Boolean(d.isCurrentDevice);
    if (!isCurrent && !foundCurrent && currentLocalKey) {
      if (d.deviceName === currentClientDesc && !d.isRevoked) {
        isCurrent = true;
      }
    }
    if (isCurrent) foundCurrent = true;

    const dedupeKey = `${d.deviceName}_${d.isRevoked}`;
    if (!seenActiveNames.has(dedupeKey) || d.isRevoked) {
      seenActiveNames.add(dedupeKey);
      cleaned.push({
        ...d,
        isCurrentDevice: isCurrent
      });
    }
  }

  if (!foundCurrent && cleaned.length > 0) {
    const activeMatch = cleaned.find(d => !d.isRevoked && d.deviceName === currentClientDesc) || cleaned[0];
    if (activeMatch) {
      activeMatch.isCurrentDevice = true;
    }
  }

  return cleaned;
}

export async function revokeUserDevice(deviceId: string): Promise<boolean> {
  const { token, userId: effectiveUserId } = await getAuthToken();

  if (token) {
    const electronSecurity = getElectronDeviceSecurity();
    if (electronSecurity) {
      try {
        await electronSecurity.revoke({
          token,
          supabaseUrl: SUPABASE_URL,
          supabaseAnonKey: SUPABASE_ANON_KEY,
          deviceId
        });
      } catch {}
    } else {
      try {
        await fetch('/api/auth/device/revoke', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ deviceId })
        });
      } catch {}
    }
  }

  try {
    if (effectiveUserId) {
      await supabase
        .from('login_verifications')
        .delete()
        .eq('id', deviceId)
        .eq('user_id', effectiveUserId);
    }
  } catch (e) {
    console.warn('[DeviceAuth] Direct Supabase delete note:', e);
  }

  return true;
}

/**
 * Universal sign out helper that cleanly revokes this browser session's verification key,
 * purges all user/workspace/offline/auth storage across localStorage, sessionStorage & IndexedDB,
 * signs out of Supabase, and navigates to #/login so subsequent logins require Z-PIN verification.
 */
export async function performAppSignOut(): Promise<void> {
  let token: string | null = null;
  let userId: string | null = null;
  let storedKey: string | null = null;

  try {
    const authInfo = await getAuthToken();
    token = authInfo.token;
    userId = authInfo.userId;
    if (userId) {
      storedKey = await getStoredBrowserVerificationKey(userId);
    }
  } catch {}

  // Best-effort revoke current browser verification credential so next login prompts Enter Z-PIN
  if (token && storedKey) {
    const electronSecurity = getElectronDeviceSecurity();
    if (electronSecurity) {
      try {
        await Promise.race([
          electronSecurity.revoke({
            token,
            supabaseUrl: SUPABASE_URL,
            supabaseAnonKey: SUPABASE_ANON_KEY,
            browser_verification_key: storedKey
          }),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch {}
    } else {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        await fetch('/api/auth/device/revoke', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ browser_verification_key: storedKey }),
          signal: controller.signal
        });
        clearTimeout(timeout);
      } catch {}
    }
  }

  await clearStoredBrowserVerificationKey(userId);
  await clearAllAccountLicenseCache(userId);
  await clearAllDataStoresIDB();

  try {
    if (typeof window !== 'undefined') {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith('sb-') ||
            k.includes('supabase') ||
            k.includes('local_session_user') ||
            k.includes('use_offline_mode') ||
            k.includes('activeCompany') ||
            k.startsWith('local_db_') ||
            k === 'offline_pending_ops_queue' ||
            k === 'device_last_verified' ||
            k === 'active_idb_user_id' ||
            k.startsWith('browser_verification_key') ||
            k.startsWith('zenter_') ||
            k.includes('auth-token'))
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {}
      });
      try {
        sessionStorage.clear();
      } catch {}
    }
  } catch (e) {
    console.warn('[SignOut] Error clearing storage:', e);
  }

  try {
    await supabase.auth.signOut();
  } catch (e) {
    console.warn('[SignOut] Error during supabase.auth.signOut:', e);
  }

  // Navigate cleanly via HashRouter to #/login
  if (typeof window !== 'undefined') {
    window.location.hash = '#/login';
  }
}
