import express, { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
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
} from './server/deviceSecurity.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

// Initialize Supabase Auth validator (defensively handle swapped or malformed env vars)
const DEFAULT_SUPABASE_URL = 'https://blbaolnlzohguwqiyflg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJsYmFvbG5sem9oZ3V3cWl5ZmxnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjgxMjY2ODgsImV4cCI6MjA4MzcwMjY4OH0.nGCG_M3-m2hNnP8Nu0aftZ1Ug0OheU5GmbGNr-Iwxxg';

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveSupabaseConfig(): { url: string; anonKey: string } {
  const envUrl = (process.env.VITE_SUPABASE_URL || '').trim().replace(/^['"]|['"]$/g, '');
  const envKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim().replace(/^['"]|['"]$/g, '');

  if (isValidHttpUrl(envUrl) && envKey && !isValidHttpUrl(envKey)) {
    return { url: envUrl, anonKey: envKey };
  }

  // Handle accidentally swapped VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
  if (!isValidHttpUrl(envUrl) && isValidHttpUrl(envKey)) {
    console.warn('[ZenterPrime Server] Detected swapped VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY environment variables; normalizing automatically.');
    return {
      url: envKey,
      anonKey: envUrl || DEFAULT_SUPABASE_ANON_KEY
    };
  }

  return {
    url: isValidHttpUrl(envUrl) ? envUrl : DEFAULT_SUPABASE_URL,
    anonKey: (envKey && !isValidHttpUrl(envKey)) ? envKey : DEFAULT_SUPABASE_ANON_KEY
  };
}

const { url: supabaseUrl, anonKey: supabaseAnonKey } = resolveSupabaseConfig();
const supabase = createClient(supabaseUrl, supabaseAnonKey);

app.use(express.json());

// Extend express Request type with user
interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

// Authentication Middleware: Validates Supabase JWT from Authorization Bearer header
async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing or malformed Authorization header.' });
    return;
  }

  const token = authHeader.split(' ')[1];
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
      return;
    }

    req.user = {
      id: data.user.id,
      email: data.user.email || ''
    };
    next();
  } catch (err: any) {
    res.status(401).json({ error: 'Unauthorized: Token verification failed.' });
  }
}

function getUserSupabase(token: string) {
  return createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  });
}

/* ========================================================================== */
/* Device Verification API Routes                                             */
/* ========================================================================== */

// 1. Check Device & PIN Status (Legacy Account Detection)
app.post('/api/auth/device/check', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const token = req.headers.authorization!.split(' ')[1];
    const userClient = getUserSupabase(token);
    const { browser_verification_key } = req.body || {};

    let zPin: string | null = null;
    let profilesDbSucceeded = false;
    let profilesDbError: any = null;

    // 1. Fetch user record from profiles table to check if z_pin is NULL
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

    // Check local pin store as secondary source if DB had no z_pin or DB failed
    if (!zPin) {
      const pinRecord = getUserPinRecord(userId);
      if (pinRecord) {
        zPin = `scrypt:${pinRecord.salt}:${pinRecord.pinHash}`;
      }
    }

    // Fail closed if Supabase profiles query failed AND local store has no record
    // Never misclassify an existing account as un-enrolled during transient DB/network errors!
    if (!profilesDbSucceeded && !zPin) {
      res.status(500).json({
        success: false,
        retryable: true,
        error: profilesDbError?.message || 'Unable to verify Z-PIN status from database. Please retry.'
      });
      return;
    }

    // z_pin is NULL only when profiles query succeeded cleanly and neither DB nor local store has a PIN
    const pinEnrolled = Boolean(zPin && zPin.trim().length > 0);
    const isLegacyAccount = !pinEnrolled;

    const rateStatus = getRateLimitStatus(userId);

    let deviceVerified = false;
    let matchedDeviceId: string | undefined = undefined;
    let matchedDeviceName: string | undefined = undefined;

    // If account has Z-PIN and browser supplied key, verify against login_verifications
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

      // Only check local device store if login_verifications query failed (not if it cleanly returned 0 rows/revoked)
      if (!deviceVerified && !lvQuerySucceeded) {
        const localResult = await verifyDeviceCredential(userId, cleanKey);
        if (localResult.verified) {
          deviceVerified = true;
          matchedDeviceId = localResult.deviceId;
          matchedDeviceName = localResult.deviceName;
        }
      }
    }

    res.json({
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
    res.status(500).json({ error: 'Internal server error checking device status.' });
  }
});

