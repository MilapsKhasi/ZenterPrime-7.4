import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { resolveSupabaseClientConfig } from '../lib/supabaseConfig.js';
import {
  computeEntitlements,
  computeOfflineGraceUntil,
  isDeveloperFlagEnabled,
  maskLicenseKey,
  normalizeLicenseKey,
  normalizePlanId,
  validateLicenseKeyFormat,
  type AccountLicenseSnapshot,
  type BillingCycle,
  type LicenseLifecycleState,
  type LicensePlanId
} from '../lib/licensing.js';
import type { ApiRequest, ApiResponse } from './deviceApiHandlers.js';
import {
  validatePinFormat,
  getRateLimitStatus,
  recordFailedPinAttempt,
  recordSuccessfulPinVerification,
  verifyStoredPinAsync,
  encodePinForStorageAsync,
  generateDeviceCredential,
  registerDeviceForUser
} from './deviceSecurity.js';

interface AuthContext {
  userId: string;
  email: string;
  createdAt: string | null;
  token: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  const configured = process.env.LICENSE_SIGNING_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SIGNING_KEY;
}

function getServerSupabaseConfig(): { url: string; anonKey: string; serviceRoleKey: string } {
  const rawUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const rawKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
  const { url, anonKey } = resolveSupabaseClientConfig(rawUrl, rawKey);
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, anonKey, serviceRoleKey };
}

function getAnonSupabase() {
  const { url, anonKey } = getServerSupabaseConfig();
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

function getUserSupabase(token: string) {
  const { url, anonKey } = getServerSupabaseConfig();
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
}

function getOptionalServiceSupabase() {
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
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

function enforcePost(req: ApiRequest, res: ApiResponse): boolean {
  const method = (req.method || '').toUpperCase();
  if (method !== 'POST') {
    sendJson(
      res,
      405,
      { success: false, error: `Method ${method || 'UNKNOWN'} not allowed. Use POST.` },
      { Allow: 'POST' }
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
    sendJson(res, 401, { success: false, code: 'UNAUTHENTICATED', error: 'Unauthorized: Missing Authorization header.' });
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    sendJson(res, 401, { success: false, code: 'UNAUTHENTICATED', error: 'Unauthorized: Missing session token.' });
    return null;
  }

  try {
    const supabase = getAnonSupabase();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      sendJson(res, 401, { success: false, code: 'UNAUTHENTICATED', error: 'Unauthorized: Invalid or expired session token.' });
      return null;
    }

    return {
      userId: data.user.id,
      email: (data.user.email || '').trim().toLowerCase(),
      createdAt: data.user.created_at || null,
      token
    };
  } catch {
    sendJson(res, 401, { success: false, code: 'UNAUTHENTICATED', error: 'Unauthorized: Token verification failed.' });
    return null;
  }
}

function isMissingRpcError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    code === '42883' ||
    code === '42703' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist') ||
    msg.includes('has no field')
  );
}

const BUILTIN_DEVELOPER_EMAILS = ['khasimilap@gmail.com', 'jagrutikhasi@gmail.com'] as const;

function getConfiguredDeveloperEmails(): Set<string> {
  const set = new Set<string>(BUILTIN_DEVELOPER_EMAILS);
  const raw = String(process.env.DEVELOPER_EMAILS || '').trim();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const clean = part.trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

function getConfiguredDeveloperUserIds(): Set<string> {
  const raw = String(process.env.DEVELOPER_USER_IDS || '').trim();
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (clean) set.add(clean);
  }
  return set;
}

export function isServerDeveloperAccount(
  auth: { userId: string; email?: string | null },
  profile?: any,
  licRow?: any,
  userRow?: any
): boolean {
  if (isDeveloperFlagEnabled(profile?.is_developer)) return true;
  if (String(profile?.license_type || '').trim().toLowerCase() === 'developer') return true;
  if (String(profile?.role || '').trim().toLowerCase() === 'developer') return true;
  if (isDeveloperFlagEnabled(licRow?.is_developer)) return true;
  if (licRow?.metadata && typeof licRow.metadata === 'object' && isDeveloperFlagEnabled(licRow.metadata.is_developer)) {
    return true;
  }
  if (String(licRow?.plan || '').trim().toLowerCase() === 'developer') return true;
  if (isDeveloperFlagEnabled(userRow?.is_developer)) return true;
  if (String(userRow?.role || '').trim().toLowerCase() === 'developer') return true;
  const email = String(auth.email || '').trim().toLowerCase();
  if (email && getConfiguredDeveloperEmails().has(email)) return true;
  if (auth.userId && getConfiguredDeveloperUserIds().has(auth.userId)) return true;
  return false;
}

export function applyDeveloperExemption(snapshot: AccountLicenseSnapshot): AccountLicenseSnapshot {
  if (!isDeveloperFlagEnabled(snapshot.isDeveloper)) return snapshot;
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
      maxDevices: Math.max(5, snapshot.beacon?.maxDevices || 5),
      activeDevices: Array.isArray(snapshot.beacon?.activeDevices) ? snapshot.beacon.activeDevices : []
    }
  };
}

export function signLicenseSnapshot(rawSnapshot: AccountLicenseSnapshot): AccountLicenseSnapshot {
  const snapshot = applyDeveloperExemption(rawSnapshot);
  const signedAt = new Date().toISOString();
  const offlineGraceUntil = computeOfflineGraceUntil(snapshot);
  const canonicalPayload = JSON.stringify({
    userId: snapshot.userId,
    email: snapshot.email,
    licenseId: snapshot.licenseId,
    lifecycleState: snapshot.lifecycleState,
    plan: snapshot.plan,
    billingCycle: snapshot.billingCycle,
    expiresAt: snapshot.expiresAt,
    isDeveloper: Boolean(snapshot.isDeveloper),
    offlineGraceUntil,
    signedAt
  });
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(canonicalPayload)
    .digest('hex');

  return {
    ...snapshot,
    signedAt,
    offlineGraceUntil,
    signature
  };
}

function sanitizeFingerprint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().slice(0, 128);
  return clean.length >= 6 ? clean : null;
}

function sanitizeDeviceName(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim().slice(0, 80);
  }
  return 'Windows PC';
}

function coerceRpcSnapshot(rpcData: any, auth?: AuthContext): AccountLicenseSnapshot {
  const isDeveloper = Boolean(
    rpcData.isDeveloper ||
      (auth && isServerDeveloperAccount(auth))
  );
  const plan: LicensePlanId = isDeveloper ? 'professional' : normalizePlanId(rpcData.plan);
  const lifecycleState: LicenseLifecycleState = isDeveloper
    ? 'active_lifetime'
    : ((rpcData.lifecycleState || 'no_paid_license') as LicenseLifecycleState);
  const entitlements = computeEntitlements(lifecycleState, plan);
  const beaconRaw = rpcData.beacon || {};

  return signLicenseSnapshot({
    serverTime: rpcData.serverTime || new Date().toISOString(),
    userId: String(rpcData.userId),
    email: String(rpcData.email || auth?.email || '').toLowerCase(),
    licenseId: rpcData.licenseId ? String(rpcData.licenseId) : null,
    licenseKeyMasked: rpcData.licenseKeyMasked ? String(rpcData.licenseKeyMasked) : null,
    lifecycleState,
    plan,
    billingCycle: (isDeveloper ? 'lifetime' : (rpcData.billingCycle || null)) as BillingCycle,
    priceInr: typeof rpcData.priceInr === 'number' ? rpcData.priceInr : null,
    startsAt: rpcData.startsAt || null,
    expiresAt: isDeveloper ? null : (rpcData.expiresAt || null),
    trialStart: rpcData.trialStart || null,
    trialEnd: rpcData.trialEnd || null,
    trialActive: isDeveloper ? false : Boolean(rpcData.trialActive),
    isDeveloper,
    workspaceCount: typeof rpcData.workspaceCount === 'number' ? rpcData.workspaceCount : 0,
    entitlements,
    beacon: {
      status: isDeveloper ? 'authorized' : (beaconRaw.status || 'not_applicable'),
      maxDevices: typeof beaconRaw.maxDevices === 'number' ? beaconRaw.maxDevices : entitlements.maxDevices,
      activeDevices: Array.isArray(beaconRaw.activeDevices) ? beaconRaw.activeDevices : []
    }
  });
}

function resolvePriceInr(plan: LicensePlanId, billing: BillingCycle): number | null {
  if (plan === 'professional') {
    if (billing === 'monthly') return 999;
    if (billing === 'yearly') return 9999;
    if (billing === 'lifetime') return 49999;
  }
  if (plan === 'standard') {
    if (billing === 'monthly') return 499;
    if (billing === 'yearly') return 4999;
    if (billing === 'lifetime') return 24999;
  }
  return null;
}

