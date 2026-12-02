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

function getConfiguredDeveloperEmails(): Set<string> {
  const raw = String(process.env.DEVELOPER_EMAILS || '').trim();
  const set = new Set<string>();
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
  licRow?: any
): boolean {
  if (isDeveloperFlagEnabled(profile?.is_developer)) return true;
  if (String(profile?.license_type || '').trim().toLowerCase() === 'developer') return true;
  if (isDeveloperFlagEnabled(licRow?.is_developer)) return true;
  if (licRow?.metadata && typeof licRow.metadata === 'object' && isDeveloperFlagEnabled(licRow.metadata.is_developer)) {
    return true;
  }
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
    licenseKeyMasked: maskLicenseKey(licRow?.license_key),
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
