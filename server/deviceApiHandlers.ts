import type { IncomingMessage, ServerResponse } from 'http';
import { createClient } from '@supabase/supabase-js';
import { resolveSupabaseClientConfig } from '../lib/supabaseConfig.js';
import {
  validatePinFormat,
  getRateLimitStatus,
  recordFailedPinAttempt,
  recordSuccessfulPinVerification,
  getUserPinRecord,
  enrollUserPin,
  encodePinForStorageAsync,
  verifyStoredPinAsync,
  generateDeviceCredential,
  registerDeviceForUser,
  verifyDeviceCredential,
  revokeDevice,
  revokeDeviceByKey,
  listUserDevices
} from './deviceSecurity.js';

export type ApiRequest = IncomingMessage & {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

export type ApiResponse = ServerResponse & {
  status?: (statusCode: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

interface AuthContext {
  userId: string;
  email: string;
  token: string;
}

const MAX_BODY_BYTES = 16 * 1024;

function getServerSupabaseConfig(): { url: string; anonKey: string } {
  const rawUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const rawKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
  const { url, anonKey } = resolveSupabaseClientConfig(rawUrl, rawKey);
  return { url, anonKey };
}

function getAnonSupabase() {
  const { url, anonKey } = getServerSupabaseConfig();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

function getUserSupabase(token: string) {
  const { url, anonKey } = getServerSupabaseConfig();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  });
}

function sendJson(res: ApiResponse, statusCode: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  if (typeof res.status === 'function') {
    const target = res.status(statusCode);
    if (typeof target?.json === 'function') {
      target.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function enforceMethod(req: ApiRequest, res: ApiResponse, allowedMethod: 'GET' | 'POST'): boolean {
  const method = (req.method || '').toUpperCase();
  if (method !== allowedMethod) {
    sendJson(
      res,
      405,
      { error: `Method ${method || 'UNKNOWN'} not allowed. Use ${allowedMethod}.` },
      { Allow: allowedMethod }
    );
    return false;
  }
  return true;
}

async function parseJsonBody(req: ApiRequest): Promise<Record<string, any> | null> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body as Record<string, any>;
    }
    const rawStr = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (!rawStr.trim()) return {};
    try {
      const parsed = JSON.parse(rawStr);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  return await new Promise<Record<string, any> | null>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (val: Record<string, any> | null) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        finish(null);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        finish(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null);
      } catch {
        finish(null);
      }
    });

    req.on('error', () => finish(null));
  });
}

async function authenticateRequest(req: ApiRequest, res: ApiResponse): Promise<AuthContext | null> {
  const rawAuth = req.headers.authorization ?? req.headers.Authorization;
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;

  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    sendJson(res, 401, { error: 'Unauthorized: Missing or malformed Authorization header.' });
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    sendJson(res, 401, { error: 'Unauthorized: Missing session token.' });
    return null;
  }

  try {
    const supabase = getAnonSupabase();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      sendJson(res, 401, { error: 'Unauthorized: Invalid or expired session token.' });
      return null;
    }

    return {
      userId: data.user.id,
      email: data.user.email || '',
      token
    };
  } catch {
    sendJson(res, 401, { error: 'Unauthorized: Token verification failed.' });
    return null;
  }
}

/* ========================================================================== */
/* 1. POST /api/auth/device/check                                             */
/* ========================================================================== */