export function pickPrimaryLicenseRow(rows: any[]): any | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const rank = (row: any): number => {
    const isDev =
      isDeveloperFlagEnabled(row?.is_developer) ||
      isDeveloperFlagEnabled(row?.metadata?.is_developer);
    if (isDev) return 0;
    const s = String(row?.status || row?.license_status || '').toLowerCase();
    if (s === 'active' || row?.is_active === true || row?.isActive === true) return 1;
    if (s === 'pending_activation') return 2;
    if (s === 'expired') return 3;
    if (s === 'cancelled') return 4;
    if (s === 'revoked') return 5;
    return 6;
  };
  return [...rows].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    const tA = Date.parse(a?.updated_at || a?.activated_at || a?.created_at || '') || 0;
    const tB = Date.parse(b?.updated_at || b?.activated_at || b?.created_at || '') || 0;
    return tB - tA;
  })[0];
}

/**
 * Pure authoritative evaluator shared by fallback handler and end-to-end verification tests.
 */
export function evaluateAccountLicenseState(params: {
  auth: { userId: string; email: string; createdAt: string | null };
  profile: any;
  licenseRows: any[];
  workspaceCount: number;
  now?: Date;
}): AccountLicenseSnapshot {
  const { auth, profile, licenseRows, workspaceCount } = params;
  const now = params.now || new Date();
  const nowMs = now.getTime();
  const licRow = pickPrimaryLicenseRow(licenseRows);

  // Check profiles.is_developer (YES/true) FIRST — bypass the trial system completely for developer accounts
  const isDeveloper = isServerDeveloperAccount(auth, profile, licRow);
  if (isDeveloper) {
    const devEntitlements = computeEntitlements('active_lifetime', 'professional');
    return signLicenseSnapshot({
      serverTime: now.toISOString(),
      userId: auth.userId,
      email: auth.email,
      licenseId: licRow?.id ? String(licRow.id) : null,
      licenseKeyMasked: maskLicenseKey(licRow?.license_key),
      lifecycleState: 'active_lifetime',
      plan: 'professional',
      billingCycle: 'lifetime',
      priceInr: null,
      startsAt: profile?.created_at || auth.createdAt || now.toISOString(),
      expiresAt: null,
      trialStart: null,
      trialEnd: null,
      trialActive: false,
      isDeveloper: true,
      workspaceCount,
      entitlements: devEntitlements,
      beacon: {
        status: 'authorized',
        maxDevices: devEntitlements.maxDevices,
        activeDevices: []
      }
    });
  }

  // Trial strictly anchored to backend account creation / profile.trial_start (never reset)
  const trialStart = profile?.trial_start || profile?.created_at || auth.createdAt || now.toISOString();
  const trialEnd =
    profile?.trial_end ||
    new Date(new Date(trialStart).getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const trialActive = nowMs < Date.parse(trialEnd);

  let plan: LicensePlanId = 'none';
  let billingCycle: BillingCycle = null;
  let lifecycleState: LicenseLifecycleState = 'no_paid_license';
  let startsAt: string | null = null;
  let expiresAt: string | null = null;
  let priceInr: number | null = null;

  if (licRow) {
    plan = normalizePlanId(licRow.plan || licRow.license_type || 'standard');
    if (plan === 'none' || plan === 'trial') plan = 'standard';

    const rawBilling = String(licRow.billing_cycle || licRow.billing_period || 'monthly').toLowerCase();
    billingCycle =
      rawBilling === 'yearly' || rawBilling === 'annual'
        ? 'yearly'
        : rawBilling === 'lifetime'
        ? 'lifetime'
        : 'monthly';
    priceInr = typeof licRow.price_inr === 'number' ? licRow.price_inr : resolvePriceInr(plan, billingCycle);
    startsAt = licRow.starts_at || licRow.activated_at || licRow.created_at || null;
    expiresAt = billingCycle === 'lifetime' ? null : (licRow.expires_at || null);

    const rawStatus = String(licRow.status || licRow.license_status || '').toLowerCase();
    const isRowActiveFlag = licRow.is_active === true || licRow.isActive === true;

    if (rawStatus === 'revoked') {
      lifecycleState = 'revoked';
    } else if (rawStatus === 'cancelled') {
      lifecycleState = 'cancelled';
    } else if (rawStatus === 'pending_activation' && !isRowActiveFlag) {
      lifecycleState = 'pending_activation';
    } else if (
      rawStatus === 'expired' ||
      (billingCycle !== 'lifetime' && expiresAt && nowMs >= Date.parse(expiresAt))
    ) {
      lifecycleState = 'expired';
    } else if (rawStatus === 'active' || isRowActiveFlag) {
      lifecycleState =
        billingCycle === 'lifetime'
          ? 'active_lifetime'
          : billingCycle === 'yearly'
          ? 'active_yearly'
          : 'active_monthly';
    }
  }

  if (lifecycleState === 'no_paid_license' || (lifecycleState === 'pending_activation' && trialActive)) {
    startsAt = trialStart;
    expiresAt = trialEnd;
    if (trialActive) {
      lifecycleState = 'trial';
      plan = 'trial';
      billingCycle = 'trial';
    }
  }

  const entitlements = computeEntitlements(lifecycleState, plan);
  return signLicenseSnapshot({
    serverTime: now.toISOString(),
    userId: auth.userId,
    email: auth.email,
    licenseId: licRow?.id ? String(licRow.id) : null,
    licenseKeyMasked: (licRow?.license_key_hint ? String(licRow.license_key_hint) : null) || maskLicenseKey(licRow?.license_key),
    lifecycleState,
    plan,
    billingCycle,
    priceInr,
    startsAt,
    expiresAt,
    trialStart,
    trialEnd,
    trialActive,
    isDeveloper: false,
    workspaceCount,
    entitlements,
    beacon: {
      status:
        lifecycleState === 'active_monthly' ||
        lifecycleState === 'active_yearly' ||
        lifecycleState === 'active_lifetime'
          ? 'authorized'
          : 'not_applicable',
      maxDevices: entitlements.maxDevices,
      activeDevices: []
    }
  });
}

/**
 * Fallback reader when supabase_license_migration.sql RPCs are not yet deployed.
 * Strictly queries only the authenticated user's own profile, licenses, and workspaces.
 */
async function buildFallbackStatusSnapshot(auth: AuthContext): Promise<AccountLicenseSnapshot> {
  const userClient = getUserSupabase(auth.token);
  const serviceClient = getOptionalServiceSupabase();
  const db = serviceClient || userClient;

  const [profRes, licByIdRes, compRes] = await Promise.all([
    db.from('profiles').select('*').eq('id', auth.userId).maybeSingle(),
    db.from('licenses').select('*').eq('user_id', auth.userId).order('created_at', { ascending: false }).limit(20),
    userClient
      .from('companies')
      .select('id')
      .eq('is_deleted', false)
      .or(`created_by.eq.${auth.userId},user_id.eq.${auth.userId}`)
  ]);

  let profile: any = profRes.data || null;
  if (!profile) {
    try {
      const { data: byUserId } = await db.from('profiles').select('*').eq('user_id', auth.userId).maybeSingle();
      if (byUserId) profile = byUserId;
    } catch {
      // user_id column may not exist on profiles; ignore safely
    }
  }
  if (!profile && auth.email) {
    try {
      const { data: byEmail } = await db.from('profiles').select('*').ilike('email', auth.email).maybeSingle();
      if (byEmail) profile = byEmail;
    } catch {
      // email column may not exist on profiles; ignore safely
    }
  }
  let licenseRows: any[] = Array.isArray(licByIdRes.data) ? licByIdRes.data : [];

  if (licenseRows.length === 0) {
    try {
      const { data: ownerIdRows, error: ownerIdErr } = await db
        .from('licenses')
        .select('*')
        .eq('owner_user_id', auth.userId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (!ownerIdErr && Array.isArray(ownerIdRows) && ownerIdRows.length > 0) {
        licenseRows = ownerIdRows;
      }
    } catch {
      // owner_user_id column may not exist on older schemas; ignore safely
    }
  }

  if (licenseRows.length === 0 && auth.email) {
    try {
      const { data: ownerEmailRows, error: ownerEmailErr } = await db
        .from('licenses')
        .select('*')
        .ilike('owner_email', auth.email)
        .order('created_at', { ascending: false })
        .limit(10);
      if (!ownerEmailErr && Array.isArray(ownerEmailRows) && ownerEmailRows.length > 0) {
        licenseRows = ownerEmailRows;
      }
    } catch {
      // owner_email column may not exist on older schemas; ignore safely
    }
  }

  if (licenseRows.length === 0 && auth.email) {
    try {
      const { data: emailRows, error: emailErr } = await db
        .from('licenses')
        .select('*')
        .is('user_id', null)
        .ilike('email', auth.email)
        .limit(5);
      if (!emailErr && Array.isArray(emailRows) && emailRows.length > 0) {
        licenseRows = emailRows;
      }
    } catch {
      // licenses.email column may not exist on older schemas; ignore safely
    }
  }

  const workspaceCount = Array.isArray(compRes.data) ? compRes.data.length : 0;

  return evaluateAccountLicenseState({
    auth,
    profile,
    licenseRows,
    workspaceCount
  });
}

/* ========================================================================== */
/* 1. POST /api/license/status                                                */
/* ========================================================================== */

export async function handleLicenseStatus(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;
  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const deviceFingerprint = sanitizeFingerprint(body.deviceFingerprint);
    const deviceName = sanitizeDeviceName(body.deviceName);
    const userClient = getUserSupabase(auth.token);

    const { data: rpcData, error: rpcError } = await userClient.rpc('get_account_license_state', {
      p_device_fingerprint: deviceFingerprint,
      p_device_name: deviceName
    });

    if (!rpcError && rpcData?.success) {
      sendJson(res, 200, { success: true, snapshot: coerceRpcSnapshot(rpcData, auth) });
      return;
    }

    if (rpcError && !isMissingRpcError(rpcError)) {
      console.warn('[License Status] RPC error:', rpcError.message);
      sendJson(res, 500, { success: false, error: 'Unable to retrieve account license status. Please retry.' });
      return;
    }

    const fallbackSnapshot = await buildFallbackStatusSnapshot(auth);
    sendJson(res, 200, { success: true, snapshot: fallbackSnapshot });
  } catch (err: any) {
    console.error('[API /license/status] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error checking account license.' });
  }
}

