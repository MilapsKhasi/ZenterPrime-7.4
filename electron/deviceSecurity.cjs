const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');

const scryptAsync = promisify(crypto.scrypt);

const SCRYPT_OPTIONS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
};

const MAX_FAILED_ATTEMPTS = 5;
const PROGRESSIVE_COOLDOWNS_SEC = [300, 900, 1800, 3600];
const ALLOWED_SUPABASE_HOST_REGEX = /^[a-z0-9-]+\.supabase\.co$/i;
const FETCH_TIMEOUT_MS = 15000;
const AUTH_CHECK_TIMEOUT_MS = 6000;

const userLocks = new Map();

function withUserLock(userId, action) {
  let releaseLock = () => {};
  const lockPromise = new Promise((resolve) => {
    releaseLock = resolve;
  });

  const currentLock = userLocks.get(userId) || Promise.resolve();
  const nextLock = currentLock.then(() => lockPromise);
  userLocks.set(userId, nextLock);

  return (async () => {
    try {
      await currentLock;
      return await action();
    } finally {
      releaseLock();
      if (userLocks.get(userId) === nextLock) {
        userLocks.delete(userId);
      }
    }
  })();
}

/* ========================================================================== */
/* Persistent Local Security Store (stored inside Electron userData directory) */
/* ========================================================================== */

let cachedStore = null;
let cachedStorePath = null;

function createEmptyStore() {
  return {
    pins: {},
    pinEnrolledUsers: {},
    devices: {},
    rateLimits: {},
  };
}

function getStorePath(app) {
  if (cachedStorePath) return cachedStorePath;
  const userDataDir = app.getPath('userData');
  cachedStorePath = path.join(userDataDir, 'security_store.json');
  return cachedStorePath;
}

function loadSecurityStore(app) {
  if (cachedStore) return cachedStore;

  const storePath = getStorePath(app);
  try {
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, 'utf-8');
      const parsed = JSON.parse(raw);
      cachedStore = {
        pins: parsed && typeof parsed.pins === 'object' && parsed.pins !== null ? parsed.pins : {},
        pinEnrolledUsers: parsed && typeof parsed.pinEnrolledUsers === 'object' && parsed.pinEnrolledUsers !== null ? parsed.pinEnrolledUsers : {},
        devices: parsed && typeof parsed.devices === 'object' && parsed.devices !== null ? parsed.devices : {},
        rateLimits: parsed && typeof parsed.rateLimits === 'object' && parsed.rateLimits !== null ? parsed.rateLimits : {},
      };
      return cachedStore;
    }
  } catch (err) {
    console.warn('[Electron DeviceSecurity] Could not load security store, starting fresh:', err && err.message ? err.message : err);
  }

  cachedStore = createEmptyStore();
  return cachedStore;
}