export async function handleDeviceCheck(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforceMethod(req, res, 'POST')) return;

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const { userId, token } = auth;
    const userClient = getUserSupabase(token);
    const { browser_verification_key } = body;

    let zPin: string | null = null;
    let profilesDbSucceeded = false;
    let profilesDbError: any = null;

    try {
      const { data: profile, error: profErr } = await userClient
        .from('profiles')
        .select('z_pin')
        .eq('id', userId)
        .maybeSingle();

      if (!profErr) {
        profilesDbSucceeded = true;
        zPin = (profile && profile.z_pin && profile.z_pin.trim().length > 0) ? profile.z_pin.trim() : null;
      } else {
        profilesDbError = profErr;
        console.warn('[Check] Supabase profiles query error:', profErr.message);
      }
    } catch (e: any) {
      profilesDbError = e;
      console.warn('[Check] Could not read profiles.z_pin from Supabase:', e);
    }

    if (!zPin) {
      const pinRecord = getUserPinRecord(userId);
      if (pinRecord) {
        zPin = `scrypt:${pinRecord.salt}:${pinRecord.pinHash}`;
      }
    }

    // Fail closed if Supabase profiles query failed AND local store has no record
    if (!profilesDbSucceeded && !zPin) {
      sendJson(res, 500, {
        success: false,
        retryable: true,
        error: profilesDbError?.message || 'Unable to verify Z-PIN status from database. Please retry.'
      });
      return;
    }

    const pinEnrolled = Boolean(zPin && zPin.trim().length > 0);
    const isLegacyAccount = !pinEnrolled;
    const rateStatus = getRateLimitStatus(userId);

    let deviceVerified = false;
    let matchedDeviceId: string | undefined = undefined;
    let matchedDeviceName: string | undefined = undefined;

    if (pinEnrolled && browser_verification_key && typeof browser_verification_key === 'string') {
      const cleanKey = browser_verification_key.trim();
      let lvQuerySucceeded = false;
      try {
        const { data: verifications, error: lvErr } = await userClient
          .from('login_verifications')
          .select('id, device_name, expires_at')
          .eq('user_id', userId)
          .eq('browser_verification_key', cleanKey)
          .limit(1);

        if (!lvErr) {
          lvQuerySucceeded = true;
          if (verifications && verifications.length > 0) {
            const rec = verifications[0];
            const isExpired = rec.expires_at && new Date(rec.expires_at).getTime() < Date.now();
            if (!isExpired) {
              deviceVerified = true;
              matchedDeviceId = rec.id;
              matchedDeviceName = rec.device_name || 'Authorized Browser';
            }
          }
        }
      } catch (e) {
        console.warn('[Check] login_verifications lookup note:', e);
      }

      if (!deviceVerified && !lvQuerySucceeded) {
        const localResult = await verifyDeviceCredential(userId, cleanKey);
        if (localResult.verified) {
          deviceVerified = true;
          matchedDeviceId = localResult.deviceId;
          matchedDeviceName = localResult.deviceName;
        }
      }
    }

    sendJson(res, 200, {
      success: true,
      pinEnrolled,
      deviceVerified,
      isLegacyAccount,
      deviceId: matchedDeviceId,
      deviceName: matchedDeviceName,
      rateLimit: rateStatus
    });
  } catch (err: any) {
    console.error('[API /check] Error:', err);
    sendJson(res, 500, { error: 'Internal server error checking device status.' });
  }
}

/* ========================================================================== */
/* 2. POST /api/auth/device/verify-pin                                        */
/* ========================================================================== */