/* ========================================================================== */
/* 2. POST /api/license/activate                                              */
/* ========================================================================== */

export async function handleLicenseActivate(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;
  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const keyCheck = validateLicenseKeyFormat(body.licenseKey);
    if (!keyCheck.valid) {
      sendJson(res, 400, { success: false, code: 'INVALID_KEY_FORMAT', error: keyCheck.error });
      return;
    }

    const deviceFingerprint = sanitizeFingerprint(body.deviceFingerprint);
    const deviceName = sanitizeDeviceName(body.deviceName);
    const forceTransfer = Boolean(body.forceTransfer);
    const userClient = getUserSupabase(auth.token);

    const { data: rpcData, error: rpcError } = await userClient.rpc('activate_account_license', {
      p_license_key: keyCheck.normalized,
      p_device_fingerprint: deviceFingerprint,
      p_device_name: deviceName,
      p_force_transfer: forceTransfer
    });

    if (!rpcError && rpcData) {
      if (rpcData.success) {
        sendJson(res, 200, { success: true, snapshot: coerceRpcSnapshot(rpcData, auth) });
        return;
      }
      const statusCode =
        rpcData.code === 'OWNED_BY_ANOTHER_ACCOUNT' || rpcData.code === 'EMAIL_MISMATCH'
          ? 403
          : rpcData.code === 'KEY_NOT_FOUND'
          ? 404
          : 400;
      sendJson(res, statusCode, {
        success: false,
        code: rpcData.code || 'ACTIVATION_REJECTED',
        error: rpcData.error || 'License key could not be activated.'
      });
      return;
    }

    if (rpcError && !isMissingRpcError(rpcError)) {
      console.warn('[License Activate] RPC error:', rpcError.message);
      sendJson(res, 500, { success: false, error: 'Unable to validate license activation key. Please retry.' });
      return;
    }

    // Server-side service-role fallback ONLY if migration RPC isn't installed yet
    const serviceClient = getOptionalServiceSupabase();
    if (!serviceClient) {
      sendJson(res, 503, {
        success: false,
        code: 'MIGRATION_REQUIRED',
        error: 'License activation backend function is not installed in Supabase yet. Run supabase_license_migration.sql and retry.'
      });
      return;
    }

    const cleanKey = normalizeLicenseKey(keyCheck.normalized);
    const { data: candidates, error: lookupErr } = await serviceClient
      .from('licenses')
      .select('*')
      .ilike('license_key', cleanKey)
      .limit(1);

    if (lookupErr) {
      sendJson(res, 500, { success: false, error: 'Database error verifying license key.' });
      return;
    }

    const lic = Array.isArray(candidates) ? candidates[0] : null;
    if (!lic) {
      sendJson(res, 404, {
        success: false,
        code: 'KEY_NOT_FOUND',
        error: 'License activation key was not found. Please check for typos.'
      });
      return;
    }

    const statusStr = String(lic.status || lic.license_status || '').toLowerCase();
    if (statusStr === 'revoked') {
      sendJson(res, 400, { success: false, code: 'LICENSE_REVOKED', error: 'This license key has been revoked.' });
      return;
    }
    if (statusStr === 'cancelled') {
      sendJson(res, 400, { success: false, code: 'LICENSE_CANCELLED', error: 'This license subscription has been cancelled.' });
      return;
    }
    const billingStr = String(lic.billing_cycle || lic.billing_period || 'monthly').toLowerCase();
    if (
      statusStr === 'expired' ||
      (billingStr !== 'lifetime' && lic.expires_at && Date.now() >= Date.parse(lic.expires_at))
    ) {
      sendJson(res, 400, { success: false, code: 'LICENSE_EXPIRED', error: 'This license key has expired.' });
      return;
    }

    if (lic.user_id && lic.user_id !== auth.userId) {
      sendJson(res, 403, {
        success: false,
        code: 'OWNED_BY_ANOTHER_ACCOUNT',
        error: 'This license key is already linked to another ZenterPrime account.'
      });
      return;
    }

    if (lic.email && String(lic.email).trim().toLowerCase() !== auth.email) {
      sendJson(res, 403, {
        success: false,
        code: 'EMAIL_MISMATCH',
        error: 'This license key is issued to a different email address. Sign in with the purchasing account email.'
      });
      return;
    }

    const plan = normalizePlanId(lic.plan || lic.license_type || 'standard') === 'professional' ? 'professional' : 'standard';
    const billing: BillingCycle =
      billingStr === 'yearly' || billingStr === 'annual' ? 'yearly' : billingStr === 'lifetime' ? 'lifetime' : 'monthly';
    const nowIso = new Date().toISOString();
    const expiresAt =
      billing === 'lifetime'
        ? null
        : lic.expires_at ||
          new Date(Date.now() + (billing === 'yearly' ? 365 : 30) * 24 * 60 * 60 * 1000).toISOString();

    const { error: updErr } = await serviceClient
      .from('licenses')
      .update({
        user_id: auth.userId,
        email: auth.email,
        plan,
        billing_cycle: billing,
        status: 'active',
        license_type: plan === 'professional' ? 'advanced' : 'standard',
        license_status: 'active',
        is_active: true,
        max_devices: plan === 'professional' ? 5 : 1,
        activated_at: lic.activated_at || nowIso,
        starts_at: lic.starts_at || nowIso,
        expires_at: expiresAt,
        updated_at: nowIso
      })
      .eq('id', lic.id);

    if (updErr) {
      sendJson(res, 500, { success: false, error: 'Failed to bind license to account. Please retry.' });
      return;
    }

    const updatedSnapshot = await buildFallbackStatusSnapshot(auth);
    sendJson(res, 200, { success: true, snapshot: updatedSnapshot });
  } catch (err: any) {
    console.error('[API /license/activate] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error activating license key.' });
  }
}

/* ========================================================================== */
/* 3. POST /api/license/beacon/heartbeat                                      */
/* ========================================================================== */

export async function handleBeaconHeartbeat(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;
  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const deviceFingerprint = sanitizeFingerprint(body.deviceFingerprint);
    const deviceName = sanitizeDeviceName(body.deviceName);
    const userClient = getUserSupabase(auth.token);

    const { data: rpcData, error: rpcError } = await userClient.rpc('license_beacon_heartbeat', {
      p_device_fingerprint: deviceFingerprint,
      p_device_name: deviceName
    });

    if (!rpcError && rpcData?.success) {
      sendJson(res, 200, { success: true, snapshot: coerceRpcSnapshot(rpcData, auth) });
      return;
    }

    if (rpcError && !isMissingRpcError(rpcError)) {
      sendJson(res, 500, { success: false, error: 'License Beacon heartbeat failed.' });
      return;
    }

    const fallbackSnapshot = await buildFallbackStatusSnapshot(auth);
    sendJson(res, 200, { success: true, snapshot: fallbackSnapshot });
  } catch (err: any) {
    console.error('[API /license/beacon/heartbeat] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error during License Beacon heartbeat.' });
  }
}

/* ========================================================================== */
/* 4. POST /api/license/beacon/transfer                                       */
/* ========================================================================== */

export async function handleBeaconTransfer(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;
  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const deviceFingerprint = sanitizeFingerprint(body.deviceFingerprint);
    if (!deviceFingerprint) {
      sendJson(res, 400, { success: false, error: 'Valid device fingerprint is required for License Beacon transfer.' });
      return;
    }

    const deviceName = sanitizeDeviceName(body.deviceName);
    const releaseDeviceId =
      typeof body.releaseDeviceId === 'string' && /^[0-9a-f-]{36}$/i.test(body.releaseDeviceId.trim())
        ? body.releaseDeviceId.trim()
        : null;

    const userClient = getUserSupabase(auth.token);

    const { data: rpcData, error: rpcError } = await userClient.rpc('transfer_license_beacon', {
      p_device_fingerprint: deviceFingerprint,
      p_device_name: deviceName,
      p_release_device_id: releaseDeviceId
    });

    if (!rpcError && rpcData) {
      if (rpcData.success) {
        sendJson(res, 200, { success: true, snapshot: coerceRpcSnapshot(rpcData, auth) });
        return;
      }
      sendJson(res, 400, { success: false, error: rpcData.error || 'License seat transfer was rejected.' });
      return;
    }

    if (rpcError && !isMissingRpcError(rpcError)) {
      sendJson(res, 500, { success: false, error: 'Unable to complete License Beacon transfer.' });
      return;
    }

    sendJson(res, 503, {
      success: false,
      code: 'MIGRATION_REQUIRED',
      error: 'License Beacon transfer RPC is not deployed yet. Run supabase_license_migration.sql in Supabase.'
    });
  } catch (err: any) {
    console.error('[API /license/beacon/transfer] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error transferring license seat.' });
  }
}