// 2. Verify Z-PIN & Register Browser (Cross-Device Security)
app.post('/api/auth/device/verify-pin', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const token = req.headers.authorization!.split(' ')[1];
    const userClient = getUserSupabase(token);
    const { pin, deviceName } = req.body || {};

    // 1. Check rate limit
    const rateStatus = getRateLimitStatus(userId);
    if (!rateStatus.allowed) {
      res.status(429).json({
        verified: false,
        error: `Too many failed attempts. Device verification is temporarily locked. Please wait ${rateStatus.retryAfterSeconds} seconds.`,
        locked: true,
        retryAfterSeconds: rateStatus.retryAfterSeconds,
        lockedUntil: rateStatus.lockedUntil,
        remainingAttempts: 0
      });
      return;
    }

    // 2. Validate PIN format (must be 4 digits)
    const formatCheck = validatePinFormat(pin);
    if (!formatCheck.isValid) {
      const failResult = await recordFailedPinAttempt(userId);
      res.status(400).json({
        verified: false,
        error: 'Incorrect PIN',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    // 3. Strictly server-side read of profiles.z_pin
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
      res.status(500).json({
        verified: false,
        retryable: true,
        error: 'Unable to verify Z-PIN against database. Please retry.'
      });
      return;
    }

    if (!storedPin) {
      res.status(400).json({
        verified: false,
        pinEnrolled: false,
        error: 'No Z-PIN enrolled for this account. Please complete PIN setup first.'
      });
      return;
    }

    // 4. Verify PIN Hash (Async timing-safe read-and-compare against profiles.z_pin)
    const isMatch = await verifyStoredPinAsync(pin.trim(), storedPin);

    // If incorrect: Reject attempt locally, leaving profiles.z_pin completely untouched!
    if (!isMatch) {
      const failResult = await recordFailedPinAttempt(userId);
      res.status(401).json({
        verified: false,
        error: 'Incorrect PIN',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    // 5. Successful Verification: Reset rate limiter
    await recordSuccessfulPinVerification(userId);

    const friendlyName = (typeof deviceName === 'string' && deviceName.trim()) 
      ? deviceName.trim().slice(0, 80) 
      : 'Authorized Browser';

    // Generate new cryptographically secure browser verification key
    const rawVerificationKey = generateDeviceCredential();
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    // Store session in login_verifications table in Supabase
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

    // Register identical credential in local device store
    const { deviceId } = await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

    res.json({
      verified: true,
      browser_verification_key: rawVerificationKey,
      deviceId,
      deviceName: friendlyName
    });
  } catch (err: any) {
    console.error('[API /verify-pin] Error:', err);
    res.status(500).json({ error: 'Internal server error verifying PIN.' });
  }
});

// 3. Enroll Z-PIN for Legacy or New Account (Only allowed if Z-PIN is not yet set)
app.post('/api/auth/device/enroll-pin', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const email = req.user!.email;
    const token = req.headers.authorization!.split(' ')[1];
    const userClient = getUserSupabase(token);
    const { pin, confirmPin, deviceName } = req.body || {};

    const formatCheck = validatePinFormat(pin);
    if (!formatCheck.isValid) {
      res.status(400).json({ error: formatCheck.error });
      return;
    }

    if (pin !== confirmPin) {
      res.status(400).json({ error: 'Z-PIN and confirmation PIN do not match.' });
      return;
    }

    // Guard: Check existing profile FIRST with minimal column set (matches /check)
    let existingProf: { z_pin?: string | null } | null = null;
    try {
      const { data, error: checkErr } = await userClient
        .from('profiles')
        .select('z_pin')
        .eq('id', userId)
        .maybeSingle();

      if (checkErr) {
        console.warn('[Enroll] Could not check existing profile:', checkErr.message);
        res.status(500).json({
          success: false,
          retryable: true,
          error: `Unable to verify existing account PIN state (${checkErr.message}). Please retry.`
        });
        return;
      }
      existingProf = data;
    } catch (e: any) {
      res.status(500).json({
        success: false,
        retryable: true,
        error: 'Unable to verify existing account PIN state. Please retry.'
      });
      return;
    }

    const existingLocalPin = getUserPinRecord(userId);
    if ((existingProf?.z_pin && existingProf.z_pin.trim().length > 0) || existingLocalPin) {
      res.status(409).json({
        success: false,
        alreadyEnrolled: true,
        error: 'Z-PIN is already configured for this account. Please enter your existing Z-PIN.'
      });
      return;
    }

    const cleanPin = pin.trim();
    const encodedPinRecord = await encodePinForStorageAsync(cleanPin);

    // 1. Persist z_pin to profiles table:
    // If profile row already exists, UPDATE first (avoids INSERT RLS failures when only UPDATE policy exists),
    // then fall back to UPSERT if no profile row exists yet.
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
            .select('trial_start, trial_end, created_at, license_type')
            .eq('id', userId)
            .maybeSingle();
          meta = metaRow;
        } catch {}

        const now = new Date();
        const trialStart = now.toISOString();
        const finalStart = meta?.created_at || meta?.trial_start || trialStart;
        const finalEnd = new Date(new Date(finalStart).getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();

        const upsertPayload: Record<string, any> = {
          id: userId,
          full_name: (email || '').split('@')[0] || 'User',
          z_pin: encodedPinRecord,
          trial_start: finalStart,
          trial_end: finalEnd,
          license_type: meta?.license_type || 'evaluation',
          license_status: new Date(finalEnd).getTime() > Date.now() ? 'active' : 'expired'
        };

        const { error: updErr } = await userClient
          .from('profiles')
          .upsert(upsertPayload, { onConflict: 'id' });

        if (!updErr) {
          dbSaved = true;
        } else {
          lastDbErrorMessage = updErr.message;
          console.warn('[Enroll] profiles upsert note, trying minimal z_pin upsert:', updErr.message);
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
      } catch (err: any) {
        lastDbErrorMessage = err?.message || 'Profile upsert failed';
        console.warn('[Enroll] profiles table update note:', err);
      }
    }

    if (!dbSaved) {
      res.status(500).json({
        success: false,
        retryable: true,
        error: lastDbErrorMessage
          ? `Failed to persist Z-PIN to account profile (${lastDbErrorMessage}). Please run z_pin_migration.sql in Supabase and retry.`
          : 'Failed to persist Z-PIN to account profile. Please ensure database permissions/schema are configured and retry.'
      });
      return;
    }

    // Also maintain in local store
    await enrollUserPin(userId, email, cleanPin);

    // 2. Generate browser_verification_key
    const rawVerificationKey = generateDeviceCredential();
    const friendlyName = (typeof deviceName === 'string' && deviceName.trim()) 
      ? deviceName.trim().slice(0, 80) 
      : 'Authorized Browser';

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    // 3. Store in login_verifications table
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

    // Register identical credential in local device store
    const { deviceId } = await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

    res.json({
      success: true,
      browser_verification_key: rawVerificationKey,
      deviceId,
      deviceName: friendlyName
    });
  } catch (err: any) {
    console.error('[API /enroll-pin] Error:', err);
    res.status(500).json({ error: 'Internal server error enrolling Z-PIN.' });
  }
});