export async function handleVerifyPin(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforceMethod(req, res, 'POST')) return;

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { verified: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const { userId, token } = auth;
    const userClient = getUserSupabase(token);
    const { pin, deviceName } = body;

    const rateStatus = getRateLimitStatus(userId);
    if (!rateStatus.allowed) {
      sendJson(res, 429, {
        verified: false,
        error: `Too many failed attempts. Device verification is temporarily locked. Please wait ${rateStatus.retryAfterSeconds} seconds.`,
        locked: true,
        retryAfterSeconds: rateStatus.retryAfterSeconds,
        lockedUntil: rateStatus.lockedUntil,
        remainingAttempts: 0
      });
      return;
    }

    const formatCheck = validatePinFormat(pin);
    if (!formatCheck.isValid) {
      const failResult = await recordFailedPinAttempt(userId);
      sendJson(res, 400, {
        verified: false,
        error: 'Incorrect PIN',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    let storedPin: string | null = null;
    let profilesDbSucceeded = false;
    try {
      const { data: profile, error } = await userClient
        .from('profiles')
        .select('z_pin')
        .eq('id', userId)
        .maybeSingle();

      if (!error) {
        profilesDbSucceeded = true;
        if (profile?.z_pin && profile.z_pin.trim().length > 0) {
          storedPin = profile.z_pin.trim();
        }
      } else {
        console.warn('[Verify] Profiles read error:', error.message);
      }
    } catch (e) {
      console.warn('[Verify] Profiles read note:', e);
    }

    if (!storedPin) {
      const pinRecord = getUserPinRecord(userId);
      if (pinRecord) {
        storedPin = `scrypt:${pinRecord.salt}:${pinRecord.pinHash}`;
      }
    }

    if (!profilesDbSucceeded && !storedPin) {
      sendJson(res, 500, {
        verified: false,
        retryable: true,
        error: 'Unable to verify Z-PIN against database. Please retry.'
      });
      return;
    }

    if (!storedPin) {
      sendJson(res, 400, {
        verified: false,
        pinEnrolled: false,
        error: 'No Z-PIN enrolled for this account. Please complete PIN setup first.'
      });
      return;
    }

    const isMatch = await verifyStoredPinAsync(pin.trim(), storedPin);

    if (!isMatch) {
      const failResult = await recordFailedPinAttempt(userId);
      sendJson(res, 401, {
        verified: false,
        error: 'Incorrect PIN',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    await recordSuccessfulPinVerification(userId);

    const friendlyName = (typeof deviceName === 'string' && deviceName.trim())
      ? deviceName.trim().slice(0, 80)
      : 'Authorized Browser';

    const rawVerificationKey = generateDeviceCredential();
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
      await userClient
        .from('login_verifications')
        .insert({
          user_id: userId,
          browser_verification_key: rawVerificationKey,
          device_name: friendlyName,
          created_at: new Date().toISOString(),
          last_verified_at: new Date().toISOString(),
          expires_at: expiresAt
        });
    } catch (lvErr) {
      console.warn('[Verify] login_verifications insert note:', lvErr);
    }

    const { deviceId } = await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

    sendJson(res, 200, {
      verified: true,
      browser_verification_key: rawVerificationKey,
      deviceId,
      deviceName: friendlyName
    });
  } catch (err: any) {
    console.error('[API /verify-pin] Error:', err);
    sendJson(res, 500, { error: 'Internal server error verifying PIN.' });
  }
}

/* ========================================================================== */
/* 3. POST /api/auth/device/enroll-pin                                        */
/* ========================================================================== */

export async function handleEnrollPin(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforceMethod(req, res, 'POST')) return;

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const { userId, email, token } = auth;
    const userClient = getUserSupabase(token);
    const { pin, confirmPin, deviceName } = body;

    const formatCheck = validatePinFormat(pin);
    if (!formatCheck.isValid) {
      sendJson(res, 400, { error: formatCheck.error });
      return;
    }

    if (pin !== confirmPin) {
      sendJson(res, 400, { error: 'Z-PIN and confirmation PIN do not match.' });
      return;
    }

    let existingProf: { z_pin?: string | null } | null = null;
    try {
      const { data, error: checkErr } = await userClient
        .from('profiles')
        .select('z_pin')
        .eq('id', userId)
        .maybeSingle();

      if (checkErr) {
        console.warn('[Enroll] Could not check existing profile:', checkErr.message);
        sendJson(res, 500, {
          success: false,
          retryable: true,
          error: `Unable to verify existing account PIN state (${checkErr.message}). Please retry.`
        });
        return;
      }
      existingProf = data;
    } catch {
      sendJson(res, 500, {
        success: false,
        retryable: true,
        error: 'Unable to verify existing account PIN state. Please retry.'
      });
      return;
    }

    const existingLocalPin = getUserPinRecord(userId);
    if ((existingProf?.z_pin && existingProf.z_pin.trim().length > 0) || existingLocalPin) {
      sendJson(res, 409, {
        success: false,
        alreadyEnrolled: true,
        error: 'Z-PIN is already configured for this account. Please enter your existing Z-PIN.'
      });
      return;
    }

    const cleanPin = pin.trim();
    const encodedPinRecord = await encodePinForStorageAsync(cleanPin);

    let dbSaved = false;
    let lastDbErrorMessage = '';

    if (existingProf) {
      try {
        const { data: updatedRow, error: updOnlyErr } = await userClient
          .from('profiles')
          .update({ z_pin: encodedPinRecord })
          .eq('id', userId)
          .select('id')
          .maybeSingle();

        if (!updOnlyErr && updatedRow?.id) {
          dbSaved = true;
        } else if (updOnlyErr) {
          lastDbErrorMessage = updOnlyErr.message;
          console.warn('[Enroll] profiles update error:', updOnlyErr.message);
        }
      } catch (e: any) {
        lastDbErrorMessage = e?.message || 'Profile update failed';
        console.warn('[Enroll] profiles update exception:', e);
      }
    }

    if (!dbSaved) {
      try {
        let meta: any = null;
        try {
          const { data: metaRow } = await userClient
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .maybeSingle();
          meta = metaRow;
        } catch {}

        const now = new Date();
        const trialStart = now.toISOString();
        const finalStart = meta?.created_at || meta?.trial_start || trialStart;
        const finalEnd =
          meta?.trial_end ||
          new Date(new Date(finalStart).getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();

        const rawDevFlag = meta?.is_developer;
        const isDevFlag =
          rawDevFlag === true ||
          rawDevFlag === 1 ||
          (typeof rawDevFlag === 'string' &&
            ['true', 'yes', 'y', 't', '1'].includes(rawDevFlag.trim().toLowerCase()));
        const isDevProfile =
          isDevFlag ||
          String(meta?.license_type || '').trim().toLowerCase() === 'developer';
        const existingLicenseType = meta?.license_type || 'evaluation';
        const isPaidOrDevType =
          isDevProfile ||
          ['developer', 'standard', 'advanced', 'professional'].includes(
            String(existingLicenseType).trim().toLowerCase()
          );
        const preservedStatus = isDevProfile
          ? 'active'
          : isPaidOrDevType && meta?.license_status
          ? meta.license_status
          : meta?.license_status || (new Date(finalEnd).getTime() > Date.now() ? 'active' : 'expired');

        const basePayload: Record<string, any> = {
          id: userId,
          full_name: meta?.full_name || (email || '').split('@')[0] || 'User',
          z_pin: encodedPinRecord,
          license_type: existingLicenseType,
          license_status: preservedStatus
        };

        const fullPayload: Record<string, any> = {
          ...basePayload,
          trial_start: finalStart,
          trial_end: finalEnd
        };

        const { error: updErr } = await userClient
          .from('profiles')
          .upsert(fullPayload, { onConflict: 'id' });

        if (!updErr) {
          dbSaved = true;
        } else {
          lastDbErrorMessage = updErr.message;
          console.warn('[Enroll] profiles upsert note, retrying compatible payload:', updErr.message);
          const { error: compatErr } = await userClient
            .from('profiles')
            .upsert(basePayload, { onConflict: 'id' });
          if (!compatErr) {
            dbSaved = true;
          } else {
            lastDbErrorMessage = compatErr.message;
            console.warn('[Enroll] profiles compatible upsert note, trying minimal z_pin upsert:', compatErr.message);
            const { error: minErr } = await userClient
              .from('profiles')
              .upsert({ id: userId, z_pin: encodedPinRecord }, { onConflict: 'id' });
            if (!minErr) {
              dbSaved = true;
            } else {
              lastDbErrorMessage = minErr.message;
              console.warn('[Enroll] profiles minimal upsert error:', minErr.message);
            }
          }
        }
      } catch (err: any) {
        lastDbErrorMessage = err?.message || 'Profile upsert failed';
        console.warn('[Enroll] profiles table update note:', err);
      }
    }

    if (!dbSaved) {
      sendJson(res, 500, {
        success: false,
        retryable: true,
        error: lastDbErrorMessage
          ? `Failed to persist Z-PIN to account profile (${lastDbErrorMessage}). Please run z_pin_migration.sql in Supabase and retry.`
          : 'Failed to persist Z-PIN to account profile. Please ensure database permissions/schema are configured and retry.'
      });
      return;
    }

    await enrollUserPin(userId, email, cleanPin);

    const rawVerificationKey = generateDeviceCredential();
    const friendlyName = (typeof deviceName === 'string' && deviceName.trim())
      ? deviceName.trim().slice(0, 80)
      : 'Authorized Browser';

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
      await userClient
        .from('login_verifications')
        .insert({
          user_id: userId,
          browser_verification_key: rawVerificationKey,
          device_name: friendlyName,
          created_at: new Date().toISOString(),
          last_verified_at: new Date().toISOString(),
          expires_at: expiresAt
        });
    } catch (lvErr) {
      console.warn('[Enroll] login_verifications insert note:', lvErr);
    }

    const { deviceId } = await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

    sendJson(res, 200, {
      success: true,
      browser_verification_key: rawVerificationKey,
      deviceId,
      deviceName: friendlyName
    });
  } catch (err: any) {
    console.error('[API /enroll-pin] Error:', err);
    sendJson(res, 500, { error: 'Internal server error enrolling Z-PIN.' });
  }
}

/* ========================================================================== */
/* 4. GET /api/auth/device/list                                               */
/* ========================================================================== */

export async function handleListDevices(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforceMethod(req, res, 'GET')) return;

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const { userId, token } = auth;

    let userDevices: Array<{
      id: string;
      deviceName: string;
      createdAt: string;
      lastVerifiedAt: string;
      isRevoked: boolean;
    }> = [];

    if (token) {
      try {
        const userClient = getUserSupabase(token);
        const { data: verifs, error: verifErr } = await userClient
          .from('login_verifications')
          .select('id, device_name, created_at, last_verified_at, expires_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: false });

        if (!verifErr && Array.isArray(verifs) && verifs.length > 0) {
          const now = Date.now();
          const validVerifs = verifs.filter((v: any) => {
            if (!v.expires_at) return true;
            return new Date(v.expires_at).getTime() > now;
          });

          userDevices = validVerifs.map((v: any) => ({
            id: v.id,
            deviceName: v.device_name || 'Authorized Browser',
            createdAt: v.created_at || v.last_verified_at || new Date().toISOString(),
            lastVerifiedAt: v.last_verified_at || v.created_at || new Date().toISOString(),
            isRevoked: false
          }));
        }
      } catch (sbErr) {
        console.warn('[API /device/list] Supabase query note:', sbErr);
      }
    }

    if (userDevices.length === 0) {
      userDevices = listUserDevices(userId);
    }

    const deduped: typeof userDevices = [];
    const seenActiveNames = new Set<string>();

    for (const d of userDevices) {
      if (!d.isRevoked) {
        if (!seenActiveNames.has(d.deviceName)) {
          seenActiveNames.add(d.deviceName);
          deduped.push(d);
        }
      } else {
        deduped.push(d);
      }
    }

    sendJson(res, 200, { success: true, devices: deduped });
  } catch (err: any) {
    console.error('[API /list] Error:', err);
    sendJson(res, 500, { error: 'Internal server error listing devices.' });
  }
}

/* ========================================================================== */
/* 5. POST /api/auth/device/revoke                                            */
/* ========================================================================== */

export async function handleRevokeDevice(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforceMethod(req, res, 'POST')) return;

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { error: 'Invalid JSON request payload.' });
      return;
    }

    const { userId, token } = auth;
    const { deviceId, browser_verification_key } = body;

    if (
      (!deviceId || typeof deviceId !== 'string') &&
      (!browser_verification_key || typeof browser_verification_key !== 'string')
    ) {
      sendJson(res, 400, { error: 'Missing or invalid deviceId parameter.' });
      return;
    }

    if (token) {
      try {
        const userClient = getUserSupabase(token);
        if (deviceId && typeof deviceId === 'string') {
          await userClient
            .from('login_verifications')
            .delete()
            .eq('id', deviceId)
            .eq('user_id', userId);
        } else if (browser_verification_key && typeof browser_verification_key === 'string') {
          await userClient
            .from('login_verifications')
            .delete()
            .eq('browser_verification_key', browser_verification_key.trim())
            .eq('user_id', userId);
        }
      } catch (e) {
        console.warn('[API /revoke] Supabase delete note:', e);
      }
    }

    if (deviceId && typeof deviceId === 'string') {
      await revokeDevice(userId, deviceId);
    }
    if (browser_verification_key && typeof browser_verification_key === 'string') {
      await revokeDeviceByKey(userId, browser_verification_key);
    }

    sendJson(res, 200, { success: true, message: 'Device revoked successfully.' });
  } catch (err: any) {
    console.error('[API /revoke] Error:', err);
    sendJson(res, 500, { error: 'Internal server error revoking device.' });
  }
}