/* ========================================================================== */
/* 5. License Key Lookup -> Account Password -> Z-PIN Hash Login Flow         */
/* ========================================================================== */

const LOOKUP_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LOOKUP_RATE_LIMIT_MAX_FAILS = 10;
const lookupRateLimiter = new Map<string, { fails: number; resetAt: number }>();

function getClientIpKey(req: ApiRequest): string {
  const xff = req.headers['x-forwarded-for'] ?? req.headers['X-Forwarded-For'];
  const first = Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '';
  const addr = first.trim() || req.socket?.remoteAddress || 'unknown';
  return addr.slice(0, 64);
}

function checkLookupRateLimit(bucketKey: string): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const entry = lookupRateLimiter.get(bucketKey);
  if (!entry || now >= entry.resetAt) {
    lookupRateLimiter.delete(bucketKey);
    return { allowed: true };
  }
  if (entry.fails >= LOOKUP_RATE_LIMIT_MAX_FAILS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }
  return { allowed: true };
}

function recordLookupFailure(bucketKey: string): void {
  const now = Date.now();
  const entry = lookupRateLimiter.get(bucketKey);
  if (!entry || now >= entry.resetAt) {
    lookupRateLimiter.set(bucketKey, { fails: 1, resetAt: now + LOOKUP_RATE_LIMIT_WINDOW_MS });
  } else {
    entry.fails += 1;
  }
}

function clearLookupFailures(bucketKey: string): void {
  lookupRateLimiter.delete(bucketKey);
}

function computeSha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function buildCandidateLicenseHashes(rawKey: string, normalizedKey: string): { lowerHashes: string[]; allHashes: string[] } {
  const trimmed = String(rawKey || '').trim();
  const compact = trimmed.replace(/\s+/g, '');
  const upperNoDash = normalizedKey.replace(/-/g, '');
  const lowerFull = normalizedKey.toLowerCase();
  const lowerNoDash = upperNoDash.toLowerCase();

  const variants = new Set<string>([normalizedKey, upperNoDash, lowerFull, lowerNoDash, trimmed, compact]);
  const lowerSet = new Set<string>();
  const allSet = new Set<string>();

  for (const variant of variants) {
    if (!variant) continue;
    const h = computeSha256Hex(variant).toLowerCase();
    lowerSet.add(h);
    allSet.add(h);
    allSet.add(h.toUpperCase());
  }

  return {
    lowerHashes: Array.from(lowerSet),
    allHashes: Array.from(allSet)
  };
}

function timingSafeHexEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(cleanA) || !/^[0-9a-f]+$/.test(cleanB) || cleanA.length !== cleanB.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanA, 'hex'), Buffer.from(cleanB, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Verifies that the entered license activation key matches the stored license_key_hint:
 * - First letter must match exactly
 * - Last letter must match exactly
 * - Visible unmasked prefix/suffix characters in the hint must match
 */
function doesLicenseHintMatch(normalizedKey: string, storedHint: string | null | undefined): boolean {
  if (!storedHint || typeof storedHint !== 'string') return false;
  const key = normalizedKey.trim().toUpperCase();
  const hint = storedHint.trim().toUpperCase();
  if (key.length < 2 || hint.length < 2) return false;

  // Exact first and last character match
  if (key[0] !== hint[0]) return false;
  if (key[key.length - 1] !== hint[hint.length - 1]) return false;

  const isMaskChar = (ch: string) => ch === '*' || ch === '•' || ch === '·' || ch === '…';

  // If hint masks characters in-place with '*', verify every unmasked character matches
  if (hint.length === key.length) {
    for (let i = 0; i < hint.length; i++) {
      if (!isMaskChar(hint[i]) && hint[i] !== key[i]) {
        return false;
      }
    }
    return true;
  }

  // Fallback for shortened hints or dashless input: compare alphanumeric leading/trailing segments
  const keyAlnum = key.replace(/[^A-Z0-9]/g, '');
  const leadingRaw = hint.match(/^[^*•·….\s]+/)?.[0] || '';
  const trailingRaw = hint.match(/[^*•·….\s]+$/)?.[0] || '';
  const leadingAlnum = leadingRaw.replace(/[^A-Z0-9]/g, '');
  const trailingAlnum = trailingRaw.replace(/[^A-Z0-9]/g, '');

  if (leadingAlnum && !keyAlnum.startsWith(leadingAlnum)) return false;
  if (trailingAlnum && !keyAlnum.endsWith(trailingAlnum)) return false;

  return true;
}

interface LicenseChallengePayload {
  stage: 'key_verified' | 'password_setup_ready';
  licenseId: string;
  email: string;
  keyHashes: string[];
  passwordSha256?: string;
  exp: number;
}

function getChallengeEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(getSigningSecret(), 'utf8').digest();
}

function encryptChallengeToken(payload: LicenseChallengePayload): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getChallengeEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptChallengeToken(
  token: unknown,
  expectedStage: 'key_verified' | 'password_setup_ready'
): LicenseChallengePayload | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [ivB64, tagB64, encB64] = parts;
  if (!ivB64 || !tagB64 || !encB64) return null;

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encrypted = Buffer.from(encB64, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || encrypted.length === 0) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', getChallengeEncryptionKey(), iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const decoded = JSON.parse(decrypted) as LicenseChallengePayload;

    if (!decoded || decoded.stage !== expectedStage) return null;
    if (typeof decoded.exp !== 'number' || Date.now() > decoded.exp) return null;
    if (!decoded.licenseId || !decoded.email || !Array.isArray(decoded.keyHashes) || decoded.keyHashes.length === 0) {
      return null;
    }
    if (expectedStage === 'password_setup_ready' && !decoded.passwordSha256) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function validateNewAccountPassword(password: string, confirmPassword?: string): { valid: boolean; error?: string } {
  if (!password || typeof password !== 'string') {
    return { valid: false, error: 'Please create a new account password.' };
  }
  if (password.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must be 128 characters or fewer.' };
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return { valid: false, error: 'Password must include at least one letter and one number.' };
  }
  if (confirmPassword !== undefined && password !== confirmPassword) {
    return { valid: false, error: 'Passwords do not match. Please re-enter the same password.' };
  }
  return { valid: true };
}

async function resolveOrCreateAuthUserWithPassword(
  serviceClient: any,
  email: string,
  password: string,
  preferredUserId?: string | null
): Promise<{ userId: string; createdAt: string | null } | { error: string }> {
  let existingUserId: string | null = preferredUserId ? String(preferredUserId) : null;
  let existingCreatedAt: string | null = null;

  if (existingUserId) {
    try {
      const { data: userRes } = await serviceClient.auth.admin.getUserById(existingUserId);
      if (userRes?.user?.id) {
        const authEmail = String(userRes.user.email || '').trim().toLowerCase();
        if (!authEmail || authEmail === email) {
          existingUserId = userRes.user.id;
          existingCreatedAt = userRes.user.created_at || null;
        } else {
          existingUserId = null;
        }
      } else {
        existingUserId = null;
      }
    } catch {
      existingUserId = null;
    }
  }

  if (!existingUserId) {
    try {
      const { data: pubUser } = await serviceClient
        .from('users')
        .select('id, created_at')
        .ilike('email', email)
        .maybeSingle();
      if (pubUser?.id) {
        existingUserId = String(pubUser.id);
        existingCreatedAt = pubUser.created_at || null;
      }
    } catch {
      // Ignore lookup fallback error
    }
  }

  if (existingUserId) {
    const { data: updData, error: updErr } = await serviceClient.auth.admin.updateUserById(existingUserId, {
      password,
      email_confirm: true
    });
    if (!updErr && updData?.user?.id) {
      return {
        userId: updData.user.id,
        createdAt: updData.user.created_at || existingCreatedAt
      };
    }
  }

  // Try creating a brand-new verified Supabase Auth account with the new password
  const { data: createData, error: createErr } = await serviceClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true
  });

  if (!createErr && createData?.user?.id) {
    return {
      userId: createData.user.id,
      createdAt: createData.user.created_at || null
    };
  }

  // If the user already existed in auth.users (not yet mirrored in public.users), locate and update password
  const errMsg = String(createErr?.message || '').toLowerCase();
  if (errMsg.includes('already') || errMsg.includes('exists') || errMsg.includes('registered')) {
    try {
      let page = 1;
      while (page <= 10) {
        const { data: listData, error: listErr } = await serviceClient.auth.admin.listUsers({
          page,
          perPage: 200
        });
        if (listErr || !Array.isArray(listData?.users) || listData.users.length === 0) break;
        const found = listData.users.find((u: any) => String(u.email || '').trim().toLowerCase() === email);
        if (found?.id) {
          const { data: updData, error: updErr } = await serviceClient.auth.admin.updateUserById(found.id, {
            password,
            email_confirm: true
          });
          if (!updErr && updData?.user?.id) {
            return {
              userId: updData.user.id,
              createdAt: updData.user.created_at || found.created_at || null
            };
          }
          return { error: updErr?.message || 'Unable to set password for your account.' };
        }
        if (listData.users.length < 200) break;
        page += 1;
      }
    } catch {
      // Fall through to error
    }
  }

  return { error: createErr?.message || 'Unable to set up account password.' };
}

