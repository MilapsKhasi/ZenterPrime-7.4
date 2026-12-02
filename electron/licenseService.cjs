const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const OFFLINE_GRACE_WINDOW_DAYS = 7;
const OFFLINE_GRACE_WINDOW_MS = OFFLINE_GRACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_FILENAME = 'zenterprime_license_envelope_v1.json';

function isValidUuid(val) {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function validateSupabaseConfig(supabaseUrl, supabaseAnonKey) {
  const cleanUrl = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const cleanKey = String(supabaseAnonKey || '').trim();
  if (!cleanUrl || !cleanKey) {
    throw new Error('Missing Supabase configuration.');
  }
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    throw new Error('Invalid Supabase URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const isAllowedHost =
    parsed.protocol === 'https:' && (host === 'supabase.co' || host.endsWith('.supabase.co'));
  if (!isAllowedHost) {
    throw new Error('Untrusted Supabase host rejected.');
  }
  return { url: `${parsed.protocol}//${parsed.host}`, anonKey: cleanKey };
}

function getCacheFilePath(app) {
  const userDataDir = path.resolve(app.getPath('userData'));
  const targetPath = path.resolve(userDataDir, CACHE_FILENAME);
  if (!targetPath.startsWith(userDataDir + path.sep) && targetPath !== path.join(userDataDir, CACHE_FILENAME)) {
    throw new Error('Invalid cache path');
  }
  return targetPath;
}

function deriveLocalHmacKey(userId) {
  const hostMaterial = `${os.hostname()}|${os.platform()}|${os.arch()}|zenterprime-license-v1`;
  return crypto.createHash('sha256').update(`${hostMaterial}|${String(userId || '')}`).digest();
}

function signEnvelopePayload(userId, payloadObj) {
  const key = deriveLocalHmacKey(userId);
  return crypto.createHmac('sha256', key).update(JSON.stringify(payloadObj)).digest('hex');
}

function verifyEnvelopeSignature(userId, payloadObj, signatureHex) {
  if (typeof signatureHex !== 'string' || !/^[0-9a-f]{64}$/i.test(signatureHex)) {
    return false;
  }
  try {
    const expectedHex = signEnvelopePayload(userId, payloadObj);
    const actualBuf = Buffer.from(signatureHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

function normalizePlanId(rawPlan) {
  const val = String(rawPlan || '').trim().toLowerCase();
  if (val === 'professional' || val === 'advanced' || val === 'pro') return 'professional';
  if (val === 'standard' || val === 'basic' || val === 'silver') return 'standard';
  if (val === 'trial' || val === 'evaluation') return 'trial';
  return 'none';
}

function isActivePaidLifecycleState(state) {
  return state === 'active_monthly' || state === 'active_yearly' || state === 'active_lifetime';
}

function computeEntitlements(lifecycleState, plan) {
  const isPaidActive = isActivePaidLifecycleState(lifecycleState);
  const isPro = isPaidActive && plan === 'professional';
  const isStd = isPaidActive && plan !== 'professional';

  if (isPro) {
    return {
      maxDevices: 5,
      multiPcAccess: true,
      dualSync: true,
      hsnSummary: true,
      gstrReports: true,
      purchaseOrders: true,
      stockGroups: true,
      godowns: true,
      workspaceExport: true,
      gstPartnerConnect: true,
      gstPartnerInvoicing: true,
      canWrite: true,
      maxWorkspaces: null,
    };
  }

  if (isStd) {
    return {
      maxDevices: 1,
      multiPcAccess: false,
      dualSync: false,
      hsnSummary: false,
      gstrReports: false,
      purchaseOrders: false,
      stockGroups: false,
      godowns: false,
      workspaceExport: false,
      gstPartnerConnect: false,
      gstPartnerInvoicing: false,
      canWrite: true,
      maxWorkspaces: null,
    };
  }

  if (lifecycleState === 'trial') {
    return {
      maxDevices: 1,
      multiPcAccess: false,
      dualSync: true,
      hsnSummary: true,
      gstrReports: true,
      purchaseOrders: true,
      stockGroups: true,
      godowns: true,
      workspaceExport: true,
      gstPartnerConnect: true,
      gstPartnerInvoicing: true,
      canWrite: true,
      maxWorkspaces: 1,
    };
  }

  return {
    maxDevices: 1,
    multiPcAccess: false,
    dualSync: false,
    hsnSummary: false,
    gstrReports: false,
    purchaseOrders: false,
    stockGroups: false,
    godowns: false,
    workspaceExport: false,
    gstPartnerConnect: false,
    gstPartnerInvoicing: false,
    canWrite: false,
    maxWorkspaces: 1,
  };
}

function computeOfflineGraceUntil(snapshot, nowMs = Date.now()) {
  if (!snapshot) return null;
  if (snapshot.isDeveloper) {
    return new Date(nowMs + OFFLINE_GRACE_WINDOW_MS).toISOString();
  }
  if (!isActivePaidLifecycleState(snapshot.lifecycleState) && snapshot.lifecycleState !== 'trial') {
    return null;
  }
  const graceCapMs = nowMs + OFFLINE_GRACE_WINDOW_MS;
  if (snapshot.billingCycle === 'lifetime') {
    return new Date(graceCapMs).toISOString();
  }
  if (snapshot.expiresAt) {
    const expiryMs = Date.parse(snapshot.expiresAt);
    if (!Number.isNaN(expiryMs)) {
      if (expiryMs <= nowMs) return null;
      return new Date(Math.min(graceCapMs, expiryMs)).toISOString();
    }
  }
  return new Date(graceCapMs).toISOString();
}

function maskLicenseKey(rawKey) {
  if (!rawKey) return null;
  const clean = String(rawKey).trim();
  if (clean.length < 6) return '****';
  return `${clean.slice(0, 4)}-****-${clean.slice(-4)}`;
}

function isDeveloperFlagEnabled(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'true' ||
      normalized === 'yes' ||
      normalized === 'y' ||
      normalized === 't' ||
      normalized === '1'
    );
  }
  return false;
}

function isDeveloperRecord(profile, licRow) {
  if (profile && isDeveloperFlagEnabled(profile.is_developer)) return true;
  if (profile && String(profile.license_type || '').trim().toLowerCase() === 'developer') return true;
  if (licRow && isDeveloperFlagEnabled(licRow.is_developer)) return true;
  if (
    licRow &&
    licRow.metadata &&
    typeof licRow.metadata === 'object' &&
    isDeveloperFlagEnabled(licRow.metadata.is_developer)
  ) {
    return true;
  }
  return false;
}

function applyDeveloperExemption(snapshot) {
  if (!snapshot || !isDeveloperFlagEnabled(snapshot.isDeveloper)) return snapshot;
  const devEntitlements = computeEntitlements('active_lifetime', 'professional');
  return {
    ...snapshot,
    isDeveloper: true,
    lifecycleState: 'active_lifetime',
    plan: 'professional',
    billingCycle: 'lifetime',
    expiresAt: null,
    trialStart: null,
    trialEnd: null,
    trialActive: false,
    entitlements: devEntitlements,
    beacon: {
      status: 'authorized',
      maxDevices: Math.max(5, (snapshot.beacon && snapshot.beacon.maxDevices) || 5),
      activeDevices: Array.isArray(snapshot.beacon && snapshot.beacon.activeDevices)
        ? snapshot.beacon.activeDevices
        : [],
    },
  };
}

function pickPrimaryLicenseRow(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const nowMs = Date.now();
  const scoreRow = (row) => {
    const rawStatus = String(row.status || row.license_status || '').trim().toLowerCase();
    const rawCycle = String(row.billing_cycle || row.billing_period || '').trim().toLowerCase();
    const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    const isUnexpired = rawCycle === 'lifetime' || !row.expires_at || Number.isNaN(expMs) || expMs > nowMs;
    if (isDeveloperRecord(null, row)) return 100;
    if ((rawStatus === 'active' || row.is_active === true) && isUnexpired) return 80;
    if (rawStatus === 'pending_activation' || rawStatus === 'pending') return 50;
    if (rawStatus === 'expired' || !isUnexpired) return 30;
    if (rawStatus === 'cancelled' || rawStatus === 'revoked') return 10;
    return 0;
  };
  return [...rows].sort((a, b) => scoreRow(b) - scoreRow(a))[0] || null;
}

function evaluateDirectAccountState({ auth, profile, licenseRows, workspaceCount, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const licRow = pickPrimaryLicenseRow(licenseRows || []);
  const isDeveloper = isDeveloperRecord(profile, licRow);

  // If profiles.is_developer is YES/true, do not implement the trial system on this account
  if (isDeveloper) {
    const baseDev = {
      serverTime: nowIso,
      userId: auth.userId,
      email: String(auth.email || '').toLowerCase(),
      licenseId: licRow && licRow.id ? String(licRow.id) : null,
      licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
      lifecycleState: 'active_lifetime',
      plan: 'professional',
      billingCycle: 'lifetime',
      priceInr: null,
      startsAt: (licRow && (licRow.starts_at || licRow.created_at)) || (profile && profile.created_at) || auth.createdAt || nowIso,
      expiresAt: null,
      trialStart: null,
      trialEnd: null,
      trialActive: false,
      isDeveloper: true,
      workspaceCount: Number(workspaceCount || 0),
      entitlements: computeEntitlements('active_lifetime', 'professional'),
      beacon: { status: 'authorized', maxDevices: 5, activeDevices: [] },
    };
    const devSnap = applyDeveloperExemption(baseDev);
    devSnap.offlineGraceUntil = computeOfflineGraceUntil(devSnap, nowMs);
    return devSnap;
  }

  const trialStart = (profile && (profile.trial_start || profile.created_at)) || auth.createdAt || nowIso;
  const trialStartMs = Date.parse(trialStart);
  const computedTrialEnd = !Number.isNaN(trialStartMs)
    ? new Date(trialStartMs + 14 * 24 * 60 * 60 * 1000).toISOString()
    : new Date(nowMs + 14 * 24 * 60 * 60 * 1000).toISOString();
  const trialEnd = (profile && profile.trial_end) || computedTrialEnd;
  const trialEndMs = Date.parse(trialEnd);
  const trialActive = !Number.isNaN(trialEndMs) && trialEndMs > nowMs;

  let lifecycleState = trialActive ? 'trial' : 'no_paid_license';
  let plan = trialActive ? 'trial' : 'none';
  let billingCycle = trialActive ? 'trial' : null;
  let expiresAt = trialEnd;
  let startsAt = trialStart;

  if (licRow) {
    const rawStatus = String(licRow.status || licRow.license_status || '').trim().toLowerCase();
    const rawCycle = String(licRow.billing_cycle || licRow.billing_period || 'monthly').trim().toLowerCase();
    const normalizedPlan = normalizePlanId(licRow.plan || licRow.license_type);
    const paidPlan = normalizedPlan === 'professional' ? 'professional' : 'standard';
    const licExpMs = licRow.expires_at ? Date.parse(licRow.expires_at) : NaN;
    const isExpiredByTime = rawCycle !== 'lifetime' && !Number.isNaN(licExpMs) && licExpMs <= nowMs;

    if (rawStatus === 'revoked') {
      lifecycleState = 'revoked';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if (rawStatus === 'cancelled') {
      lifecycleState = 'cancelled';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if (rawStatus === 'pending_activation' || rawStatus === 'pending') {
      if (trialActive) {
        lifecycleState = 'trial';
        plan = 'trial';
        billingCycle = 'trial';
        startsAt = trialStart;
        expiresAt = trialEnd;
      } else {
        lifecycleState = 'pending_activation';
        plan = paidPlan;
        billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
        startsAt = licRow.starts_at || licRow.created_at || startsAt;
        expiresAt = licRow.expires_at || null;
      }
    } else if (rawStatus === 'expired' || isExpiredByTime) {
      lifecycleState = 'expired';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if (rawStatus === 'active' || licRow.is_active === true) {
      plan = paidPlan;
      if (rawCycle === 'lifetime') {
        lifecycleState = 'active_lifetime';
        billingCycle = 'lifetime';
        expiresAt = null;
      } else if (rawCycle === 'yearly' || rawCycle === 'annual') {
        lifecycleState = 'active_yearly';
        billingCycle = 'yearly';
        expiresAt = licRow.expires_at || null;
      } else {
        lifecycleState = 'active_monthly';
        billingCycle = 'monthly';
        expiresAt = licRow.expires_at || null;
      }
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
    }
  }

  const entitlements = computeEntitlements(lifecycleState, plan);
  const snapshot = {
    serverTime: nowIso,
    userId: auth.userId,
    email: String(auth.email || '').toLowerCase(),
    licenseId: licRow && licRow.id ? String(licRow.id) : null,
    licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
    lifecycleState,
    plan,
    billingCycle,
    priceInr: typeof (licRow && licRow.price_inr) === 'number' ? licRow.price_inr : null,
    startsAt,
    expiresAt,
    trialStart,
    trialEnd,
    trialActive: lifecycleState === 'trial',
    isDeveloper: false,
    workspaceCount: Number(workspaceCount || 0),
    entitlements,
    beacon: {
      status: isActivePaidLifecycleState(lifecycleState) ? 'authorized' : 'not_applicable',
      maxDevices: entitlements.maxDevices,
      activeDevices: [],
    },
  };
  snapshot.offlineGraceUntil = computeOfflineGraceUntil(snapshot, nowMs);
  return snapshot;
}

function coerceRpcSnapshot(rpcData, auth) {
  if (!rpcData || typeof rpcData !== 'object') return null;
  const userId = String(rpcData.userId || auth.userId || '');
  if (!userId) return null;
  const isDeveloper = Boolean(rpcData.isDeveloper);
  const plan = normalizePlanId(rpcData.plan);
  const lifecycleState = rpcData.lifecycleState || 'no_paid_license';
  const entitlements = computeEntitlements(lifecycleState, plan);
  const base = {
    serverTime: rpcData.serverTime || new Date().toISOString(),
    userId,
    email: String(rpcData.email || auth.email || '').toLowerCase(),
    licenseId: rpcData.licenseId ? String(rpcData.licenseId) : null,
    licenseKeyMasked: rpcData.licenseKeyMasked ? String(rpcData.licenseKeyMasked) : null,
    lifecycleState,
    plan,
    billingCycle: rpcData.billingCycle || null,
    priceInr: typeof rpcData.priceInr === 'number' ? rpcData.priceInr : null,
    startsAt: rpcData.startsAt || null,
    expiresAt: rpcData.expiresAt || null,
    trialStart: rpcData.trialStart || null,
    trialEnd: rpcData.trialEnd || null,
    trialActive: Boolean(rpcData.trialActive),
    isDeveloper,
    workspaceCount: typeof rpcData.workspaceCount === 'number' ? rpcData.workspaceCount : 0,
    entitlements,
    beacon: {
      status: (rpcData.beacon && rpcData.beacon.status) || 'not_applicable',
      maxDevices:
        rpcData.beacon && typeof rpcData.beacon.maxDevices === 'number'
          ? rpcData.beacon.maxDevices
          : entitlements.maxDevices,
      activeDevices: Array.isArray(rpcData.beacon && rpcData.beacon.activeDevices)
        ? rpcData.beacon.activeDevices
        : [],
    },
  };
  const finalSnap = applyDeveloperExemption(base);
  finalSnap.offlineGraceUntil = computeOfflineGraceUntil(finalSnap);
  return finalSnap;
}

function getFetcher(net) {
  if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  throw new Error('No fetch implementation available.');
}

async function supabaseJsonFetch(fetcher, fullUrl, headers, method = 'GET', bodyObj = undefined) {
  const opts = {
    method,
    headers,
  };
  if (bodyObj !== undefined) {
    opts.body = JSON.stringify(bodyObj);
  }
  const resp = await fetcher(fullUrl, opts);
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text || null;
  }
  return { ok: resp.ok, status: resp.status, data };
}

async function verifyAuthUser(fetcher, config, token) {
  const res = await supabaseJsonFetch(fetcher, `${config.url}/auth/v1/user`, {
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  });
  if (!res.ok || !res.data || !isValidUuid(res.data.id)) {
    return null;
  }
  return {
    userId: String(res.data.id),
    email: String(res.data.email || '').trim().toLowerCase(),
    createdAt: res.data.created_at || null,
  };
}

function saveOfflineEnvelope(app, userId, snapshot) {
  try {
    const filePath = getCacheFilePath(app);
    const offlineGraceUntil = snapshot.offlineGraceUntil || computeOfflineGraceUntil(snapshot);
    const payload = {
      userId,
      cachedAt: new Date().toISOString(),
      offlineGraceUntil,
      snapshot: { ...snapshot, offlineGraceUntil },
    };
    const signature = signEnvelopePayload(userId, payload);
    fs.writeFileSync(filePath, JSON.stringify({ payload, signature }), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Non-fatal local cache write error
  }
}

function clearOfflineEnvelope(app) {
  try {
    const filePath = getCacheFilePath(app);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Non-fatal
  }
}

function readOfflineEnvelope(app, expectedUserId, nowMs = Date.now()) {
  try {
    const filePath = getCacheFilePath(app);
    if (!fs.existsSync(filePath)) {
      return { valid: false, reason: 'no_cache' };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.payload || !parsed.signature) {
      return { valid: false, reason: 'invalid_signature' };
    }
    const { payload, signature } = parsed;
    if (!expectedUserId || payload.userId !== expectedUserId || !payload.snapshot || payload.snapshot.userId !== expectedUserId) {
      return { valid: false, reason: 'user_mismatch' };
    }
    if (!verifyEnvelopeSignature(expectedUserId, payload, signature)) {
      return { valid: false, reason: 'invalid_signature' };
    }

    const snap = applyDeveloperExemption({
      ...payload.snapshot,
      entitlements: computeEntitlements(payload.snapshot.lifecycleState, normalizePlanId(payload.snapshot.plan)),
    });

    if (!snap.isDeveloper) {
      if (
        snap.lifecycleState === 'expired' ||
        snap.lifecycleState === 'cancelled' ||
        snap.lifecycleState === 'revoked' ||
        snap.lifecycleState === 'no_paid_license' ||
        snap.lifecycleState === 'pending_activation'
      ) {
        return { valid: false, reason: 'inactive_license', snapshot: snap };
      }

      if (snap.billingCycle !== 'lifetime' && snap.expiresAt) {
        const expMs = Date.parse(snap.expiresAt);
        if (!Number.isNaN(expMs) && nowMs >= expMs) {
          return {
            valid: false,
            reason: 'license_expired',
            snapshot: {
              ...snap,
              lifecycleState: 'expired',
              entitlements: computeEntitlements('expired', snap.plan),
            },
          };
        }
      }
    }

    const graceIso = payload.offlineGraceUntil || snap.offlineGraceUntil || null;
    if (!graceIso) {
      return { valid: false, reason: 'offline_grace_expired', snapshot: snap };
    }
    const graceMs = Date.parse(graceIso);
    if (Number.isNaN(graceMs) || nowMs >= graceMs) {
      return { valid: false, reason: 'offline_grace_expired', snapshot: snap, offlineGraceUntil: graceIso };
    }

    return { valid: true, snapshot: snap, offlineGraceUntil: graceIso };
  } catch {
    return { valid: false, reason: 'no_cache' };
  }
}

async function fetchDirectSupabaseSnapshot(fetcher, config, token, auth) {
  const headers = {
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };

  let profile = null;
  try {
    const profRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/profiles?select=*&id=eq.${encodeURIComponent(auth.userId)}&limit=1`,
      headers
    );
    if (profRes.ok && Array.isArray(profRes.data) && profRes.data[0]) {
      profile = profRes.data[0];
    }
  } catch {}
  if (!profile) {
    try {
      const profByUserId = await supabaseJsonFetch(
        fetcher,
        `${config.url}/rest/v1/profiles?select=*&user_id=eq.${encodeURIComponent(auth.userId)}&limit=1`,
        headers
      );
      if (profByUserId.ok && Array.isArray(profByUserId.data) && profByUserId.data[0]) {
        profile = profByUserId.data[0];
      }
    } catch {}
  }

  let licenseRows = [];
  try {
    const licRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/licenses?select=*&user_id=eq.${encodeURIComponent(auth.userId)}&limit=20`,
      headers
    );
    if (licRes.ok && Array.isArray(licRes.data)) {
      licenseRows = licRes.data;
    }
  } catch {}

  let workspaceCount = 0;
  try {
    const compRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/companies?select=id&is_deleted=eq.false&or=(created_by.eq.${encodeURIComponent(auth.userId)},user_id.eq.${encodeURIComponent(auth.userId)})`,
      headers
    );
    if (compRes.ok && Array.isArray(compRes.data)) {
      workspaceCount = compRes.data.length;
    }
  } catch {}

  return evaluateDirectAccountState({ auth, profile, licenseRows, workspaceCount });
}

function registerLicenseHandlers(ipcMain, app, net) {
  const fetcher = getFetcher(net);

  ipcMain.handle('license:clear-cache', async () => {
    clearOfflineEnvelope(app);
    return { success: true };
  });

  ipcMain.handle('license:status', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, deviceFingerprint, deviceName, offlineHint } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }

    let config;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      return { success: false, code: 'INVALID_CONFIG', error: err.message };
    }

    if (!offlineHint) {
      try {
        const auth = await verifyAuthUser(fetcher, config, token);
        if (!auth) {
          return { success: false, code: 'UNAUTHENTICATED', error: 'Invalid or expired session.' };
        }

        // Try authoritative RPC first
        const rpcRes = await supabaseJsonFetch(
          fetcher,
          `${config.url}/rest/v1/rpc/get_account_license_state`,
          {
            apikey: config.anonKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          'POST',
          {
            p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
            p_device_name: deviceName ? String(deviceName).slice(0, 120) : null,
            p_record_beacon: true,
          }
        );

        let snapshot = null;
        if (rpcRes.ok && rpcRes.data && typeof rpcRes.data === 'object') {
          snapshot = coerceRpcSnapshot(rpcRes.data, auth);
        }

        if (!snapshot) {
          snapshot = await fetchDirectSupabaseSnapshot(fetcher, config, token, auth);
        }

        saveOfflineEnvelope(app, auth.userId, snapshot);
        return { success: true, snapshot, offlineFallback: false };
      } catch {
        // Network failure -> fall through to offline envelope validation
      }
    }

    // Attempt offline verification using userId extracted safely from JWT sub claim only for cache lookup
    let expectedUserId = null;
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (isValidUuid(claims && claims.sub)) {
          expectedUserId = String(claims.sub);
        }
      }
    } catch {}

    const offlineValidation = readOfflineEnvelope(app, expectedUserId);
    if (offlineValidation.valid && offlineValidation.snapshot) {
      return {
        success: true,
        snapshot: offlineValidation.snapshot,
        offlineFallback: true,
        offlineValidation,
      };
    }

    return {
      success: false,
      code:
        offlineValidation.reason === 'offline_grace_expired'
          ? 'OFFLINE_GRACE_EXPIRED'
          : 'OFFLINE_UNVERIFIED',
      error:
        offlineValidation.reason === 'offline_grace_expired'
          ? 'Your 7-day offline verification window has ended. Connect to the internet to revalidate your license.'
          : 'Internet connection is required to verify your account license.',
      offlineFallback: true,
      offlineValidation,
      isNetworkFailure: true,
    };
  });

  ipcMain.handle('license:activate', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, licenseKey, deviceFingerprint, deviceName, forceTransfer } =
      payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }
    const cleanKey = String(licenseKey || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!cleanKey || cleanKey.length < 6 || cleanKey.length > 64 || !/^[A-Z0-9-]+$/.test(cleanKey)) {
      return { success: false, code: 'INVALID_KEY_FORMAT', error: 'Invalid license activation key format.' };
    }

    let config;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      return { success: false, code: 'INVALID_CONFIG', error: err.message };
    }

    try {
      const auth = await verifyAuthUser(fetcher, config, token);
      if (!auth) {
        return { success: false, code: 'UNAUTHENTICATED', error: 'Invalid or expired session.' };
      }

      const rpcRes = await supabaseJsonFetch(
        fetcher,
        `${config.url}/rest/v1/rpc/activate_account_license`,
        {
          apikey: config.anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        'POST',
        {
          p_license_key: cleanKey,
          p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
          p_device_name: deviceName ? String(deviceName).slice(0, 120) : null,
          p_force_transfer: Boolean(forceTransfer),
        }
      );

      if (rpcRes.ok && rpcRes.data && rpcRes.data.success && rpcRes.data.snapshot) {
        const snap = coerceRpcSnapshot(rpcRes.data.snapshot, auth);
        if (snap) {
          saveOfflineEnvelope(app, auth.userId, snap);
          return { success: true, snapshot: snap };
        }
      }

      if (rpcRes.data && rpcRes.data.error) {
        return {
          success: false,
          code: rpcRes.data.code || 'ACTIVATION_FAILED',
          error: String(rpcRes.data.error),
        };
      }

      return {
        success: false,
        code: 'ACTIVATION_UNAVAILABLE',
        error: 'License activation RPC is unavailable. Please ensure the ZenterPrime licensing schema is deployed.',
      };
    } catch {
      return {
        success: false,
        code: 'NETWORK_ERROR',
        error: 'Unable to reach licensing service. Please check your internet connection.',
        isNetworkFailure: true,
      };
    }
  });

  ipcMain.handle('license:heartbeat', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, deviceFingerprint, deviceName } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }

    let config;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      return { success: false, code: 'INVALID_CONFIG', error: err.message };
    }

    try {
      const auth = await verifyAuthUser(fetcher, config, token);
      if (!auth) {
        return { success: false, code: 'UNAUTHENTICATED', error: 'Invalid or expired session.' };
      }

      const rpcRes = await supabaseJsonFetch(
        fetcher,
        `${config.url}/rest/v1/rpc/get_account_license_state`,
        {
          apikey: config.anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        'POST',
        {
          p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
          p_device_name: deviceName ? String(deviceName).slice(0, 120) : null,
          p_record_beacon: true,
        }
      );

      let snapshot = null;
      if (rpcRes.ok && rpcRes.data && typeof rpcRes.data === 'object') {
        snapshot = coerceRpcSnapshot(rpcRes.data, auth);
      }
      if (!snapshot) {
        snapshot = await fetchDirectSupabaseSnapshot(fetcher, config, token, auth);
      }

      saveOfflineEnvelope(app, auth.userId, snapshot);
      return { success: true, snapshot };
    } catch {
      return { success: false, code: 'NETWORK_ERROR', error: 'Heartbeat failed.', isNetworkFailure: true };
    }
  });

  ipcMain.handle('license:transfer', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, deviceFingerprint, deviceName, releaseDeviceId } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }

    let config;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      return { success: false, code: 'INVALID_CONFIG', error: err.message };
    }

    try {
      const auth = await verifyAuthUser(fetcher, config, token);
      if (!auth) {
        return { success: false, code: 'UNAUTHENTICATED', error: 'Invalid or expired session.' };
      }

      const rpcRes = await supabaseJsonFetch(
        fetcher,
        `${config.url}/rest/v1/rpc/transfer_license_beacon`,
        {
          apikey: config.anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        'POST',
        {
          p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
          p_device_name: deviceName ? String(deviceName).slice(0, 120) : null,
          p_release_device_id: isValidUuid(releaseDeviceId) ? releaseDeviceId : null,
        }
      );

      if (rpcRes.ok && rpcRes.data && rpcRes.data.success && rpcRes.data.snapshot) {
        const snap = coerceRpcSnapshot(rpcRes.data.snapshot, auth);
        if (snap) {
          saveOfflineEnvelope(app, auth.userId, snap);
          return { success: true, snapshot: snap };
        }
      }

      return {
        success: false,
        code: (rpcRes.data && rpcRes.data.code) || 'TRANSFER_FAILED',
        error: (rpcRes.data && rpcRes.data.error) || 'Could not transfer license seat to this PC.',
      };
    } catch {
      return {
        success: false,
        code: 'NETWORK_ERROR',
        error: 'Unable to reach licensing service for transfer.',
        isNetworkFailure: true,
      };
    }
  });
}

module.exports = {
  registerLicenseHandlers,
  evaluateDirectAccountState,
  applyDeveloperExemption,
  pickPrimaryLicenseRow,
  computeEntitlements,
  computeOfflineGraceUntil,
  signEnvelopePayload,
  verifyEnvelopeSignature,
};