function saveSecurityStore(app, store) {
  cachedStore = store;
  const storePath = getStorePath(app);
  try {
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const serialized = JSON.stringify(store, null, 2);
    const tmpPath = `${storePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmpPath, storePath);
    } catch {
      fs.writeFileSync(storePath, serialized, { encoding: 'utf-8', mode: 0o600 });
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
    }
  } catch (err) {
    console.error('[Electron DeviceSecurity] Failed to persist security store:', err && err.message ? err.message : err);
  }
}

/* ========================================================================== */
/* Z-PIN & Device Credential Cryptographic Helpers                            */
/* ========================================================================== */

function validatePinFormat(pin) {
  if (typeof pin !== 'string') {
    return { isValid: false, error: 'Z-PIN must be a 4-digit numeric string.' };
  }
  const clean = pin.trim();
  if (!/^\d{4}$/.test(clean)) {
    return { isValid: false, error: 'Z-PIN must contain exactly 4 numeric digits (0-9).' };
  }
  return { isValid: true };
}

async function hashPinAsync(pin, existingSalt) {
  const salt = existingSalt || crypto.randomBytes(32).toString('hex');
  const derivedKey = await scryptAsync(pin, salt, 64, SCRYPT_OPTIONS);
  return { pinHash: derivedKey.toString('hex'), salt };
}

async function encodePinForStorageAsync(pin) {
  const { pinHash, salt } = await hashPinAsync(pin.trim());
  return `scrypt:${salt}:${pinHash}`;
}

async function verifyPinHashAsync(pin, storedHash, salt) {
  try {
    if (typeof storedHash !== 'string' || typeof salt !== 'string') return false;
    if (storedHash.length === 64 && /^[0-9a-f]+$/i.test(storedHash)) {
      const sha = crypto.createHash('sha256').update(pin + salt, 'utf-8').digest('hex');
      const shaBuf = Buffer.from(sha, 'hex');
      const storedBuf = Buffer.from(storedHash, 'hex');
      if (shaBuf.length === storedBuf.length && crypto.timingSafeEqual(shaBuf, storedBuf)) {
        return true;
      }
    }
    const { pinHash } = await hashPinAsync(pin, salt);
    const hashBuf = Buffer.from(pinHash, 'hex');
    const storedBuf = Buffer.from(storedHash, 'hex');
    if (hashBuf.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(hashBuf, storedBuf);
  } catch {
    return false;
  }
}

async function verifyStoredPinAsync(pin, storedRecord) {
  if (!storedRecord || typeof storedRecord !== 'string') return false;
  try {
    const clean = storedRecord.trim();
    const parts = clean.split(':');
    let salt = '';
    let hash = '';
    if (parts.length === 3 && parts[0] === 'scrypt') {
      salt = parts[1];
      hash = parts[2];
    } else if (parts.length === 2) {
      salt = parts[0];
      hash = parts[1];
    } else {
      const sha = crypto.createHash('sha256').update(pin.trim()).digest('hex');
      const shaBuf = Buffer.from(sha, 'hex');
      const recBuf = Buffer.from(clean, 'hex');
      if (shaBuf.length !== recBuf.length) return false;
      return crypto.timingSafeEqual(shaBuf, recBuf);
    }
    return await verifyPinHashAsync(pin.trim(), hash, salt);
  } catch {
    return false;
  }
}

function generateDeviceCredential() {
  return crypto.randomBytes(32).toString('hex');
}

function hashDeviceCredential(rawKey) {
  return crypto.createHash('sha256').update(rawKey, 'utf-8').digest('hex');
}

/* ========================================================================== */
/* Local Rate Limit & Device Store Operations                                 */
/* ========================================================================== */

function getRateLimitStatus(app, userId) {
  const store = loadSecurityStore(app);
  const record = store.rateLimits[userId];
  const now = new Date();

  if (!record) {
    return { allowed: true, remainingAttempts: MAX_FAILED_ATTEMPTS };
  }

  if (record.lockedUntil) {
    const lockTime = new Date(record.lockedUntil);
    if (now < lockTime) {
      const remainingSec = Math.ceil((lockTime.getTime() - now.getTime()) / 1000);
      return {
        allowed: false,
        remainingAttempts: 0,
        retryAfterSeconds: remainingSec,
        lockedUntil: record.lockedUntil,
      };
    }
    record.failedAttempts = 0;
    record.lockedUntil = null;
    saveSecurityStore(app, store);
    return { allowed: true, remainingAttempts: MAX_FAILED_ATTEMPTS };
  }

  const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - (record.failedAttempts || 0));
  return { allowed: remaining > 0, remainingAttempts: remaining };
}

function recordFailedPinAttempt(app, userId) {
  return withUserLock(userId, async () => {
    const store = loadSecurityStore(app);
    const now = new Date();
    let record = store.rateLimits[userId];

    if (!record) {
      record = {
        userId,
        failedAttempts: 0,
        lockoutCount: 0,
        lockedUntil: null,
        lastAttemptAt: now.toISOString(),
      };
      store.rateLimits[userId] = record;
    }

    record.failedAttempts += 1;
    record.lastAttemptAt = now.toISOString();

    if (record.failedAttempts >= MAX_FAILED_ATTEMPTS) {
      const lockoutTier = Math.min(record.lockoutCount, PROGRESSIVE_COOLDOWNS_SEC.length - 1);
      const cooldownSec = PROGRESSIVE_COOLDOWNS_SEC[lockoutTier];
      const lockedUntilDate = new Date(now.getTime() + cooldownSec * 1000);

      record.lockedUntil = lockedUntilDate.toISOString();
      record.lockoutCount += 1;
      saveSecurityStore(app, store);

      return {
        locked: true,
        remainingAttempts: 0,
        retryAfterSeconds: cooldownSec,
        lockedUntil: record.lockedUntil,
      };
    }

    saveSecurityStore(app, store);
    return {
      locked: false,
      remainingAttempts: MAX_FAILED_ATTEMPTS - record.failedAttempts,
    };
  });
}

function recordSuccessfulPinVerification(app, userId) {
  return withUserLock(userId, async () => {
    const store = loadSecurityStore(app);
    const record = store.rateLimits[userId];
    if (record) {
      record.failedAttempts = 0;
      record.lockedUntil = null;
      const lastAttempt = new Date(record.lastAttemptAt).getTime();
      if (Date.now() - lastAttempt > 2 * 3600 * 1000) {
        record.lockoutCount = 0;
      }
      saveSecurityStore(app, store);
    }
  });
}

function getUserPinRecord(app, userId) {
  const store = loadSecurityStore(app);
  return store.pins[userId] || null;
}

function enrollLocalUserPin(app, userId, email, pin) {
  return withUserLock(userId, async () => {
    const validation = validatePinFormat(pin);
    if (!validation.isValid) {
      return { success: false, error: validation.error };
    }
    const { pinHash, salt } = await hashPinAsync(pin.trim());
    const store = loadSecurityStore(app);
    const now = new Date().toISOString();
    store.pins[userId] = {
      userId,
      email: (email || '').toLowerCase().trim(),
      pinHash,
      salt,
      createdAt: now,
      updatedAt: now,
    };
    saveSecurityStore(app, store);
    return { success: true };
  });
}

function markLocalPinEnrolled(app, userId) {
  if (!userId) return;
  const store = loadSecurityStore(app);
  if (!store.pinEnrolledUsers) store.pinEnrolledUsers = {};
  if (!store.pinEnrolledUsers[userId]) {
    store.pinEnrolledUsers[userId] = new Date().toISOString();
    saveSecurityStore(app, store);
  }
}

function isLocalPinEnrolled(app, userId) {
  if (!userId) return false;
  const store = loadSecurityStore(app);
  if (store.pins[userId] || (store.pinEnrolledUsers && store.pinEnrolledUsers[userId])) {
    return true;
  }
  return Object.values(store.devices).some(
    (d) => d && d.userId === userId && !d.isRevoked
  );
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function registerLocalDeviceForUser(app, userId, deviceName, explicitRawKey, expiresAt) {
  return withUserLock(userId, async () => {
    const rawKey = explicitRawKey || generateDeviceCredential();
    const credHash = hashDeviceCredential(rawKey);
    const now = new Date().toISOString();
    const resolvedExpiry = expiresAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const store = loadSecurityStore(app);
    if (!store.pinEnrolledUsers) store.pinEnrolledUsers = {};
    store.pinEnrolledUsers[userId] = store.pinEnrolledUsers[userId] || now;

    // If this exact credential hash is already registered and active for this user, refresh it in place
    const existingExact = Object.values(store.devices).find(
      (d) => d && d.userId === userId && !d.isRevoked && timingSafeHexEqual(d.credentialHash, credHash)
    );
    if (existingExact) {
      existingExact.deviceName = deviceName || existingExact.deviceName;
      existingExact.lastVerifiedAt = now;
      if (expiresAt) {
        existingExact.expiresAt = expiresAt;
      } else if (!existingExact.expiresAt) {
        existingExact.expiresAt = resolvedExpiry;
      }
      saveSecurityStore(app, store);
      return {
        deviceId: existingExact.id,
        rawVerificationKey: rawKey,
      };
    }

    const deviceId = crypto.randomUUID();
    Object.values(store.devices).forEach((d) => {
      if (d && d.userId === userId && d.deviceName === deviceName && !d.isRevoked) {
        d.isRevoked = true;
      }
    });

    store.devices[deviceId] = {
      id: deviceId,
      userId,
      credentialHash: credHash,
      deviceName,
      createdAt: now,
      lastVerifiedAt: now,
      expiresAt: resolvedExpiry,
      isRevoked: false,
    };
    saveSecurityStore(app, store);

    return {
      deviceId,
      rawVerificationKey: rawKey,
    };
  });
}

function verifyLocalDeviceCredential(app, userId, rawVerificationKey) {
  if (!rawVerificationKey || typeof rawVerificationKey !== 'string') {
    return { verified: false, reason: 'Missing device verification credential.' };
  }
  const incomingHash = hashDeviceCredential(rawVerificationKey.trim());
  const store = loadSecurityStore(app);
  const matched = Object.values(store.devices).find(
    (d) => d && d.userId === userId && !d.isRevoked && timingSafeHexEqual(d.credentialHash, incomingHash)
  );
  if (!matched) {
    return { verified: false, reason: 'Unregistered or revoked device credential.' };
  }
  if (matched.expiresAt && new Date(matched.expiresAt).getTime() <= Date.now()) {
    return { verified: false, reason: 'Device verification credential has expired.' };
  }
  matched.lastVerifiedAt = new Date().toISOString();
  saveSecurityStore(app, store);
  return {
    verified: true,
    deviceId: matched.id,
    deviceName: matched.deviceName,
  };
}

function revokeLocalDevice(app, userId, deviceId) {
  return withUserLock(userId, async () => {
    const store = loadSecurityStore(app);
    const device = store.devices[deviceId];
    if (device && device.userId === userId) {
      device.isRevoked = true;
      saveSecurityStore(app, store);
      return true;
    }
    return false;
  });
}

function revokeLocalDeviceByKey(app, userId, rawVerificationKey) {
  if (!rawVerificationKey || typeof rawVerificationKey !== 'string') return Promise.resolve(false);
  const incomingHash = hashDeviceCredential(rawVerificationKey.trim());
  return withUserLock(userId, async () => {
    const store = loadSecurityStore(app);
    let changed = false;
    Object.values(store.devices).forEach((d) => {
      if (d && d.userId === userId && d.credentialHash === incomingHash && !d.isRevoked) {
        d.isRevoked = true;
        changed = true;
      }
    });
    if (changed) {
      saveSecurityStore(app, store);
    }
    return changed;
  });
}

function listLocalUserDevices(app, userId) {
  const store = loadSecurityStore(app);
  return Object.values(store.devices)
    .filter((d) => d && d.userId === userId)
    .sort((a, b) => new Date(b.lastVerifiedAt).getTime() - new Date(a.lastVerifiedAt).getTime())
    .map((d) => ({
      id: d.id,
      deviceName: d.deviceName,
      createdAt: d.createdAt,
      lastVerifiedAt: d.lastVerifiedAt,
      isRevoked: Boolean(d.isRevoked),
    }));
}

/* ========================================================================== */
/* Strict Supabase HTTPS Client Helpers (Allowlisted *.supabase.co only)      */
/* ========================================================================== */

function normalizeAllowedSupabaseOrigin(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    if (!ALLOWED_SUPABASE_HOST_REGEX.test(parsed.hostname)) return null;
    if (parsed.pathname && parsed.pathname !== '/') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function cleanSupabaseKey(rawKey) {
  if (typeof rawKey !== 'string') return '';
  let cleaned = rawKey.trim().replace(/^['"]|['"]$/g, '').trim();
  if (cleaned.toLowerCase().startsWith('bearer ')) {
    cleaned = cleaned.slice(7).trim();
  }
  return cleaned.replace(/\s+/g, '');
}

function isValidSupabaseClientKeyForOrigin(key, origin) {
  if (!key || key.length < 24 || key.startsWith('http') || key.startsWith('sb_secret_')) {
    return false;
  }
  if (key.startsWith('sb_publishable_')) {
    return key.length >= 28;
  }
  const parts = key.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length < 8)) {
    return false;
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (!payload || typeof payload !== 'object' || payload.role === 'service_role') {
      return false;
    }
    if (typeof payload.iss === 'string' && !payload.iss.toLowerCase().includes('supabase')) {
      return false;
    }
    const hostMatch = new URL(origin).hostname.match(/^([a-z0-9-]+)\.supabase\.co$/i);
    const expectedRef = hostMatch ? hostMatch[1].toLowerCase() : null;
    if (expectedRef && typeof payload.ref === 'string' && payload.ref.toLowerCase() !== expectedRef) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolveSupabaseConfig(payload) {
  const envUrl = normalizeAllowedSupabaseOrigin(process.env.VITE_SUPABASE_URL || '');
  const envKey = cleanSupabaseKey(process.env.VITE_SUPABASE_ANON_KEY || '');

  const payloadUrl = normalizeAllowedSupabaseOrigin(payload && payload.supabaseUrl);
  const payloadKey = cleanSupabaseKey(payload && payload.supabaseAnonKey);

  const origin = envUrl || payloadUrl;
  if (!origin) {
    return null;
  }

  let anonKey = '';
  if (envKey && isValidSupabaseClientKeyForOrigin(envKey, origin)) {
    anonKey = envKey;
  } else if (payloadKey && isValidSupabaseClientKeyForOrigin(payloadKey, origin)) {
    anonKey = payloadKey;
  } else if (payloadKey && !payloadKey.startsWith('http')) {
    anonKey = payloadKey;
  } else if (envKey && !envKey.startsWith('http')) {
    anonKey = envKey;
  }

  if (!anonKey) {
    return null;
  }
  return { origin, anonKey };
}

function getHttpFetcher(net) {
  if (net && typeof net.fetch === 'function') {
    return (resource, init) => net.fetch(resource, init);
  }
  return (resource, init) => fetch(resource, init);
}

async function fetchJsonWithTimeout(fetcher, targetUrl, options, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(targetUrl, {
      ...options,
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    if (text && text.trim().length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data: json,
      rawText: text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractPostgrestError(result, fallbackMessage) {
  if (result && result.data && typeof result.data === 'object') {
    if (typeof result.data.message === 'string' && result.data.message.trim()) {
      return result.data.message.trim();
    }
    if (typeof result.data.error_description === 'string' && result.data.error_description.trim()) {
      return result.data.error_description.trim();
    }
    if (typeof result.data.error === 'string' && result.data.error.trim()) {
      return result.data.error.trim();
    }
  }
  return fallbackMessage;
}

async function verifySupabaseToken(fetcher, config, token, timeoutMs = FETCH_TIMEOUT_MS) {
  if (typeof token !== 'string' || token.trim().length < 20) {
    return { user: null, error: 'Unauthorized: Missing or malformed session token.', status: 401 };
  }
  const cleanToken = token.trim();
  try {
    const result = await fetchJsonWithTimeout(fetcher, `${config.origin}/auth/v1/user`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        apikey: config.anonKey,
        Authorization: `Bearer ${cleanToken}`,
      },
    }, timeoutMs);
    if (!result.ok || !result.data || typeof result.data.id !== 'string') {
      return {
        user: null,
        error: 'Unauthorized: Invalid or expired session token.',
        status: result.status >= 500 ? 503 : 401,
        retryable: result.status >= 500,
      };
    }
    return {
      user: {
        id: result.data.id,
        email: typeof result.data.email === 'string' ? result.data.email : '',
      },
      token: cleanToken,
    };
  } catch (err) {
    return {
      user: null,
      error: 'Unable to reach Supabase authentication service. Please check your internet connection and retry.',
      status: 503,
      retryable: true,
    };
  }
}

async function supabaseRestRequest(fetcher, config, token, tableName, method, queryParams, body, extraHeaders) {
  const qs = queryParams ? queryParams.toString() : '';
  const endpoint = `${config.origin}/rest/v1/${tableName}${qs ? `?${qs}` : ''}`;
  const headers = {
    Accept: 'application/json',
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(extraHeaders || {}),
  };

  return await fetchJsonWithTimeout(fetcher, endpoint, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function sanitizeDeviceName(deviceName) {
  if (typeof deviceName === 'string' && deviceName.trim()) {
    return deviceName.trim().slice(0, 80);
  }
  return 'ZenterPrime Desktop';
}

/**
 * Extracts identity claims from a locally persisted Supabase JWT ONLY for offline
 * lookup against the main-process cryptographic security_store.json when Supabase
 * cannot be reached over the network. Never used as standalone authentication.
 */
function extractOfflineJwtClaims(token, expectedOrigin) {
  if (typeof token !== 'string' || !expectedOrigin) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = JSON.parse(Buffer.from(padded, 'base64').toString('utf-8'));
    if (!decoded || typeof decoded !== 'object') return null;
    if (typeof decoded.sub !== 'string' || decoded.sub.trim().length < 10) return null;
    if (decoded.role !== 'authenticated') return null;
    const expectedIss = `${expectedOrigin}/auth/v1`;
    if (typeof decoded.iss !== 'string' || decoded.iss.replace(/\/+$/, '') !== expectedIss) {
      return null;
    }
    return {
      userId: decoded.sub.trim(),
      email: typeof decoded.email === 'string' ? decoded.email : '',
    };
  } catch {
    return null;
  }
}

/* ========================================================================== */
/* IPC Handler Registration                                                   */
/* ========================================================================== */

function registerDeviceSecurityHandlers(ipcMain, app, net) {
  const fetcher = getHttpFetcher(net);

  // 1. Check Device & Z-PIN Status
  ipcMain.handle('device-security:check', async (_event, rawPayload) => {
    try {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      const config = resolveSupabaseConfig(payload);
      if (!config) {
        return {
          success: false,
          retryable: false,
          pinEnrolled: false,
          deviceVerified: false,
          error: 'Supabase configuration is invalid or missing.',
        };
      }

      const browserVerificationKey = typeof payload.browser_verification_key === 'string'
        ? payload.browser_verification_key.trim()
        : '';

      const isNetOffline = Boolean(
        (net && typeof net.isOnline === 'function' && !net.isOnline()) ||
        payload.offlineHint === true
      );

      // Fast-path local cryptographic verification when Electron detects offline startup
      if (isNetOffline && browserVerificationKey) {
        const offlineClaims = extractOfflineJwtClaims(payload.token, config.origin);
        if (offlineClaims) {
          const localResult = verifyLocalDeviceCredential(app, offlineClaims.userId, browserVerificationKey);
          if (localResult.verified && isLocalPinEnrolled(app, offlineClaims.userId)) {
            const rateStatus = getRateLimitStatus(app, offlineClaims.userId);
            return {
              success: true,
              offlineVerified: true,
              pinEnrolled: true,
              deviceVerified: true,
              isLegacyAccount: false,
              deviceId: localResult.deviceId,
              deviceName: localResult.deviceName,
              rateLimit: rateStatus,
            };
          }
        }
        // If truly offline and local verification failed, fail closed cleanly without hanging
        if (net && typeof net.isOnline === 'function' && !net.isOnline()) {
          return {
            success: false,
            retryable: true,
            pinEnrolled: false,
            deviceVerified: false,
            error: 'Device is offline and not previously authorized on this computer. Connect to the internet to verify.',
          };
        }
      }

      const auth = await verifySupabaseToken(fetcher, config, payload.token, AUTH_CHECK_TIMEOUT_MS);
      if (!auth.user) {
        // Offline desktop resilience: ONLY when Supabase is unreachable due to a network error
        // (NEVER on HTTP 401/403 token rejection), allow verification against the locally persisted
        // main-process security_store.json if this exact user & device key were previously verified online.
        if (auth.retryable && browserVerificationKey) {
          const offlineClaims = extractOfflineJwtClaims(payload.token, config.origin);
          if (offlineClaims) {
            const localResult = verifyLocalDeviceCredential(app, offlineClaims.userId, browserVerificationKey);
            if (localResult.verified && isLocalPinEnrolled(app, offlineClaims.userId)) {
              const rateStatus = getRateLimitStatus(app, offlineClaims.userId);
              return {
                success: true,
                offlineVerified: true,
                pinEnrolled: true,
                deviceVerified: true,
                isLegacyAccount: false,
                deviceId: localResult.deviceId,
                deviceName: localResult.deviceName,
                rateLimit: rateStatus,
              };
            }
          }
        }

        return {
          success: false,
          retryable: Boolean(auth.retryable || auth.status >= 500),
          pinEnrolled: false,
          deviceVerified: false,
          error: auth.error,
        };
      }

      const userId = auth.user.id;
      const token = auth.token;

      let zPin = null;
      let profilesDbSucceeded = false;
      let profilesDbError = null;

      try {
        const params = new URLSearchParams({
          select: 'z_pin',
          id: `eq.${userId}`,
          limit: '1',
        });
        const profRes = await supabaseRestRequest(fetcher, config, token, 'profiles', 'GET', params);
        if (profRes.ok) {
          profilesDbSucceeded = true;
          const row = Array.isArray(profRes.data) ? profRes.data[0] : profRes.data;
          if (row && typeof row.z_pin === 'string' && row.z_pin.trim().length > 0) {
            zPin = row.z_pin.trim();
          }
        } else {
          profilesDbError = extractPostgrestError(profRes, `Profiles query failed (${profRes.status})`);
          console.warn('[Electron Check] Supabase profiles query error:', profilesDbError);
        }
      } catch (err) {
        profilesDbError = err && err.message ? err.message : 'Network error reading profiles';
        console.warn('[Electron Check] Could not read profiles.z_pin from Supabase:', profilesDbError);
      }

      if (!zPin) {
        const localPin = getUserPinRecord(app, userId);
        if (localPin) {
          zPin = `scrypt:${localPin.salt}:${localPin.pinHash}`;
        }
      }

      // Fail closed if DB failed and no local record exists
      if (!profilesDbSucceeded && !zPin && !isLocalPinEnrolled(app, userId)) {
        return {
          success: false,
          retryable: true,
          pinEnrolled: false,
          deviceVerified: false,
          error: profilesDbError || 'Unable to verify Z-PIN status from database. Please retry.',
        };
      }

      const pinEnrolled = Boolean((zPin && zPin.trim().length > 0) || (!profilesDbSucceeded && isLocalPinEnrolled(app, userId)));
      if (pinEnrolled) {
        markLocalPinEnrolled(app, userId);
      }
      const isLegacyAccount = !pinEnrolled;
      const rateStatus = getRateLimitStatus(app, userId);

      let deviceVerified = false;
      let matchedDeviceId = undefined;
      let matchedDeviceName = undefined;
      let matchedExpiresAt = undefined;

      if (pinEnrolled && browserVerificationKey) {
        let lvQuerySucceeded = false;
        try {
          const lvParams = new URLSearchParams({
            select: 'id,device_name,expires_at',
            user_id: `eq.${userId}`,
            browser_verification_key: `eq.${browserVerificationKey}`,
            limit: '1',
          });
          const lvRes = await supabaseRestRequest(fetcher, config, token, 'login_verifications', 'GET', lvParams);
          if (lvRes.ok) {
            lvQuerySucceeded = true;
            const rows = Array.isArray(lvRes.data) ? lvRes.data : [];
            if (rows.length > 0) {
              const rec = rows[0];
              const isExpired = rec.expires_at && new Date(rec.expires_at).getTime() < Date.now();
              if (!isExpired) {
                deviceVerified = true;
                matchedDeviceId = rec.id;
                matchedDeviceName = rec.device_name || 'ZenterPrime Desktop';
                matchedExpiresAt = rec.expires_at || undefined;
              }
            }
          }
        } catch (err) {
          console.warn('[Electron Check] login_verifications lookup note:', err && err.message ? err.message : err);
        }

        if (deviceVerified && lvQuerySucceeded) {
          // Mirror online-verified device credential into main-process security_store.json for offline launches
          await registerLocalDeviceForUser(
            app,
            userId,
            matchedDeviceName || 'ZenterPrime Desktop',
            browserVerificationKey,
            matchedExpiresAt
          );
        } else if (!deviceVerified && lvQuerySucceeded) {
          // Device was revoked or expired remotely — immediately revoke local offline trust too
          await revokeLocalDeviceByKey(app, userId, browserVerificationKey);
        } else if (!deviceVerified && !lvQuerySucceeded) {
          const localResult = verifyLocalDeviceCredential(app, userId, browserVerificationKey);
          if (localResult.verified) {
            deviceVerified = true;
            matchedDeviceId = localResult.deviceId;
            matchedDeviceName = localResult.deviceName;
          }
        }
      }

      return {
        success: true,
        offlineVerified: false,
        pinEnrolled,
        deviceVerified,
        isLegacyAccount,
        deviceId: matchedDeviceId,
        deviceName: matchedDeviceName,
        rateLimit: rateStatus,
      };
    } catch (err) {
      console.error('[Electron device-security:check] Error:', err);
      return {
        success: false,
        retryable: true,
        pinEnrolled: false,
        deviceVerified: false,
        error: 'Internal error checking device status. Please retry.',
      };
    }
  });

  // 2. Verify Z-PIN & Register Device
  ipcMain.handle('device-security:verify-pin', async (_event, rawPayload) => {
    try {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      const config = resolveSupabaseConfig(payload);
      if (!config) {
        return { verified: false, error: 'Supabase configuration is invalid or missing.' };
      }

      const auth = await verifySupabaseToken(fetcher, config, payload.token);
      if (!auth.user) {
        return { verified: false, error: auth.error };
      }

      const userId = auth.user.id;
      const token = auth.token;
      const pin = payload.pin;

      const rateStatus = getRateLimitStatus(app, userId);
      if (!rateStatus.allowed) {
        return {
          verified: false,
          error: `Too many failed attempts. Device verification is temporarily locked. Please wait ${rateStatus.retryAfterSeconds} seconds.`,
          locked: true,
          retryAfterSeconds: rateStatus.retryAfterSeconds,
          lockedUntil: rateStatus.lockedUntil,
          remainingAttempts: 0,
        };
      }

      const formatCheck = validatePinFormat(pin);
      if (!formatCheck.isValid) {
        const failResult = await recordFailedPinAttempt(app, userId);
        return {
          verified: false,
          error: 'Incorrect PIN',
          remainingAttempts: failResult.remainingAttempts,
          locked: failResult.locked,
          retryAfterSeconds: failResult.retryAfterSeconds,
          lockedUntil: failResult.lockedUntil,
        };
      }

      let storedPin = null;
      let profilesDbSucceeded = false;
      try {
        const params = new URLSearchParams({
          select: 'z_pin',
          id: `eq.${userId}`,
          limit: '1',
        });
        const profRes = await supabaseRestRequest(fetcher, config, token, 'profiles', 'GET', params);
        if (profRes.ok) {
          profilesDbSucceeded = true;
          const row = Array.isArray(profRes.data) ? profRes.data[0] : profRes.data;
          if (row && typeof row.z_pin === 'string' && row.z_pin.trim().length > 0) {
            storedPin = row.z_pin.trim();
          }
        }
      } catch (err) {
        console.warn('[Electron Verify] Profiles read note:', err && err.message ? err.message : err);
      }

      if (!storedPin) {
        const localPin = getUserPinRecord(app, userId);
        if (localPin) {
          storedPin = `scrypt:${localPin.salt}:${localPin.pinHash}`;
        }
      }

      if (!profilesDbSucceeded && !storedPin) {
        return {
          verified: false,
          retryable: true,
          error: 'Unable to verify Z-PIN against database. Please retry.',
        };
      }

      if (!storedPin) {
        return {
          verified: false,
          pinEnrolled: false,
          error: 'No Z-PIN enrolled for this account. Please complete PIN setup first.',
        };
      }

      const isMatch = await verifyStoredPinAsync(pin.trim(), storedPin);
      if (!isMatch) {
        const failResult = await recordFailedPinAttempt(app, userId);
        return {
          verified: false,
          error: 'Incorrect PIN',
          remainingAttempts: failResult.remainingAttempts,
          locked: failResult.locked,
          retryAfterSeconds: failResult.retryAfterSeconds,
          lockedUntil: failResult.lockedUntil,
        };
      }

      await recordSuccessfulPinVerification(app, userId);

      const friendlyName = sanitizeDeviceName(payload.deviceName);
      const rawVerificationKey = generateDeviceCredential();
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      try {
        await supabaseRestRequest(
          fetcher,
          config,
          token,
          'login_verifications',
          'POST',
          null,
          {
            user_id: userId,
            browser_verification_key: rawVerificationKey,
            device_name: friendlyName,
            created_at: nowIso,
            last_verified_at: nowIso,
            expires_at: expiresAt,
          },
          { Prefer: 'return=minimal' }
        );
      } catch (lvErr) {
        console.warn('[Electron Verify] login_verifications insert note:', lvErr && lvErr.message ? lvErr.message : lvErr);
      }

      const { deviceId } = await registerLocalDeviceForUser(app, userId, friendlyName, rawVerificationKey, expiresAt);

      return {
        verified: true,
        browser_verification_key: rawVerificationKey,
        deviceId,
        deviceName: friendlyName,
      };
    } catch (err) {
      console.error('[Electron device-security:verify-pin] Error:', err);
      return { verified: false, error: 'Internal error verifying PIN. Please retry.' };
    }
  });

  // 3. Enroll Z-PIN for New or Legacy Account
  ipcMain.handle('device-security:enroll-pin', async (_event, rawPayload) => {
    try {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      const config = resolveSupabaseConfig(payload);
      if (!config) {
        return { success: false, error: 'Supabase configuration is invalid or missing.' };
      }

      const auth = await verifySupabaseToken(fetcher, config, payload.token);
      if (!auth.user) {
        return { success: false, error: auth.error };
      }

      const userId = auth.user.id;
      const email = auth.user.email;
      const token = auth.token;
      const { pin, confirmPin, deviceName } = payload;

      const formatCheck = validatePinFormat(pin);
      if (!formatCheck.isValid) {
        return { success: false, error: formatCheck.error };
      }
      if (pin !== confirmPin) {
        return { success: false, error: 'Z-PIN and confirmation PIN do not match.' };
      }

      let existingProf = null;
      try {
        const params = new URLSearchParams({
          select: 'z_pin',
          id: `eq.${userId}`,
          limit: '1',
        });
        const checkRes = await supabaseRestRequest(fetcher, config, token, 'profiles', 'GET', params);
        if (!checkRes.ok) {
          const msg = extractPostgrestError(checkRes, `HTTP ${checkRes.status}`);
          return {
            success: false,
            retryable: true,
            error: `Unable to verify existing account PIN state (${msg}). Please retry.`,
          };
        }
        existingProf = Array.isArray(checkRes.data) ? (checkRes.data[0] || null) : (checkRes.data || null);
      } catch {
        return {
          success: false,
          retryable: true,
          error: 'Unable to verify existing account PIN state. Please retry.',
        };
      }

      const existingLocalPin = getUserPinRecord(app, userId);
      if ((existingProf && typeof existingProf.z_pin === 'string' && existingProf.z_pin.trim().length > 0) || existingLocalPin) {
        return {
          success: false,
          alreadyEnrolled: true,
          error: 'Z-PIN is already configured for this account. Please enter your existing Z-PIN.',
        };
      }

      const cleanPin = pin.trim();
      const encodedPinRecord = await encodePinForStorageAsync(cleanPin);

      let dbSaved = false;
      let lastDbErrorMessage = '';

      if (existingProf) {
        try {
          const updParams = new URLSearchParams({
            id: `eq.${userId}`,
            select: 'id',
          });
          const updRes = await supabaseRestRequest(
            fetcher,
            config,
            token,
            'profiles',
            'PATCH',
            updParams,
            { z_pin: encodedPinRecord },
            { Prefer: 'return=representation' }
          );
          const rows = Array.isArray(updRes.data) ? updRes.data : [];
          if (updRes.ok && rows.length > 0 && rows[0] && rows[0].id) {
            dbSaved = true;
          } else if (!updRes.ok) {
            lastDbErrorMessage = extractPostgrestError(updRes, `Profile update failed (${updRes.status})`);
          }
        } catch (err) {
          lastDbErrorMessage = err && err.message ? err.message : 'Profile update failed';
        }
      }

      if (!dbSaved) {
        try {
          let meta = null;
          try {
            const metaParams = new URLSearchParams({
              select: '*',
              id: `eq.${userId}`,
              limit: '1',
            });
            const metaRes = await supabaseRestRequest(fetcher, config, token, 'profiles', 'GET', metaParams);
            if (metaRes.ok && Array.isArray(metaRes.data) && metaRes.data[0]) {
              meta = metaRes.data[0];
            }
          } catch {}

          const now = new Date();
          const trialStart = now.toISOString();
          const finalStart = (meta && (meta.trial_start || meta.created_at)) || trialStart;
          const computedEnd = new Date(new Date(finalStart).getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
          const finalEnd = (meta && meta.trial_end) || computedEnd;
          const existingType = String((meta && meta.license_type) || '').trim().toLowerCase();
          const rawDevFlag = meta && meta.is_developer;
          const isDevFlag =
            rawDevFlag === true ||
            rawDevFlag === 1 ||
            (typeof rawDevFlag === 'string' &&
              ['true', 'yes', 'y', 't', '1'].includes(rawDevFlag.trim().toLowerCase()));
          const isDevOrPaid =
            isDevFlag ||
            existingType === 'developer' ||
            existingType === 'standard' ||
            existingType === 'professional' ||
            existingType === 'advanced';
          const preservedLicenseType = (meta && meta.license_type) || 'evaluation';
          const preservedLicenseStatus = isDevOrPaid
            ? (meta && meta.license_status) || 'active'
            : (meta && meta.license_status) || (new Date(finalEnd).getTime() > Date.now() ? 'active' : 'expired');

          const upsertPayload = {
            id: userId,
            full_name: (meta && meta.full_name) || (email || '').split('@')[0] || 'User',
            z_pin: encodedPinRecord,
            trial_start: finalStart,
            trial_end: finalEnd,
            license_type: preservedLicenseType,
            license_status: preservedLicenseStatus,
          };

          const upsertParams = new URLSearchParams({ on_conflict: 'id' });
          const upsRes = await supabaseRestRequest(
            fetcher,
            config,
            token,
            'profiles',
            'POST',
            upsertParams,
            upsertPayload,
            { Prefer: 'resolution=merge-duplicates,return=minimal' }
          );

          if (upsRes.ok) {
            dbSaved = true;
          } else {
            lastDbErrorMessage = extractPostgrestError(upsRes, `Profile upsert failed (${upsRes.status})`);
            const compatPayload = {
              id: userId,
              full_name: (meta && meta.full_name) || (email || '').split('@')[0] || 'User',
              z_pin: encodedPinRecord,
              license_type: preservedLicenseType,
              license_status: preservedLicenseStatus,
            };
            const compatRes = await supabaseRestRequest(
              fetcher,
              config,
              token,
              'profiles',
              'POST',
              upsertParams,
              compatPayload,
              { Prefer: 'resolution=merge-duplicates,return=minimal' }
            );
            if (compatRes.ok) {
              dbSaved = true;
            } else {
              const minRes = await supabaseRestRequest(
                fetcher,
                config,
                token,
                'profiles',
                'POST',
                upsertParams,
                { id: userId, z_pin: encodedPinRecord },
                { Prefer: 'resolution=merge-duplicates,return=minimal' }
              );
              if (minRes.ok) {
                dbSaved = true;
              } else {
                lastDbErrorMessage = extractPostgrestError(minRes, `Minimal profile upsert failed (${minRes.status})`);
              }
            }
          }
        } catch (err) {
          lastDbErrorMessage = err && err.message ? err.message : 'Profile upsert failed';
        }
      }

      if (!dbSaved) {
        return {
          success: false,
          retryable: true,
          error: lastDbErrorMessage
            ? `Failed to persist Z-PIN to account profile (${lastDbErrorMessage}). Please run z_pin_migration.sql in Supabase and retry.`
            : 'Failed to persist Z-PIN to account profile. Please ensure database permissions/schema are configured and retry.',
        };
      }

      await enrollLocalUserPin(app, userId, email, cleanPin);

      const rawVerificationKey = generateDeviceCredential();
      const friendlyName = sanitizeDeviceName(deviceName);
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      try {
        await supabaseRestRequest(
          fetcher,
          config,
          token,
          'login_verifications',
          'POST',
          null,
          {
            user_id: userId,
            browser_verification_key: rawVerificationKey,
            device_name: friendlyName,
            created_at: nowIso,
            last_verified_at: nowIso,
            expires_at: expiresAt,
          },
          { Prefer: 'return=minimal' }
        );
      } catch (lvErr) {
        console.warn('[Electron Enroll] login_verifications insert note:', lvErr && lvErr.message ? lvErr.message : lvErr);
      }

      const { deviceId } = await registerLocalDeviceForUser(app, userId, friendlyName, rawVerificationKey, expiresAt);

      return {
        success: true,
        browser_verification_key: rawVerificationKey,
        deviceId,
        deviceName: friendlyName,
      };
    } catch (err) {
      console.error('[Electron device-security:enroll-pin] Error:', err);
      return { success: false, error: 'Internal error enrolling Z-PIN. Please retry.' };
    }
  });

  // 4. List Registered Devices
  ipcMain.handle('device-security:list', async (_event, rawPayload) => {
    try {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      const config = resolveSupabaseConfig(payload);
      if (!config) {
        return { success: false, devices: [], error: 'Supabase configuration is invalid or missing.' };
      }

      const auth = await verifySupabaseToken(fetcher, config, payload.token);
      if (!auth.user) {
        if (auth.retryable) {
          const offlineClaims = extractOfflineJwtClaims(payload.token, config.origin);
          if (offlineClaims) {
            return { success: true, devices: listLocalUserDevices(app, offlineClaims.userId) };
          }
        }
        return { success: false, devices: [], error: auth.error };
      }

      const userId = auth.user.id;
      const token = auth.token;
      let userDevices = [];

      try {
        const params = new URLSearchParams({
          select: 'id,device_name,created_at,last_verified_at,expires_at',
          user_id: `eq.${userId}`,
          order: 'created_at.desc',
        });
        const lvRes = await supabaseRestRequest(fetcher, config, token, 'login_verifications', 'GET', params);
        if (lvRes.ok && Array.isArray(lvRes.data) && lvRes.data.length > 0) {
          const now = Date.now();
          userDevices = lvRes.data
            .filter((v) => !v.expires_at || new Date(v.expires_at).getTime() > now)
            .map((v) => ({
              id: v.id,
              deviceName: v.device_name || 'Authorized Browser',
              createdAt: v.created_at || v.last_verified_at || new Date().toISOString(),
              lastVerifiedAt: v.last_verified_at || v.created_at || new Date().toISOString(),
              isRevoked: false,
            }));
        }
      } catch (err) {
        console.warn('[Electron List] Supabase query note:', err && err.message ? err.message : err);
      }

      if (userDevices.length === 0) {
        userDevices = listLocalUserDevices(app, userId);
      }

      const deduped = [];
      const seenActiveNames = new Set();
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

      return { success: true, devices: deduped };
    } catch (err) {
      console.error('[Electron device-security:list] Error:', err);
      return { success: false, devices: [], error: 'Internal error listing devices.' };
    }
  });

  // 5. Revoke Registered Device
  ipcMain.handle('device-security:revoke', async (_event, rawPayload) => {
    try {
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
      const config = resolveSupabaseConfig(payload);
      if (!config) {
        return { success: false, error: 'Supabase configuration is invalid or missing.' };
      }

      const deviceId = typeof payload.deviceId === 'string' && payload.deviceId.trim() ? payload.deviceId.trim() : null;
      const browserKey = typeof payload.browser_verification_key === 'string' && payload.browser_verification_key.trim()
        ? payload.browser_verification_key.trim()
        : null;

      if (!deviceId && !browserKey) {
        return { success: false, error: 'Missing or invalid deviceId parameter.' };
      }

      const auth = await verifySupabaseToken(fetcher, config, payload.token);
      if (!auth.user) {
        // Ensure offline Sign Out still immediately revokes local desktop device trust
        if (auth.retryable) {
          const offlineClaims = extractOfflineJwtClaims(payload.token, config.origin);
          if (offlineClaims) {
            if (deviceId) {
              await revokeLocalDevice(app, offlineClaims.userId, deviceId);
            }
            if (browserKey) {
              await revokeLocalDeviceByKey(app, offlineClaims.userId, browserKey);
            }
            return { success: true, message: 'Device revoked locally while offline.' };
          }
        }
        return { success: false, error: auth.error };
      }

      const userId = auth.user.id;
      const token = auth.token;

      try {
        if (deviceId) {
          const params = new URLSearchParams({
            id: `eq.${deviceId}`,
            user_id: `eq.${userId}`,
          });
          await supabaseRestRequest(fetcher, config, token, 'login_verifications', 'DELETE', params);
        } else if (browserKey) {
          const params = new URLSearchParams({
            browser_verification_key: `eq.${browserKey}`,
            user_id: `eq.${userId}`,
          });
          await supabaseRestRequest(fetcher, config, token, 'login_verifications', 'DELETE', params);
        }
      } catch (err) {
        console.warn('[Electron Revoke] Supabase delete note:', err && err.message ? err.message : err);
      }

      if (deviceId) {
        await revokeLocalDevice(app, userId, deviceId);
      }
      if (browserKey) {
        await revokeLocalDeviceByKey(app, userId, browserKey);
      }

      return { success: true, message: 'Device revoked successfully.' };
    } catch (err) {
      console.error('[Electron device-security:revoke] Error:', err);
      return { success: false, error: 'Internal error revoking device.' };
    }
  });
}

module.exports = {
  registerDeviceSecurityHandlers,
};