export async function handleLicenseKeyLookup(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;

  const ipBucket = `lookup:${getClientIpKey(req)}`;
  const rate = checkLookupRateLimit(ipBucket);
  if (!rate.allowed) {
    sendJson(res, 429, {
      success: false,
      code: 'RATE_LIMITED',
      error: `Too many failed license key attempts. Please wait ${rate.retryAfterSeconds} seconds and try again.`
    });
    return;
  }

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const keyCheck = validateLicenseKeyFormat(body.licenseKey);
    if (!keyCheck.valid) {
      recordLookupFailure(ipBucket);
      sendJson(res, 400, { success: false, code: 'INVALID_KEY_FORMAT', error: keyCheck.error });
      return;
    }

    const rawKey = String(body.licenseKey || '');
    const normalizedKey = normalizeLicenseKey(keyCheck.normalized);
    const keyAlnum = normalizedKey.replace(/[^A-Z0-9]/g, '');
    const firstChar = normalizedKey[0] || '';
    const lastChar = normalizedKey[normalizedKey.length - 1] || '';
    const { lowerHashes, allHashes } = buildCandidateLicenseHashes(rawKey, normalizedKey);

    const serviceClient = getOptionalServiceSupabase();
    let matchedRow: any = null;

    if (serviceClient) {
      // Search inside public.licenses ONLY for the entered license key hash
      const { data: hashRows, error: dbErr } = await serviceClient
        .from('licenses')
        .select(
          'id, user_id, owner_user_id, owner_email, business_name, plan, edition, billing_period, status, license_status, license_key_hint, license_key_hash, activated_at, expires_at, z_pin_hash'
        )
        .in('license_key_hash', allHashes)
        .limit(10);

      if (dbErr) {
        console.error('[API /license/lookup-key] Database error:', dbErr.message);
        sendJson(res, 500, { success: false, error: 'Unable to verify license key against database.' });
        return;
      }

      let candidateRows = Array.isArray(hashRows) ? hashRows : [];

      // Secondary hint-anchored lookup inside public.licenses in case stored hash had trailing spaces
      if (candidateRows.length === 0 && /^[A-Z0-9]$/.test(firstChar) && /^[A-Z0-9]$/.test(lastChar)) {
        const { data: hintRows } = await serviceClient
          .from('licenses')
          .select(
            'id, user_id, owner_user_id, owner_email, business_name, plan, edition, billing_period, status, license_status, license_key_hint, license_key_hash, activated_at, expires_at, z_pin_hash'
          )
          .ilike('license_key_hint', `${firstChar}%${lastChar}`)
          .limit(25);
        if (Array.isArray(hintRows)) {
          candidateRows = hintRows;
        }
      }

      matchedRow = candidateRows.find((row: any) => {
        const hashOk = lowerHashes.some((h) => timingSafeHexEqual(row.license_key_hash, h));
        const hintOk = doesLicenseHintMatch(normalizedKey, row.license_key_hint);
        return hashOk && hintOk;
      });
    } else {
      // Fallback when SUPABASE_SERVICE_ROLE_KEY is not set in server env: call SECURITY DEFINER RPC
      const anonClient = getAnonSupabase();
      const { data: rpcData, error: rpcErr } = await anonClient.rpc('verify_license_key_for_login', {
        p_first_char: firstChar,
        p_last_char: lastChar,
        p_key_alnum: keyAlnum,
        p_candidate_hashes: lowerHashes
      });

      if (rpcErr) {
        if (isMissingRpcError(rpcErr)) {
          sendJson(res, 503, {
            success: false,
            code: 'SERVICE_ROLE_NOT_CONFIGURED',
            error:
              'Server license verification is not configured yet. Add SUPABASE_SERVICE_ROLE_KEY in environment secrets or run supabase_license_key_login_rpc.sql in Supabase SQL Editor.'
          });
          return;
        }
        console.error('[API /license/lookup-key] RPC error:', rpcErr.message);
        sendJson(res, 500, { success: false, error: 'Unable to verify license key against database.' });
        return;
      }

      if (rpcData?.found && rpcData?.license) {
        matchedRow = {
          id: rpcData.license.id,
          owner_email: rpcData.license.owner_email,
          business_name: rpcData.license.business_name,
          plan: rpcData.license.plan,
          billing_period: rpcData.license.billing_period,
          status: rpcData.license.status,
          expires_at: rpcData.license.expires_at,
          has_z_pin: Boolean(rpcData.license.has_z_pin)
        };
      }
    }

    if (!matchedRow) {
      recordLookupFailure(ipBucket);
      sendJson(res, 404, {
        success: false,
        code: 'KEY_NOT_FOUND',
        error: 'Invalid license activation key. Please check the key and try again.'
      });
      return;
    }

    const rawStatus = String(matchedRow.status || matchedRow.license_status || '').trim().toLowerCase();
    if (rawStatus === 'revoked') {
      sendJson(res, 400, {
        success: false,
        code: 'LICENSE_REVOKED',
        error: 'This license key has been revoked and cannot be used.'
      });
      return;
    }
    if (rawStatus === 'cancelled') {
      sendJson(res, 400, {
        success: false,
        code: 'LICENSE_CANCELLED',
        error: 'This license subscription has been cancelled.'
      });
      return;
    }

    const rawBilling = String(matchedRow.billing_period || 'monthly').trim().toLowerCase();
    if (
      rawStatus === 'expired' ||
      (rawBilling !== 'lifetime' && matchedRow.expires_at && Date.now() >= Date.parse(matchedRow.expires_at))
    ) {
      sendJson(res, 400, {
        success: false,
        code: 'LICENSE_EXPIRED',
        error: 'This license key has expired. Please renew your plan to continue.'
      });
      return;
    }

    let ownerEmail = String(matchedRow.owner_email || '').trim().toLowerCase();
    const linkedUserId = matchedRow.owner_user_id || matchedRow.user_id || null;
    if (!ownerEmail && linkedUserId && serviceClient) {
      try {
        const { data: userRes } = await serviceClient.auth.admin.getUserById(String(linkedUserId));
        ownerEmail = String(userRes?.user?.email || '').trim().toLowerCase();
      } catch {
        // Ignore admin lookup errors safely
      }
    }

    if (!ownerEmail) {
      sendJson(res, 400, {
        success: false,
        code: 'EMAIL_MISSING',
        error: 'No account email is linked to this license yet. Please contact support.'
      });
      return;
    }

    clearLookupFailures(ipBucket);

    const plan =
      normalizePlanId(matchedRow.plan || matchedRow.edition || 'standard') === 'professional'
        ? 'professional'
        : 'standard';

    const challengeToken = encryptChallengeToken({
      stage: 'key_verified',
      licenseId: String(matchedRow.id),
      email: ownerEmail,
      keyHashes: lowerHashes,
      exp: Date.now() + 15 * 60 * 1000
    });

    // Never return license_key_hint, license_key_hash, or z_pin_hash to the frontend
    sendJson(res, 200, {
      success: true,
      challengeToken,
      license: {
        id: String(matchedRow.id),
        email: ownerEmail,
        plan,
        billingPeriod: rawBilling,
        status: rawStatus || 'pending_activation',
        businessName: matchedRow.business_name ? String(matchedRow.business_name) : null,
        expiresAt: matchedRow.expires_at || null,
        hasZPin: Boolean(
          matchedRow.has_z_pin ||
            (matchedRow.z_pin_hash && String(matchedRow.z_pin_hash).trim().length > 0)
        )
      }
    });
  } catch (err: any) {
    console.error('[API /license/lookup-key] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error verifying license key.' });
  }
}