// 4. List Registered Devices (For this authenticated user account only)
app.get('/api/auth/device/list', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const authHeader = req.headers.authorization;
    const token = authHeader?.split(' ')[1];

    let userDevices: Array<{
      id: string;
      deviceName: string;
      createdAt: string;
      lastVerifiedAt: string;
      isRevoked: boolean;
    }> = [];

    // Query Supabase login_verifications using user client with RLS
    if (token) {
      try {
        const userClient = createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: { Authorization: `Bearer ${token}` } }
        });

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

    // If Supabase had no records, use local store devices strictly filtered by userId
    if (userDevices.length === 0) {
      userDevices = listUserDevices(userId);
    }

    // Deduplicate active entries for the same browser name (keep most recent active session)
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

    res.json({ success: true, devices: deduped });
  } catch (err: any) {
    console.error('[API /list] Error:', err);
    res.status(500).json({ error: 'Internal server error listing devices.' });
  }
});

// 5. Revoke Registered Device (by deviceId or browser_verification_key)
app.post('/api/auth/device/revoke', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const authHeader = req.headers.authorization;
    const token = authHeader?.split(' ')[1];
    const { deviceId, browser_verification_key } = req.body || {};

    if ((!deviceId || typeof deviceId !== 'string') && (!browser_verification_key || typeof browser_verification_key !== 'string')) {
      res.status(400).json({ error: 'Missing or invalid deviceId parameter.' });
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

    res.json({ success: true, message: 'Device revoked successfully.' });
  } catch (err: any) {
    console.error('[API /revoke] Error:', err);
    res.status(500).json({ error: 'Internal server error revoking device.' });
  }
});

/* ========================================================================== */
/* API 404 Boundary (Prevent /api/* from ever falling back to SPA HTML 200)   */
/* ========================================================================== */

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

/* ========================================================================== */
/* Vite Dev Server Middleware or Static Production Serve                       */
/* ========================================================================== */

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.use((_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist/index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true'
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[ZenterPrime Server] Full-stack application running on http://localhost:${PORT} and http://127.0.0.1:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[ZenterPrime Server] Startup error:', err);
  process.exit(1);
});