export async function handleLicenseVerifyPassword(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;

  const ipBucket = `pwdsetup:${getClientIpKey(req)}`;
  const rate = checkLookupRateLimit(ipBucket);
  if (!rate.allowed) {
    sendJson(res, 429, {
      success: false,
      code: 'RATE_LIMITED',
      error: `Too many requests. Please wait ${rate.retryAfterSeconds} seconds and try again.`
    });
    return;
  }

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const challenge = decryptChallengeToken(body.challengeToken, 'key_verified');
    if (!challenge) {
      sendJson(res, 401, {
        success: false,
        code: 'CHALLENGE_EXPIRED',
        error: 'License verification session expired. Please enter your license key again.'
      });
      return;
    }

    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : undefined;
    const pwdCheck = validateNewAccountPassword(password, confirmPassword);
    if (!pwdCheck.valid) {
      recordLookupFailure(ipBucket);
      sendJson(res, 400, {
        success: false,
        code: 'INVALID_PASSWORD_SETUP',
        error: pwdCheck.error || 'Please choose a stronger password.'
      });
      return;
    }

    clearLookupFailures(ipBucket);

    // Defer password persistence until after the user's Z-PIN is verified in the next step
    const passwordSha256 = computeSha256Hex(password);
    const pinStepToken = encryptChallengeToken({
      stage: 'password_setup_ready',
      licenseId: challenge.licenseId,
      email: challenge.email,
      keyHashes: challenge.keyHashes,
      passwordSha256,
      exp: Date.now() + 10 * 60 * 1000
    });

    sendJson(res, 200, {
      success: true,
      pinStepToken,
      email: challenge.email
    });
  } catch (err: any) {
    console.error('[API /license/verify-password] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error validating new account password.' });
  }
}

export async function handleLicenseVerifyZPinLogin(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!enforcePost(req, res)) return;

  try {
    const body = await parseJsonBody(req);
    if (body === null) {
      sendJson(res, 400, { success: false, error: 'Invalid JSON request payload.' });
      return;
    }

    const challenge = decryptChallengeToken(body.pinStepToken, 'password_setup_ready');
    if (!challenge || !challenge.passwordSha256) {
      sendJson(res, 401, {
        success: false,
        code: 'CHALLENGE_EXPIRED',
        error: 'Verification session expired. Please start again with your license key.'
      });
      return;
    }

    const email = challenge.email;
    const rateBucketId = `license:${challenge.licenseId}`;

    const rateStatus = getRateLimitStatus(rateBucketId);
    if (!rateStatus.allowed) {
      sendJson(res, 429, {
        success: false,
        locked: true,
        retryAfterSeconds: rateStatus.retryAfterSeconds,
        lockedUntil: rateStatus.lockedUntil,
        remainingAttempts: 0,
        error: `Too many failed Z-PIN attempts. Please wait ${rateStatus.retryAfterSeconds} seconds.`
      });
      return;
    }

    const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
    const pinCheck = validatePinFormat(pin);
    if (!pinCheck.isValid) {
      const failResult = await recordFailedPinAttempt(rateBucketId);
      sendJson(res, 400, {
        success: false,
        error: pinCheck.error || 'Please enter a valid 4-digit Z-PIN.',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    const password = typeof body.password === 'string' ? body.password : '';
    const pwdCheck = validateNewAccountPassword(password);
    if (!pwdCheck.valid || !timingSafeHexEqual(computeSha256Hex(password), challenge.passwordSha256)) {
      sendJson(res, 400, {
        success: false,
        error: 'New password mismatch. Please go back and set up your account password again.'
      });
      return;
    }

    const passwordSha256 = challenge.passwordSha256;
    const friendlyName = sanitizeDeviceName(body.deviceName);
    const rawVerificationKey = generateDeviceCredential();
    const serviceClient = getOptionalServiceSupabase();
    const anonClient = getAnonSupabase();

    if (!serviceClient) {
      // Fallback via SECURITY DEFINER RPC when SUPABASE_SERVICE_ROLE_KEY is not configured
      const invokeSetupRpc = async () =>
        await anonClient.rpc('setup_license_account_with_zpin', {
          p_license_id: challenge.licenseId,
          p_license_key_hashes: challenge.keyHashes,
          p_pin: pin,
          p_pin_sha256: computeSha256Hex(pin),
          p_new_password: password,
          p_password_sha256: passwordSha256,
          p_device_name: friendlyName,
          p_browser_key: rawVerificationKey
        });

      let { data: rpcRes, error: rpcErr } = await invokeSetupRpc();

      if (rpcErr) {
        if (isMissingRpcError(rpcErr)) {
          sendJson(res, 503, {
            success: false,
            error:
              'Server password setup & Z-PIN verification is not configured yet. Add SUPABASE_SERVICE_ROLE_KEY in environment secrets or run the updated supabase_license_key_login_rpc.sql in Supabase SQL Editor.'
          });
          return;
        }
        console.error('[API /license/verify-zpin-login] RPC error:', rpcErr.message);
        sendJson(res, 500, { success: false, error: 'Unable to verify Z-PIN against database.' });
        return;
      }

      if (!rpcRes?.matched) {
        const failResult = await recordFailedPinAttempt(rateBucketId);
        const statusCode = rpcRes?.code === 'LOCKED' ? 429 : rpcRes?.code === 'PIN_MISMATCH' ? 401 : 400;
        sendJson(res, statusCode, {
          success: false,
          code: rpcRes?.code,
          error: rpcRes?.error || 'Incorrect Z-PIN. Please try again.',
          remainingAttempts:
            typeof rpcRes?.remainingAttempts === 'number' ? rpcRes.remainingAttempts : failResult.remainingAttempts,
          locked: Boolean(rpcRes?.locked || failResult.locked),
          retryAfterSeconds:
            typeof rpcRes?.retryAfterSeconds === 'number' && rpcRes.retryAfterSeconds > 0
              ? rpcRes.retryAfterSeconds
              : failResult.retryAfterSeconds,
          lockedUntil: failResult.lockedUntil
        });
        return;
      }

      // If Z-PIN matched but no auth.users row exists yet, create it cleanly via GoTrue then finalize in RPC
      if (rpcRes.user_exists === false) {
        const { error: signUpErr } = await anonClient.auth.signUp({ email, password });
        if (signUpErr && !String(signUpErr.message || '').toLowerCase().includes('already')) {
          sendJson(res, 500, {
            success: false,
            error: signUpErr.message || 'Unable to initialize your account. Please try again.'
          });
          return;
        }

        const secondCall = await invokeSetupRpc();
        rpcRes = secondCall.data;
        rpcErr = secondCall.error;
        if (rpcErr || !rpcRes?.matched || !rpcRes?.user_exists) {
          sendJson(res, 500, {
            success: false,
            error: rpcRes?.error || rpcErr?.message || 'Unable to finalize account password setup.'
          });
          return;
        }
      }

      const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
        email,
        password
      });

      if (signInErr || !signInData?.session || !signInData?.user) {
        sendJson(res, 401, {
          success: false,
          error: signInErr?.message || 'Password was set, but automatic sign-in failed. Please log in with your new password.'
        });
        return;
      }

      const userId = signInData.user.id;
      await recordSuccessfulPinVerification(rateBucketId);
      await recordSuccessfulPinVerification(userId);
      await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

      sendJson(res, 200, {
        success: true,
        session: {
          access_token: signInData.session.access_token,
          refresh_token: signInData.session.refresh_token
        },
        browser_verification_key: rawVerificationKey,
        user: {
          id: userId,
          email
        },
        license: rpcRes.license
      });
      return;
    }

    // Service-role path: verify license hash & Z-PIN before creating/updating account password
    const { data: lic, error: licErr } = await serviceClient
      .from('licenses')
      .select(
        'id, user_id, owner_user_id, owner_email, plan, edition, billing_period, status, license_status, license_key_hash, activated_at, expires_at, z_pin_hash'
      )
      .eq('id', challenge.licenseId)
      .maybeSingle();

    if (licErr || !lic) {
      sendJson(res, 404, { success: false, error: 'License record could not be found.' });
      return;
    }

    const hashMatches = challenge.keyHashes.some((h) => timingSafeHexEqual(lic.license_key_hash, h));
    if (!hashMatches) {
      sendJson(res, 403, { success: false, error: 'License verification failed. Please enter your license key again.' });
      return;
    }

    if (lic.owner_email && String(lic.owner_email).trim().toLowerCase() !== email) {
      sendJson(res, 403, { success: false, error: 'This license is bound to a different email address.' });
      return;
    }

    const preferredUserId = lic.owner_user_id || lic.user_id || null;
    let existingProfile: any = null;
    if (preferredUserId) {
      const { data: profData } = await serviceClient
        .from('profiles')
        .select('id, z_pin, full_name')
        .eq('id', preferredUserId)
        .maybeSingle();
      existingProfile = profData || null;
    }

    const storedLicensePinHash =
      lic.z_pin_hash && String(lic.z_pin_hash).trim().length > 0 ? String(lic.z_pin_hash).trim() : null;
    const storedProfilePinHash =
      existingProfile?.z_pin && String(existingProfile.z_pin).trim().length > 0
        ? String(existingProfile.z_pin).trim()
        : null;

    if (!storedLicensePinHash && !storedProfilePinHash) {
      sendJson(res, 400, {
        success: false,
        code: 'ZPIN_NOT_FOUND',
        error: 'No Z-PIN hash is configured for this license or account yet.'
      });
      return;
    }

    // Verify entered Z-PIN against stored hash in licenses.z_pin_hash (bcrypt/SHA-256/scrypt) or profiles.z_pin
    let pinMatched = false;
    if (storedLicensePinHash) {
      pinMatched = await verifyStoredPinAsync(pin, storedLicensePinHash);
    }
    if (!pinMatched && storedProfilePinHash) {
      pinMatched = await verifyStoredPinAsync(pin, storedProfilePinHash);
    }

    if (!pinMatched) {
      const failResult = await recordFailedPinAttempt(rateBucketId);
      sendJson(res, 401, {
        success: false,
        error: 'Incorrect Z-PIN. Please try again.',
        remainingAttempts: failResult.remainingAttempts,
        locked: failResult.locked,
        retryAfterSeconds: failResult.retryAfterSeconds,
        lockedUntil: failResult.lockedUntil
      });
      return;
    }

    // Both license key AND Z-PIN verified -> create/update Supabase Auth account with the new password
    const userResult = await resolveOrCreateAuthUserWithPassword(serviceClient, email, password, preferredUserId);
    if ('error' in userResult) {
      sendJson(res, 500, { success: false, error: userResult.error });
      return;
    }

    const userId = userResult.userId;

    // Sign in with the newly set password to obtain a verified Supabase session
    const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
      email,
      password
    });

    if (signInErr || !signInData?.session || !signInData?.user || signInData.user.id !== userId) {
      sendJson(res, 401, {
        success: false,
        error: signInErr?.message || 'Account password was set, but sign-in failed. Please try logging in.'
      });
      return;
    }

    await recordSuccessfulPinVerification(rateBucketId);
    await recordSuccessfulPinVerification(userId);

    const nowIso = new Date().toISOString();
    const plan =
      normalizePlanId(lic.plan || lic.edition || 'standard') === 'professional' ? 'professional' : 'standard';
    const rawBilling = String(lic.billing_period || 'monthly').trim().toLowerCase();
    const expiresAt =
      rawBilling === 'lifetime'
        ? null
        : lic.expires_at ||
          new Date(Date.now() + (rawBilling === 'yearly' || rawBilling === 'annual' ? 365 : 30) * 24 * 60 * 60 * 1000).toISOString();

    const wasPending = String(lic.status || lic.license_status || '').toLowerCase() === 'pending_activation';

    // Activate & bind license to this account on server
    const { error: licUpdErr } = await serviceClient
      .from('licenses')
      .update({
        user_id: userId,
        owner_user_id: userId,
        owner_email: email,
        status: 'active',
        license_status: 'active',
        activated_at: lic.activated_at || nowIso,
        expires_at: expiresAt,
        updated_at: nowIso
      })
      .eq('id', lic.id);

    if (licUpdErr) {
      console.warn('[API /license/verify-zpin-login] License update note:', licUpdErr.message);
    }

    // Record license_claimed audit event
    if (wasPending) {
      try {
        await serviceClient.from('license_events').insert({
          license_id: lic.id,
          actor_user_id: userId,
          actor_email: email,
          event_type: 'license_claimed',
          event_details: {
            plan,
            billing_period: rawBilling,
            activated_via: 'license_key_password_setup'
          },
          created_at: nowIso
        });
      } catch (evErr) {
        console.warn('[API /license/verify-zpin-login] license_events insert note:', evErr);
      }
    }

    // Store SHA-256 hashed password in public.users (gracefully fallback if password_hash column isn't migrated yet)
    try {
      const { error: usersUpdErr } = await serviceClient.from('users').upsert(
        {
          id: userId,
          email,
          password_hash: passwordSha256,
          created_at: signInData.user.created_at || userResult.createdAt || nowIso
        },
        { onConflict: 'id' }
      );
      if (usersUpdErr) {
        await serviceClient.from('users').upsert(
          {
            id: userId,
            email,
            created_at: signInData.user.created_at || userResult.createdAt || nowIso
          },
          { onConflict: 'id' }
        );
      }
    } catch {}

    // Ensure profiles record stays synced with verified Z-PIN, SHA-256 password_hash & active license plan
    try {
      const encodedPinForProfile = storedProfilePinHash || (await encodePinForStorageAsync(pin));
      const profilePayloadWithHash: Record<string, any> = {
        id: userId,
        full_name: existingProfile?.full_name || email.split('@')[0],
        z_pin: encodedPinForProfile,
        password_hash: passwordSha256,
        license_type: plan === 'professional' ? 'advanced' : 'standard',
        license_status: 'active'
      };
      const { error: profErr } = await serviceClient.from('profiles').upsert(profilePayloadWithHash, { onConflict: 'id' });
      if (profErr) {
        const { password_hash: _omit, ...fallbackProfilePayload } = profilePayloadWithHash;
        await serviceClient.from('profiles').upsert(fallbackProfilePayload, { onConflict: 'id' });
      }
    } catch (profSyncErr) {
      console.warn('[API /license/verify-zpin-login] profiles sync note:', profSyncErr);
    }

    // Authorize this browser/device so the user lands directly on their workspaces
    const deviceExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
      await serviceClient.from('login_verifications').insert({
        user_id: userId,
        browser_verification_key: rawVerificationKey,
        device_name: friendlyName,
        created_at: nowIso,
        last_verified_at: nowIso,
        expires_at: deviceExpiresAt
      });
    } catch (lvErr) {
      console.warn('[API /license/verify-zpin-login] login_verifications insert note:', lvErr);
    }

    await registerDeviceForUser(userId, friendlyName, rawVerificationKey);

    // Never return license_key_hint to the frontend
    sendJson(res, 200, {
      success: true,
      session: {
        access_token: signInData.session.access_token,
        refresh_token: signInData.session.refresh_token
      },
      browser_verification_key: rawVerificationKey,
      user: {
        id: userId,
        email
      },
      license: {
        id: String(lic.id),
        plan,
        billingPeriod: rawBilling,
        status: 'active',
        expiresAt
      }
    });
  } catch (err: any) {
    console.error('[API /license/verify-zpin-login] Error:', err);
    sendJson(res, 500, { success: false, error: 'Internal server error completing license setup.' });
  }
}

/* ========================================================================== */
/* Launch Lock Countdown (Supabase timestamptz) & Owner License Info API      */
/* ========================================================================== */

const LAUNCH_UNLOCK_AT_IST = '2026-12-31T00:00:00+05:30';
const LAUNCH_UNLOCK_AT_MS = Date.parse(LAUNCH_UNLOCK_AT_IST);

async function fetchAuthoritativeSupabaseTimestamp(): Promise<{
  serverNowIso: string;
  serverNowMs: number;
  unlockAtIso: string;
  isLocked: boolean;
  remainingMs: number;
  timeSource: 'supabase_timestamptz' | 'supabase_http_date' | 'server_clock';
}> {
  const { url, anonKey } = getServerSupabaseConfig();
  const anonClient = getAnonSupabase();

  // 1. Primary: PostgreSQL `now()` timestamptz via Supabase RPC
  try {
    const { data, error } = await anonClient.rpc('get_launch_lock_status');
    if (!error && data && typeof data === 'object' && data.server_now) {
      const parsedNow = Date.parse(String(data.server_now));
      const unlockIso = typeof data.unlock_at === 'string' && data.unlock_at ? data.unlock_at : LAUNCH_UNLOCK_AT_IST;
      const parsedUnlock = Date.parse(unlockIso);
      if (!Number.isNaN(parsedNow) && !Number.isNaN(parsedUnlock)) {
        const remainingMs = Math.max(0, parsedUnlock - parsedNow);
        return {
          serverNowIso: new Date(parsedNow).toISOString(),
          serverNowMs: parsedNow,
          unlockAtIso: LAUNCH_UNLOCK_AT_IST,
          isLocked: parsedNow < parsedUnlock,
          remainingMs,
          timeSource: 'supabase_timestamptz'
        };
      }
    }
  } catch {
    // Fall through to Supabase HTTP Date header check
  }

  // 2. Fallback: Authoritative UTC timestamp directly from Supabase's HTTP Date header
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/`, {
        method: 'HEAD',
        headers: { apikey: anonKey },
        signal: controller.signal
      });
      const dateHeader = resp.headers.get('date');
      if (dateHeader) {
        const parsedDate = Date.parse(dateHeader);
        if (!Number.isNaN(parsedDate)) {
          const remainingMs = Math.max(0, LAUNCH_UNLOCK_AT_MS - parsedDate);
          return {
            serverNowIso: new Date(parsedDate).toISOString(),
            serverNowMs: parsedDate,
            unlockAtIso: LAUNCH_UNLOCK_AT_IST,
            isLocked: parsedDate < LAUNCH_UNLOCK_AT_MS,
            remainingMs,
            timeSource: 'supabase_http_date'
          };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Fall through to server clock
  }

  // 3. Last-resort fallback: Server clock
  const nowMs = Date.now();
  return {
    serverNowIso: new Date(nowMs).toISOString(),
    serverNowMs: nowMs,
    unlockAtIso: LAUNCH_UNLOCK_AT_IST,
    isLocked: nowMs < LAUNCH_UNLOCK_AT_MS,
    remainingMs: Math.max(0, LAUNCH_UNLOCK_AT_MS - nowMs),
    timeSource: 'server_clock'
  };
}

export async function handleLaunchLockStatus(req: ApiRequest, res: ApiResponse): Promise<void> {
  const method = (req.method || '').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    sendJson(
      res,
      405,
      { success: false, error: `Method ${method || 'UNKNOWN'} not allowed. Use GET or POST.` },
      { Allow: 'GET, POST' }
    );
    return;
  }

  const auth = await authenticateRequest(req, res);
  if (!auth) return;

  try {
    const [clock, accountResolution] = await Promise.all([
      fetchAuthoritativeSupabaseTimestamp(),
      (async () => {
        const userClient = getUserSupabase(auth.token);
        const serviceClient = getOptionalServiceSupabase();
        const db = serviceClient || userClient;

        let isDeveloper = isServerDeveloperAccount(auth);

        // 1. Prefer SECURITY DEFINER RPC scoped to auth.uid() (reads profiles, licenses, and users)
        try {
          const { data: rpcData, error: rpcErr } = await userClient.rpc('get_my_launch_license_info');
          if (!rpcErr && rpcData && typeof rpcData === 'object') {
            if (isDeveloperFlagEnabled(rpcData.isDeveloper)) {
              isDeveloper = true;
            }
            if (rpcData.found && rpcData.license) {
              const lic = rpcData.license;
              return {
                isDeveloper,
                license: {
                  id: lic.id ? String(lic.id) : null,
                  email: String(lic.email || rpcData.email || auth.email),
                  businessName: lic.businessName ? String(lic.businessName) : null,
                  plan: lic.plan ? String(lic.plan) : 'standard',
                  billingPeriod: lic.billingPeriod ? String(lic.billingPeriod) : 'monthly',
                  status: lic.status ? String(lic.status) : 'active',
                  activatedAt: lic.activatedAt ? String(lic.activatedAt) : null,
                  expiresAt: lic.expiresAt ? String(lic.expiresAt) : null,
                  createdAt: lic.createdAt ? String(lic.createdAt) : auth.createdAt,
                  plainLicenseKey: lic.plainLicenseKey ? String(lic.plainLicenseKey) : null
                }
              };
            }
            if (rpcData.profile) {
              const prof = rpcData.profile;
              if (String(prof.licenseType || '').trim().toLowerCase() === 'developer') {
                isDeveloper = true;
              }
              return {
                isDeveloper,
                license: {
                  id: null,
                  email: String(rpcData.email || auth.email),
                  businessName: prof.fullName ? String(prof.fullName) : null,
                  plan: prof.licenseType && prof.licenseType !== 'evaluation' ? String(prof.licenseType) : 'trial',
                  billingPeriod: prof.licenseType && prof.licenseType !== 'evaluation' ? 'monthly' : 'trial',
                  status: prof.licenseStatus ? String(prof.licenseStatus) : 'trial',
                  activatedAt: prof.trialStart ? String(prof.trialStart) : (prof.createdAt ? String(prof.createdAt) : auth.createdAt),
                  expiresAt: prof.trialEnd ? String(prof.trialEnd) : null,
                  createdAt: prof.createdAt ? String(prof.createdAt) : auth.createdAt,
                  plainLicenseKey: null
                }
              };
            }
          }
        } catch {
          // Fall through to direct owner-scoped lookup
        }

        // 2. Fallback: ALWAYS read profiles, users, and licenses scoped to the authenticated user
        const [profileRes, userRowRes] = await Promise.all([
          (async () => {
            try {
              const { data } = await db.from('profiles').select('*').eq('id', auth.userId).maybeSingle();
              if (data) return data;
            } catch {}
            try {
              const { data } = await db.from('profiles').select('*').eq('user_id', auth.userId).maybeSingle();
              if (data) return data;
            } catch {}
            return null;
          })(),
          (async () => {
            try {
              const { data } = await db.from('users').select('*').eq('id', auth.userId).maybeSingle();
              return data || null;
            } catch {
              return null;
            }
          })()
        ]);

        const collectedRows: any[] = [];
        try {
          const { data: byUserId } = await db
            .from('licenses')
            .select('*')
            .eq('user_id', auth.userId)
            .order('created_at', { ascending: false })
            .limit(10);
          if (Array.isArray(byUserId)) collectedRows.push(...byUserId);
        } catch {}

        if (collectedRows.length === 0) {
          try {
            const { data: byOwnerId } = await db
              .from('licenses')
              .select('*')
              .eq('owner_user_id', auth.userId)
              .order('created_at', { ascending: false })
              .limit(10);
            if (Array.isArray(byOwnerId)) collectedRows.push(...byOwnerId);
          } catch {}
        }

        if (collectedRows.length === 0 && auth.email) {
          try {
            const { data: byOwnerEmail } = await db
              .from('licenses')
              .select('*')
              .ilike('owner_email', auth.email)
              .order('created_at', { ascending: false })
              .limit(10);
            if (Array.isArray(byOwnerEmail)) collectedRows.push(...byOwnerEmail);
          } catch {}
        }

        const primaryLic = pickPrimaryLicenseRow(collectedRows);
        if (isServerDeveloperAccount(auth, profileRes, primaryLic, userRowRes)) {
          isDeveloper = true;
        }

        if (primaryLic) {
          const rawPlan = String(primaryLic.plan || primaryLic.edition || primaryLic.license_type || 'standard');
          const rawBilling = String(primaryLic.billing_period || primaryLic.billing_cycle || 'monthly');
          const rawStatus = String(primaryLic.status || primaryLic.license_status || 'active');
          const rawPlainKey =
            typeof primaryLic.license_key === 'string' && primaryLic.license_key.trim().length > 0
              ? primaryLic.license_key.trim().toUpperCase()
              : null;

          return {
            isDeveloper,
            license: {
              id: primaryLic.id ? String(primaryLic.id) : null,
              email: String(primaryLic.owner_email || auth.email).trim().toLowerCase(),
              businessName: primaryLic.business_name ? String(primaryLic.business_name) : null,
              plan: rawPlan,
              billingPeriod: rawBilling,
              status: rawStatus.toLowerCase(),
              activatedAt: primaryLic.activated_at || primaryLic.starts_at || primaryLic.created_at || null,
              expiresAt: rawBilling.toLowerCase() === 'lifetime' ? null : (primaryLic.expires_at || null),
              createdAt: primaryLic.created_at || auth.createdAt,
              plainLicenseKey: rawPlainKey
            }
          };
        }

        return {
          isDeveloper,
          license: {
            id: null,
            email: auth.email,
            businessName: profileRes?.full_name ? String(profileRes.full_name) : null,
            plan: profileRes?.license_type && profileRes.license_type !== 'evaluation' ? String(profileRes.license_type) : 'trial',
            billingPeriod: profileRes?.license_type && profileRes.license_type !== 'evaluation' ? 'monthly' : 'trial',
            status: profileRes?.license_status ? String(profileRes.license_status) : 'trial',
            activatedAt: profileRes?.trial_start || profileRes?.created_at || auth.createdAt,
            expiresAt: profileRes?.trial_end || null,
            createdAt: profileRes?.created_at || auth.createdAt,
            plainLicenseKey: null
          }
        };
      })()
    ]);

    const isDeveloper = Boolean(accountResolution.isDeveloper);
    const effectiveLocked = isDeveloper ? false : clock.isLocked;
    const effectiveRemainingMs = isDeveloper ? 0 : clock.remainingMs;

    sendJson(res, 200, {
      success: true,
      isDeveloper,
      timeSource: clock.timeSource,
      serverNow: clock.serverNowIso,
      unlockAt: clock.unlockAtIso,
      isLocked: effectiveLocked,
      remainingMs: effectiveRemainingMs,
      account: {
        userId: auth.userId,
        email: auth.email
      },
      license: accountResolution.license
    });
  } catch (err: any) {
    console.error('[API /launch-lock/status] Error:', err);
    const isDeveloper = isServerDeveloperAccount(auth);
    const nowMs = Date.now();
    sendJson(res, 200, {
      success: true,
      isDeveloper,
      timeSource: 'server_clock',
      serverNow: new Date(nowMs).toISOString(),
      unlockAt: LAUNCH_UNLOCK_AT_IST,
      isLocked: isDeveloper ? false : nowMs < LAUNCH_UNLOCK_AT_MS,
      remainingMs: isDeveloper ? 0 : Math.max(0, LAUNCH_UNLOCK_AT_MS - nowMs),
      account: {
        userId: auth.userId,
        email: auth.email
      },
      license: {
        id: null,
        email: auth.email,
        businessName: null,
        plan: isDeveloper ? 'professional' : 'standard',
        billingPeriod: isDeveloper ? 'lifetime' : 'monthly',
        status: 'active',
        activatedAt: auth.createdAt,
        expiresAt: null,
        createdAt: auth.createdAt,
        plainLicenseKey: null
      }
    });
  }
}

