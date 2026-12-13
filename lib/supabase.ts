import { createClient } from '@supabase/supabase-js';
import {
  initIndexedDB,
  idbMemoryCache,
  idbRecordEnvelopeCache,
  makeLocalKey,
  extractWorkspaceId,
  getRecordEnvelopeSync,
  getRecordsByTable,
  reconcileRemoteTableSnapshot,
  commitLocalTransactionAtomic,
  putRecordEnvelopes,
  deleteRecordEnvelopesByKeys,
  saveWorkspaceCacheEntries,
  updateSyncMetadata,
  saveAllToIDB,
  upsertToIDB,
  deleteFromIDB,
  clearAllDataStoresIDB,
  ensureIDBUserScope,
  IDBStoreName,
  StoredRecordEnvelope,
  SyncQueueEntry,
  WorkspaceCacheEntry
} from './idb';
import {
  generateUuid,
  getActiveTransaction,
  stageTransactionMutation,
  markTransactionOffline
} from './offlineTransaction';

import { resolveSupabaseClientConfig } from './supabaseConfig';

if (typeof window !== 'undefined') {
  initIndexedDB().catch((err) => console.warn('[IndexedDB] Init warning:', err));
}

const viteEnv = (import.meta as any)?.env || {};
const { url: finalUrl, anonKey: supabaseAnonKey } = resolveSupabaseClientConfig(
  viteEnv.VITE_SUPABASE_URL,
  viteEnv.VITE_SUPABASE_ANON_KEY
);

export const SUPABASE_URL = finalUrl;
export const SUPABASE_ANON_KEY = supabaseAnonKey;

// Short-lived offline circuit breaker so Windows machines where `navigator.onLine` remains `true`
// without internet do not stall every subsequent query or GoTrueClient's 30s refresh retry loop.
let networkOfflineUntil = 0;
const SUPABASE_FETCH_TIMEOUT_MS = 10000;
const networkOfflineListeners = new Set<() => void>();

export function markNetworkOffline(durationMs = 15000): void {
  const until = Date.now() + durationMs;
  if (until > networkOfflineUntil) {
    networkOfflineUntil = until;
  }
  networkOfflineListeners.forEach((fn) => {
    try { fn(); } catch {}
  });
}

export function markNetworkOnline(): void {
  networkOfflineUntil = 0;
}

export function isNetworkCircuitOffline(): boolean {
  return Date.now() < networkOfflineUntil;
}

export function isEffectivelyOffline(): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  return isNetworkCircuitOffline();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    markNetworkOnline();
  });
  window.addEventListener('offline', () => {
    markNetworkOffline(60000);
  });
}

function createOffline503Response(reason = 'Network request failed'): Response {
  return new Response(
    JSON.stringify({
      error: 'Failed to fetch',
      message: reason,
      status: 503
    }),
    {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'application/json' }
    }
  );
}

export const realSupabase = createClient(finalUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    lock: async (_name: string, _acquireTimeout: number, fn: () => Promise<any>) => {
      return await fn();
    }
  },
  global: {
    fetch: async (input, init) => {
      if ((typeof navigator !== 'undefined' && !navigator.onLine) || isNetworkCircuitOffline()) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          markNetworkOffline(15000);
        }
        return createOffline503Response('Offline: network circuit breaker active');
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), SUPABASE_FETCH_TIMEOUT_MS);

      const externalSignal = init?.signal;
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      try {
        const response = await fetch(input, {
          ...init,
          signal: controller.signal
        });
        if (response.status === 502 || response.status === 503 || response.status === 504) {
          markNetworkOffline(12000);
        } else if (response.status > 0 && response.status < 500) {
          markNetworkOnline();
        }
        return response;
      } catch (err: any) {
        console.warn('[Supabase Fetch] Intercepted network error:', err?.message || err);
        markNetworkOffline(15000);
        return createOffline503Response(
          err?.name === 'AbortError' ? 'Network request timed out' : 'Network request failed'
        );
      } finally {
        clearTimeout(timeoutId);
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    }
  }
});

export function isNetworkError(err: any, httpStatus?: number): boolean {
  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504 || httpStatus === 0) {
    return true;
  }
  if (!err) return false;
  if (isRefreshTokenError(err)) return false;

  const status = typeof err === 'object' ? (err.status ?? err.statusCode ?? httpStatus) : httpStatus;
  if (status === 400 || status === 401 || status === 403) {
    return false;
  }
  if (status === 503 || status === 502 || status === 504 || status === 0) {
    return true;
  }

  const name = typeof err === 'object' && typeof err.name === 'string' ? err.name : '';
  if (name === 'AuthRetryableFetchError' || name === 'TypeError' || name === 'AbortError') {
    return true;
  }

  const msg = typeof err === 'string' ? err : (err.message || err.details || err.description || err.error_description || '');
  const lower = String(msg).toLowerCase();
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('network request timed out') ||
    lower.includes('fetch failed') ||
    lower.includes('load failed') ||
    lower.includes('cors') ||
    lower.includes('network_error') ||
    lower.includes('offline') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('aborted')
  ) {
    return true;
  }

  if (isEffectivelyOffline() && (err.__isAuthError || lower === '{}' || lower === '' || lower === '[object object]')) {
    return true;
  }

  return false;
}

export function isRefreshTokenError(err: any): boolean {
  if (!err) return false;
  const msg = typeof err === 'string' ? err : (err.message || err.details || err.error_description || err.toString() || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('invalid refresh token') ||
    lower.includes('refresh token not found') ||
    lower.includes('refresh_token_not_found') ||
    lower.includes('invalid_grant')
  );
}

export function handleRefreshTokenError() {
  if (typeof window !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('supabase.auth.token'))) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach((k) => {
        try { localStorage.removeItem(k); } catch {}
      });
    } catch {}
    localStorage.removeItem('local_session_user');
  }
}

function getSupabaseStorageKey(): string | null {
  try {
    const host = new URL(finalUrl).hostname;
    const projectRef = host.split('.')[0];
    if (projectRef) {
      return `sb-${projectRef}-auth-token`;
    }
  } catch {}
  return null;
}

/**
 * Reads an existing Supabase auth session persisted in localStorage by GoTrueClient.
 * Never fabricates a session: requires a valid access_token, refresh_token, and user.id.
 */
export function readPersistedSupabaseSession(): any | null {
  if (typeof window === 'undefined') return null;
  try {
    const expectedKey = getSupabaseStorageKey();
    const candidateKeys: string[] = [];
    if (expectedKey) candidateKeys.push(expectedKey);

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token') && !candidateKeys.includes(key)) {
        candidateKeys.push(key);
      }
    }

    for (const key of candidateKeys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const sessionObj = parsed?.currentSession || parsed;
      if (
        sessionObj &&
        typeof sessionObj.access_token === 'string' &&
        sessionObj.access_token.length >= 20 &&
        typeof sessionObj.refresh_token === 'string' &&
        sessionObj.refresh_token.length > 0 &&
        sessionObj.user &&
        typeof sessionObj.user.id === 'string' &&
        sessionObj.user.id.length > 0
      ) {
        return sessionObj;
      }
    }
  } catch (err) {
    console.warn('[Supabase] Failed reading persisted local session:', err);
  }
  return null;
}

let inFlightReconnectRefresh: Promise<any | null> | null = null;

/**
 * Safely attempts to refresh a persisted session once internet connectivity returns.
 * Never destroys the persisted session on transient network errors.
 */
export async function refreshSessionOnReconnect(): Promise<any | null> {
  if (typeof window === 'undefined' || localStorage.getItem('use_offline_mode') === 'true') {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return readPersistedSupabaseSession();
  }
  if (inFlightReconnectRefresh) {
    return inFlightReconnectRefresh;
  }

  inFlightReconnectRefresh = (async () => {
    try {
      const persisted = readPersistedSupabaseSession();
      if (!persisted) return null;

      const { data, error } = await realSupabase.auth.refreshSession({
        refresh_token: persisted.refresh_token,
      });

      if (error) {
        if (isRefreshTokenError(error)) {
          handleRefreshTokenError();
          return null;
        }
        return persisted;
      }

      if (data?.session?.user) {
        localStorage.setItem('local_session_user', JSON.stringify(data.session.user));
        return data.session;
      }

      return persisted;
    } catch (err) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return null;
      }
      return readPersistedSupabaseSession();
    } finally {
      inFlightReconnectRefresh = null;
    }
  })();

  return inFlightReconnectRefresh;
}

function enableOfflineMode() {
  if (typeof window !== 'undefined') {
    seedLocalStorage();
  }
}

let isSyncingWorkspaces = false;
let isDeviceVerifiedSession = false;
let lastSyncedUserId: string | null = null;
let lastSyncTimestamp = 0;
const WORKSPACE_SYNC_TTL_MS = 3 * 60 * 1000;

export function setDeviceVerifiedSession(verified: boolean) {
  isDeviceVerifiedSession = verified;
  if (!verified) {
    lastSyncedUserId = null;
    lastSyncTimestamp = 0;
  }
}

export function getDeviceVerifiedSession(): boolean {
  return isDeviceVerifiedSession;
}

export async function syncUserWorkspaceDataToIndexedDB(userId: string, force = false) {
  if (
    !userId ||
    !isDeviceVerifiedSession ||
    isSyncingWorkspaces ||
    (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') ||
    isEffectivelyOffline()
  ) {
    return;
  }

  if (
    !force &&
    lastSyncedUserId === userId &&
    Date.now() - lastSyncTimestamp < WORKSPACE_SYNC_TTL_MS
  ) {
    return;
  }

  isSyncingWorkspaces = true;

  try {
    await initIndexedDB();
    await ensureIDBUserScope(userId);

    // CRITICAL: Always flush queued offline transactions BEFORE pulling remote snapshots
    // so local accounting mutations are never raced or stale-overwritten.
    try {
      const { processOfflineSyncQueue } = await import('./syncEngine');
      await processOfflineSyncQueue();
    } catch (queueErr) {
      console.warn('[IndexedDB Sync] Pre-pull queue drain warning:', queueErr);
    }

    console.log(`[IndexedDB Sync] Syncing workspace data for user: ${userId}`);

    const [compRes, profRes, licRes] = await Promise.all([
      realSupabase
        .from('companies')
        .select('*')
        .or(`created_by.eq.${userId},user_id.eq.${userId}`)
        .eq('is_deleted', false),
      realSupabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle(),
      realSupabase
        .from('licenses')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle()
    ]);

    if (profRes?.data) {
      await reconcileRemoteTableSnapshot('profiles', [profRes.data]);
    }
    if (licRes?.data) {
      await reconcileRemoteTableSnapshot('licenses', [licRes.data]);
    }

    const { data: companies, error: compErr } = compRes || {};
    if (compErr || !companies) {
      const errMsg = compErr?.message || (typeof compErr === 'string' ? compErr : '');
      if (errMsg.includes('Lock broken') || errMsg.includes('AbortError')) {
        console.log('[IndexedDB Sync] Fetch aborted or lock reset, will retry on next sync.');
      } else {
        console.warn('[IndexedDB Sync] Could not fetch companies:', compErr);
      }
      return;
    }

    await reconcileRemoteTableSnapshot('companies', companies);

    const companyIds = companies.map((c: any) => c.id).filter(Boolean);
    const nowIso = new Date().toISOString();

    if (companyIds.length === 0) {
      lastSyncedUserId = userId;
      lastSyncTimestamp = Date.now();
      return;
    }

    const workspaceTables = [
      'sales_invoices',
      'purchase_bills',
      'purchase_orders',
      'customers',
      'vendors',
      'stock_items',
      'stock_groups',
      'stock_godowns',
      'godowns',
      'cashbook',
      'cashbooks',
      'duties_taxes',
      'delivery_challans',
      'payment_vouchers'
    ] as const;

    const cachedTables: string[] = [];
    const tableTimestamps: Record<string, string> = {};

    await Promise.all(
      workspaceTables.map(async (table) => {
        try {
          const { data: rows, error: tableErr } = await realSupabase
            .from(table)
            .select('*')
            .in('company_id', companyIds);

          if (!tableErr && Array.isArray(rows)) {
            await reconcileRemoteTableSnapshot(table, rows, companyIds);
            cachedTables.push(table);
            tableTimestamps[table] = new Date().toISOString();
          }
        } catch (tableErr) {
          console.warn(`[IndexedDB Sync] Error syncing table ${table}:`, tableErr);
        }
      })
    );

    // Populate dedicated `workspace_cache` entries for instant offline workspace restoration
    const workspaceEntries: WorkspaceCacheEntry[] = companies.map((c: any) => ({
      id: String(c.id),
      userId,
      name: c.name || 'Unnamed Workspace',
      gstin: c.gstin,
      address: c.address,
      phone: c.phone,
      partner_company_id: c.partner_company_id ?? null,
      created_by: c.created_by,
      user_id: c.user_id,
      is_deleted: Boolean(c.is_deleted === true),
      raw: c,
      cachedAt: nowIso,
      lastSyncedAt: nowIso,
      tablesCached: cachedTables
    }));
    await saveWorkspaceCacheEntries(workspaceEntries);

    for (const cid of companyIds) {
      await updateSyncMetadata(`workspace:${cid}`, {
        workspaceId: String(cid),
        lastSuccessfulSyncAt: nowIso,
        tableTimestamps
      });
    }

    lastSyncedUserId = userId;
    lastSyncTimestamp = Date.now();
    console.log(`[IndexedDB Sync] Finished caching ${companyIds.length} workspace(s) for user ${userId}.`);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('workspaceSynced'));
      window.dispatchEvent(new Event('partiesUpdated'));
      window.dispatchEvent(new Event('stockUpdated'));
    }
  } catch (err) {
    console.warn('[IndexedDB Sync] Unexpected error during sync:', err);
  } finally {
    isSyncingWorkspaces = false;
  }
}

function autoCacheOnlineResult(table: string, result: any, isPartialSelect = false) {
  if (!result || result.error || !result.data) return;
  const data = result.data;
  if (Array.isArray(data)) {
    if (data.length > 0) {
      upsertToIDB(table as IDBStoreName, data, undefined, { partialSelect: isPartialSelect }).catch(() => {});
    }
  } else if (typeof data === 'object') {
    upsertToIDB(table as IDBStoreName, data, undefined, { partialSelect: isPartialSelect }).catch(() => {});
  }
}

const SOFT_DELETE_TABLES = new Set<string>([
  'companies',
  'sales_invoices',
  'purchase_bills',
  'purchase_orders',
  'customers',
  'vendors',
  'stock_items',
  'stock_groups',
  'stock_godowns',
  'godowns',
  'cashbook',
  'cashbooks',
  'duties_taxes',
  'delivery_challans',
  'payment_vouchers'
]);

function compareOrderedValues(val: any, target: any): number {
  const numVal = typeof val === 'number' ? val : (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val.trim()) ? Number(val.trim()) : NaN);
  const numTarget = typeof target === 'number' ? target : (typeof target === 'string' && /^-?\d+(\.\d+)?$/.test(target.trim()) ? Number(target.trim()) : NaN);
  if (Number.isFinite(numVal) && Number.isFinite(numTarget)) {
    return numVal - numTarget;
  }
  const sVal = String(val);
  const sTarget = String(target);
  if (sVal < sTarget) return -1;
  if (sVal > sTarget) return 1;
  return 0;
}

// --- Local Offline-First IndexedDB Query & Mutation Builder ---
class MockBuilder {
  table: string;
  filters: Array<(item: any) => boolean> = [];
  orderClauses: Array<{ column: string; ascending: boolean }> = [];
  limitNum: number | null = null;
  isHead: boolean = false;
  pendingOp: (() => Promise<any>) | null = null;

  constructor(table: string) {
    this.table = table;
  }

  getItems() {
    if (idbMemoryCache[this.table] && Array.isArray(idbMemoryCache[this.table]) && idbMemoryCache[this.table].length > 0) {
      return [...idbMemoryCache[this.table]];
    }
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      const key = `local_db_${this.table}`;
      const raw = localStorage.getItem(key);
      if (raw) {
        try {
          const items = JSON.parse(raw);
          if (Array.isArray(items) && items.length > 0) {
            idbMemoryCache[this.table] = items;
            upsertToIDB(this.table as IDBStoreName, items).catch(() => {});
            return [...items];
          }
        } catch {}
      }
    }
    return [...(idbMemoryCache[this.table] || [])];
  }

  async getItemsAsync() {
    await initIndexedDB();
    const cached = this.getItems();
    if (cached.length > 0) return cached;
    // Double-check IndexedDB directly in case memory cache was not yet populated for this table
    try {
      const envelopes = await getRecordsByTable(this.table);
      const rows = envelopes.filter((e) => e.syncState !== 'pending_delete').map((e) => e.data);
      if (rows.length > 0) {
        idbMemoryCache[this.table] = rows;
        return [...rows];
      }
    } catch {}
    return [];
  }

  private async commitStandaloneMutation(params: {
    envelopesToPut: StoredRecordEnvelope[];
    keysToDelete?: string[];
    queueOps: Array<{
      op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
      recordId: string;
      payload?: Record<string, any>;
      previousData?: Record<string, any> | null;
      baseRemoteSyncedAt?: string | null;
      workspaceId?: string;
    }>;
  }) {
    const isDemoOffline =
      typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true';

    if (isDemoOffline) {
      if (params.keysToDelete && params.keysToDelete.length > 0) {
        await deleteRecordEnvelopesByKeys(params.keysToDelete, { throwOnError: true });
      }
      if (params.envelopesToPut.length > 0) {
        await putRecordEnvelopes(params.envelopesToPut, { throwOnError: true });
      }
      try {
        localStorage.setItem(`local_db_${this.table}`, JSON.stringify(idbMemoryCache[this.table] || []));
      } catch {}
      return;
    }

    if (params.queueOps.length === 0) {
      if (params.keysToDelete && params.keysToDelete.length > 0) {
        await deleteRecordEnvelopesByKeys(params.keysToDelete, { throwOnError: true });
      }
      if (params.envelopesToPut.length > 0) {
        await putRecordEnvelopes(params.envelopesToPut, { throwOnError: true });
      }
      return;
    }

    const txId = generateUuid();
    const now = Date.now();
    const workspaceId =
      params.queueOps[0]?.workspaceId ||
      (typeof window !== 'undefined' ? localStorage.getItem('activeCompanyId') || '__global__' : '__global__');
    const userId =
      (typeof window !== 'undefined' ? localStorage.getItem('active_idb_user_id') || undefined : undefined);

    const singleOp = params.queueOps.length === 1 ? params.queueOps[0] : null;
    const queueEntry: SyncQueueEntry = {
      id: txId,
      txId,
      idempotencyKey: `tx_${txId}`,
      workspaceId,
      userId,
      operationType: `${this.table}_${(singleOp?.op || 'batch').toLowerCase()}`,
      operations: params.queueOps.map((q) => ({
        table: this.table,
        op: q.op,
        recordId: q.recordId,
        payload: q.payload,
        previousData: q.previousData ?? null,
        baseRemoteSyncedAt: q.baseRemoteSyncedAt ?? null,
        workspaceId: q.workspaceId || workspaceId
      })),
      table: singleOp ? this.table : undefined,
      op: singleOp?.op,
      recordId: singleOp?.recordId,
      payload: singleOp?.payload,
      company_id: workspaceId !== '__global__' ? workspaceId : undefined,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      retryCount: 0,
      status: 'PENDING',
      lastAttemptAt: null,
      nextRetryAt: null,
      lastError: null,
      conflictDetails: null
    };

    await commitLocalTransactionAtomic({
      envelopesToPut: params.envelopesToPut,
      keysToDelete: params.keysToDelete || [],
      queueEntry,
      workspaceId
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('offlineSyncUpdated', {
          detail: { type: 'queued', txId, table: this.table, workspaceId }
        })
      );
    }
  }

  select(columns?: string, options?: { count?: string; head?: boolean }) {
    if (options?.head) {
      this.isHead = true;
    }
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push((item: any) => {
      if (value === null || value === undefined) {
        return item[column] === null || item[column] === undefined;
      }
      // Match PostgreSQL `is_deleted boolean DEFAULT false` semantics: missing/null is_deleted is treated as false
      if (column === 'is_deleted' && (value === false || value === 'false')) {
        return item[column] !== true && item[column] !== 'true';
      }
      if (column === 'is_deleted' && (value === true || value === 'true')) {
        return item[column] === true || item[column] === 'true';
      }
      return String(item[column]) === String(value);
    });
    return this;
  }

  neq(column: string, value: any) {
    this.filters.push((item: any) => String(item[column]) !== String(value));
    return this;
  }

  not(column: string, operator: string, value: any) {
    const op = String(operator || '').toLowerCase();
    if (op === 'eq') {
      this.filters.push((item: any) => String(item[column]) !== String(value));
    } else if (op === 'neq') {
      this.filters.push((item: any) => String(item[column]) === String(value));
    } else if (op === 'is') {
      this.filters.push((item: any) => {
        const val = item?.[column];
        if (value === null || value === 'null') {
          return val !== null && val !== undefined;
        }
        if (value === true || value === 'true') {
          return val !== true;
        }
        if (value === false || value === 'false') {
          return val !== false;
        }
        return val !== value;
      });
    } else if (op === 'in') {
      const vals = Array.isArray(value)
        ? value.map((v) => String(v))
        : String(value || '')
            .replace(/^\(/, '')
            .replace(/\)$/, '')
            .split(',')
            .map((v) => v.trim().replace(/^"|"$/g, ''));
      const set = new Set(vals);
      this.filters.push((item: any) => !set.has(String(item?.[column])));
    } else if (op === 'ilike') {
      const clean = String(value || '').replace(/%/g, '').toLowerCase();
      this.filters.push((item: any) => {
        const val = item?.[column];
        if (val === null || val === undefined) return true;
        const s = String(val).toLowerCase();
        return String(value || '').includes('%') ? !s.includes(clean) : s !== clean;
      });
    } else if (op === 'like') {
      const clean = String(value || '').replace(/%/g, '');
      this.filters.push((item: any) => {
        const val = item?.[column];
        if (val === null || val === undefined) return true;
        const s = String(val);
        return String(value || '').includes('%') ? !s.includes(clean) : s !== clean;
      });
    }
    return this;
  }

  gte(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return compareOrderedValues(val, value) >= 0;
    });
    return this;
  }

  lte(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return compareOrderedValues(val, value) <= 0;
    });
    return this;
  }

  gt(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return compareOrderedValues(val, value) > 0;
    });
    return this;
  }

  lt(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return compareOrderedValues(val, value) < 0;
    });
    return this;
  }

  ilike(column: string, pattern: string) {
    const cleanPattern = pattern ? String(pattern).replace(/%/g, '').toLowerCase() : '';
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      const strVal = String(val).toLowerCase();
      return pattern && pattern.includes('%') ? strVal.includes(cleanPattern) : strVal === cleanPattern;
    });
    return this;
  }

  like(column: string, pattern: string) {
    const cleanPattern = pattern ? String(pattern).replace(/%/g, '') : '';
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      const strVal = String(val);
      return pattern && pattern.includes('%') ? strVal.includes(cleanPattern) : strVal === cleanPattern;
    });
    return this;
  }

  in(column: string, values: any[]) {
    const set = new Set((values || []).map((v) => String(v)));
    this.filters.push((item: any) => set.has(String(item[column])));
    return this;
  }

  is(column: string, value: any) {
    this.filters.push((item: any) => item[column] === value);
    return this;
  }

  or(filters: string) {
    if (!filters || typeof filters !== 'string') return this;
    // Split top-level comma-separated PostgREST OR clauses (ignoring commas inside parentheses)
    const clauses: string[] = [];
    let current = '';
    let depth = 0;
    for (let i = 0; i < filters.length; i++) {
      const ch = filters[i];
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      if (ch === ',' && depth === 0) {
        if (current.trim()) clauses.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) clauses.push(current.trim());

    const evaluators = clauses
      .map((clause) => {
        const firstDot = clause.indexOf('.');
        if (firstDot === -1) return null;
        const col = clause.slice(0, firstDot).trim();
        const rest = clause.slice(firstDot + 1);
        const secondDot = rest.indexOf('.');
        if (secondDot === -1) return null;
        const op = rest.slice(0, secondDot).trim().toLowerCase();
        const rawVal = rest.slice(secondDot + 1).trim();

        return (item: any): boolean => {
          const itemVal = item?.[col];
          if (op === 'eq') {
            return String(itemVal) === rawVal;
          }
          if (op === 'neq') {
            return String(itemVal) !== rawVal;
          }
          if (op === 'is') {
            if (rawVal === 'null') return itemVal === null || itemVal === undefined;
            if (rawVal === 'true') return itemVal === true;
            if (rawVal === 'false') return itemVal === false;
            return itemVal === rawVal;
          }
          if (op === 'ilike') {
            if (itemVal === null || itemVal === undefined) return false;
            const clean = rawVal.replace(/%/g, '').toLowerCase();
            const s = String(itemVal).toLowerCase();
            return rawVal.includes('%') ? s.includes(clean) : s === clean;
          }
          if (op === 'like') {
            if (itemVal === null || itemVal === undefined) return false;
            const clean = rawVal.replace(/%/g, '');
            const s = String(itemVal);
            return rawVal.includes('%') ? s.includes(clean) : s === clean;
          }
          if (op === 'in') {
            const inner = rawVal.replace(/^\(/, '').replace(/\)$/, '');
            const vals = inner.split(',').map((v) => v.trim().replace(/^"|"$/g, ''));
            return vals.includes(String(itemVal));
          }
          return false;
        };
      })
      .filter((fn): fn is (item: any) => boolean => Boolean(fn));

    if (evaluators.length > 0) {
      this.filters.push((item: any) => evaluators.some((fn) => fn(item)));
    }
    return this;
  }

  match(query: Record<string, any>) {
    this.filters.push((item: any) => {
      for (const key of Object.keys(query)) {
        if (item[key] !== query[key]) return false;
      }
      return true;
    });
    return this;
  }

  filter(column: string, operator: string, value: any) {
    if (operator === 'eq') return this.eq(column, value);
    if (operator === 'neq') return this.neq(column, value);
    if (operator === 'gt') return this.gt(column, value);
    if (operator === 'gte') return this.gte(column, value);
    if (operator === 'lt') return this.lt(column, value);
    if (operator === 'lte') return this.lte(column, value);
    if (operator === 'ilike') return this.ilike(column, value);
    if (operator === 'like') return this.like(column, value);
    if (operator === 'in') return this.in(column, value);
    if (operator === 'is') return this.is(column, value);
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderClauses.push({
      column,
      ascending: options?.ascending !== false
    });
    return this;
  }

  limit(num: number) {
    this.limitNum = num;
    return this;
  }

  insert(rows: any | any[]) {
    this.pendingOp = async () => {
      await initIndexedDB();
      const newRows = Array.isArray(rows) ? rows : [rows];
      const inserted: any[] = [];
      const activeTx = getActiveTransaction();
      const nowIso = new Date().toISOString();
      const envelopesToPut: StoredRecordEnvelope[] = [];
      const queueOps: Array<{
        op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
        recordId: string;
        payload?: Record<string, any>;
        previousData?: Record<string, any> | null;
        baseRemoteSyncedAt?: string | null;
        workspaceId?: string;
      }> = [];

      const supportsSoftDelete = SOFT_DELETE_TABLES.has(this.table);

      for (const row of newRows) {
        const recordId = row?.id ? String(row.id) : generateUuid();
        const newRow = {
          created_at: nowIso,
          ...(supportsSoftDelete ? { is_deleted: false } : {}),
          ...row,
          id: recordId
        };
        if (supportsSoftDelete && (newRow.is_deleted === undefined || newRow.is_deleted === null)) {
          newRow.is_deleted = false;
        }
        inserted.push(newRow);
        const wsId = extractWorkspaceId(this.table, newRow);

        if (activeTx) {
          stageTransactionMutation({
            table: this.table,
            op: 'INSERT',
            recordId,
            payload: newRow,
            isOffline: true,
            workspaceId: wsId
          });
        } else {
          const env: StoredRecordEnvelope = {
            localKey: makeLocalKey(this.table, recordId),
            localId: recordId,
            remoteId: recordId,
            table: this.table,
            workspaceId: wsId,
            data: newRow,
            localModifiedAt: nowIso,
            remoteSyncedAt: null,
            remoteUpdatedAt: null,
            syncState: 'pending_insert',
            isDeleted: Boolean(newRow.is_deleted === true),
            localTxId: null
          };
          envelopesToPut.push(env);
          queueOps.push({
            op: 'INSERT',
            recordId,
            payload: newRow,
            previousData: null,
            baseRemoteSyncedAt: null,
            workspaceId: wsId
          });
        }
      }

      if (!activeTx) {
        try {
          await this.commitStandaloneMutation({ envelopesToPut, queueOps });
        } catch (err: any) {
          return {
            data: null,
            error: {
              message: err?.message || `Failed to save record in local IndexedDB (${this.table})`,
              code: 'IDB_WRITE_ERROR'
            },
            _fromOfflineCache: true
          };
        }
      }

      return { data: inserted, error: null, _fromOfflineCache: true };
    };
    return this;
  }

  update(payload: any) {
    this.pendingOp = async () => {
      const items = await this.getItemsAsync();
      const activeTx = getActiveTransaction();
      const nowIso = new Date().toISOString();
      let updatedCount = 0;
      const updatedItems: any[] = [];
      const envelopesToPut: StoredRecordEnvelope[] = [];
      const queueOps: Array<{
        op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
        recordId: string;
        payload?: Record<string, any>;
        previousData?: Record<string, any> | null;
        baseRemoteSyncedAt?: string | null;
        workspaceId?: string;
      }> = [];

      for (const item of items) {
        let match = true;
        for (const filter of this.filters) {
          if (!filter(item)) {
            match = false;
            break;
          }
        }
        if (!match) continue;

        updatedCount++;
        const recordId = String(item.id);
        const existingEnv = getRecordEnvelopeSync(this.table, recordId);
        const updated = { ...item, ...payload, id: recordId };
        updatedItems.push(updated);
        const wsId = extractWorkspaceId(this.table, updated);

        if (activeTx) {
          stageTransactionMutation({
            table: this.table,
            op: 'UPDATE',
            recordId,
            payload: updated,
            isOffline: true,
            workspaceId: wsId
          });
        } else {
          const nextSyncState =
            existingEnv?.syncState === 'pending_insert' ? 'pending_insert' : 'pending_update';
          const env: StoredRecordEnvelope = {
            localKey: makeLocalKey(this.table, recordId),
            localId: recordId,
            remoteId: existingEnv?.remoteId ?? recordId,
            table: this.table,
            workspaceId: wsId,
            data: updated,
            localModifiedAt: nowIso,
            remoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
            remoteUpdatedAt: existingEnv?.remoteUpdatedAt ?? null,
            syncState: nextSyncState,
            isDeleted: Boolean(updated.is_deleted === true),
            localTxId: null
          };
          envelopesToPut.push(env);
          queueOps.push({
            op: nextSyncState === 'pending_insert' ? 'INSERT' : 'UPDATE',
            recordId,
            payload: updated,
            previousData: existingEnv?.data ? { ...existingEnv.data } : { ...item },
            baseRemoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
            workspaceId: wsId
          });
        }
      }

      if (!activeTx) {
        try {
          await this.commitStandaloneMutation({ envelopesToPut, queueOps });
        } catch (err: any) {
          return {
            data: null,
            error: {
              message: err?.message || `Failed to update record in local IndexedDB (${this.table})`,
              code: 'IDB_WRITE_ERROR'
            },
            _fromOfflineCache: true
          };
        }
      }

      return { data: updatedItems, error: null, count: updatedCount, _fromOfflineCache: true };
    };
    return this;
  }

  upsert(payload: any) {
    this.pendingOp = async () => {
      await initIndexedDB();
      const payloads = Array.isArray(payload) ? payload : [payload];
      const upserted: any[] = [];
      const activeTx = getActiveTransaction();
      const nowIso = new Date().toISOString();
      const envelopesToPut: StoredRecordEnvelope[] = [];
      const queueOps: Array<{
        op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
        recordId: string;
        payload?: Record<string, any>;
        previousData?: Record<string, any> | null;
        baseRemoteSyncedAt?: string | null;
        workspaceId?: string;
      }> = [];

      const supportsSoftDelete = SOFT_DELETE_TABLES.has(this.table);

      for (const p of payloads) {
        const recordId = p?.id ? String(p.id) : generateUuid();
        const existingEnv = getRecordEnvelopeSync(this.table, recordId);
        const itemToSave = existingEnv
          ? { ...existingEnv.data, ...p, id: recordId }
          : { created_at: nowIso, ...(supportsSoftDelete ? { is_deleted: false } : {}), ...p, id: recordId };
        if (supportsSoftDelete && (itemToSave.is_deleted === undefined || itemToSave.is_deleted === null)) {
          itemToSave.is_deleted = false;
        }
        upserted.push(itemToSave);
        const wsId = extractWorkspaceId(this.table, itemToSave);

        if (activeTx) {
          stageTransactionMutation({
            table: this.table,
            op: existingEnv ? 'UPSERT' : 'INSERT',
            recordId,
            payload: itemToSave,
            isOffline: true,
            workspaceId: wsId
          });
        } else {
          const nextSyncState =
            !existingEnv || existingEnv.syncState === 'pending_insert'
              ? 'pending_insert'
              : 'pending_update';
          envelopesToPut.push({
            localKey: makeLocalKey(this.table, recordId),
            localId: recordId,
            remoteId: existingEnv?.remoteId ?? recordId,
            table: this.table,
            workspaceId: wsId,
            data: itemToSave,
            localModifiedAt: nowIso,
            remoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
            remoteUpdatedAt: existingEnv?.remoteUpdatedAt ?? null,
            syncState: nextSyncState,
            isDeleted: Boolean(itemToSave.is_deleted === true),
            localTxId: null
          });
          queueOps.push({
            op: existingEnv ? 'UPSERT' : 'INSERT',
            recordId,
            payload: itemToSave,
            previousData: existingEnv?.data ? { ...existingEnv.data } : null,
            baseRemoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
            workspaceId: wsId
          });
        }
      }

      if (!activeTx) {
        try {
          await this.commitStandaloneMutation({ envelopesToPut, queueOps });
        } catch (err: any) {
          return {
            data: null,
            error: {
              message: err?.message || `Failed to save record in local IndexedDB (${this.table})`,
              code: 'IDB_WRITE_ERROR'
            },
            _fromOfflineCache: true
          };
        }
      }

      return { data: upserted, error: null, _fromOfflineCache: true };
    };
    return this;
  }

  delete() {
    this.pendingOp = async () => {
      const items = await this.getItemsAsync();
      const activeTx = getActiveTransaction();
      const nowIso = new Date().toISOString();
      const envelopesToPut: StoredRecordEnvelope[] = [];
      const keysToDelete: string[] = [];
      const queueOps: Array<{
        op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
        recordId: string;
        payload?: Record<string, any>;
        previousData?: Record<string, any> | null;
        baseRemoteSyncedAt?: string | null;
        workspaceId?: string;
      }> = [];

      for (const item of items) {
        let match = true;
        for (const filter of this.filters) {
          if (!filter(item)) {
            match = false;
            break;
          }
        }
        if (!match) continue;

        const recordId = String(item.id);
        const localKey = makeLocalKey(this.table, recordId);
        const existingEnv = getRecordEnvelopeSync(this.table, recordId);
        const wsId = extractWorkspaceId(this.table, item);

        if (activeTx) {
          stageTransactionMutation({
            table: this.table,
            op: 'DELETE',
            recordId,
            isOffline: true,
            workspaceId: wsId
          });
        } else {
          if (existingEnv?.syncState === 'pending_insert') {
            keysToDelete.push(localKey);
          } else {
            envelopesToPut.push({
              localKey,
              localId: recordId,
              remoteId: existingEnv?.remoteId ?? recordId,
              table: this.table,
              workspaceId: wsId,
              data: { ...item, is_deleted: true },
              localModifiedAt: nowIso,
              remoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
              remoteUpdatedAt: existingEnv?.remoteUpdatedAt ?? null,
              syncState: 'pending_delete',
              isDeleted: true,
              localTxId: null
            });
            queueOps.push({
              op: 'DELETE',
              recordId,
              previousData: existingEnv?.data ? { ...existingEnv.data } : { ...item },
              baseRemoteSyncedAt: existingEnv?.remoteSyncedAt ?? null,
              workspaceId: wsId
            });
          }
        }
      }

      if (!activeTx) {
        try {
          await this.commitStandaloneMutation({ envelopesToPut, keysToDelete, queueOps });
        } catch (err: any) {
          return {
            data: null,
            error: {
              message: err?.message || `Failed to delete record in local IndexedDB (${this.table})`,
              code: 'IDB_WRITE_ERROR'
            },
            _fromOfflineCache: true
          };
        }
      }

      return { data: null, error: null, _fromOfflineCache: true };
    };
    return this;
  }

  async execute() {
    if (this.pendingOp) {
      const fn = this.pendingOp;
      this.pendingOp = null;
      return await fn();
    }

    let items = await this.getItemsAsync();
    for (const filter of this.filters) {
      items = items.filter(filter);
    }
    if (this.orderClauses.length > 0) {
      const clauses = [...this.orderClauses];
      items.sort((a: any, b: any) => {
        for (const { column: col, ascending: asc } of clauses) {
          const valA = a?.[col];
          const valB = b?.[col];
          if (valA === valB) continue;
          if (valA === null || valA === undefined) return 1;
          if (valB === null || valB === undefined) return -1;
          if (typeof valA === 'number' && typeof valB === 'number') {
            const diff = asc ? valA - valB : valB - valA;
            if (diff !== 0) return diff;
            continue;
          }
          const cmp = asc
            ? String(valA).localeCompare(String(valB))
            : String(valB).localeCompare(String(valA));
          if (cmp !== 0) return cmp;
        }
        return 0;
      });
    }
    const count = items.length;
    if (this.isHead) {
      items = [];
    } else if (this.limitNum !== null) {
      items = items.slice(0, this.limitNum);
    }
    return { data: items, error: null, count, _fromOfflineCache: true };
  }

  async then(resolve?: any, reject?: any) {
    try {
      const result = await this.execute();
      return typeof resolve === 'function' ? resolve(result) : result;
    } catch (err) {
      if (typeof reject === 'function') return reject(err);
      throw err;
    }
  }

  catch(reject?: any) {
    return this.then(undefined, reject);
  }

  async maybeSingle() {
    const res = await this.execute();
    if (res?.error) return { data: null, error: res.error, _fromOfflineCache: true };
    const data = res?.data;
    const arr = Array.isArray(data) ? data : (data ? [data] : []);
    return { data: arr[0] || null, error: null, _fromOfflineCache: true };
  }

  async single() {
    const res = await this.execute();
    if (res?.error) return { data: null, error: res.error, _fromOfflineCache: true };
    const data = res?.data;
    const arr = Array.isArray(data) ? data : (data ? [data] : []);
    if (arr.length === 0) {
      return { data: null, error: { message: 'Row not found', code: 'PGRST116' }, _fromOfflineCache: true };
    }
    return { data: arr[0], error: null, _fromOfflineCache: true };
  }
}

function seedLocalStorage() {
  if (typeof window === 'undefined') return;
  if (localStorage.getItem('use_offline_mode') !== 'true') return;

  if (!localStorage.getItem('local_db_users')) {
    localStorage.setItem('local_db_users', JSON.stringify([
      { id: 'local-user-1', email: 'offline@zenterprime.com', created_at: new Date().toISOString() }
    ]));
  }
  if (!localStorage.getItem('local_session_user')) {
    localStorage.setItem('local_session_user', JSON.stringify({
      id: 'local-user-1',
      email: 'offline@zenterprime.com',
      created_at: new Date().toISOString()
    }));
  }
  if (!localStorage.getItem('local_db_companies')) {
    localStorage.setItem('local_db_companies', JSON.stringify([
      {
        id: 'local-company-1',
        name: 'Local Demo Company',
        gstin: '22AAAAA0000A1Z1',
        address: '123 Main Street',
        is_deleted: false,
        created_at: new Date().toISOString(),
        created_by: 'local-user-1'
      }
    ]));
  }
  if (!localStorage.getItem('activeCompanyId') && localStorage.getItem('use_offline_mode') === 'true') {
    localStorage.setItem('activeCompanyId', 'local-company-1');
    localStorage.setItem('activeCompanyName', 'Local Demo Company');
  }
  if (!localStorage.getItem('local_db_profiles')) {
    localStorage.setItem('local_db_profiles', JSON.stringify([
      { id: 'local-user-1', active_company_id: 'local-company-1', full_name: 'Local User', created_at: new Date().toISOString() }
    ]));
  }
  if (!localStorage.getItem('local_db_sales_invoices')) {
    localStorage.setItem('local_db_sales_invoices', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_purchase_bills')) {
    localStorage.setItem('local_db_purchase_bills', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_customers')) {
    localStorage.setItem('local_db_customers', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_vendors')) {
    localStorage.setItem('local_db_vendors', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_stock_items')) {
    localStorage.setItem('local_db_stock_items', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_cashbook')) {
    localStorage.setItem('local_db_cashbook', JSON.stringify([]));
  }
  if (!localStorage.getItem('local_db_duties_taxes')) {
    localStorage.setItem('local_db_duties_taxes', JSON.stringify([]));
  }
}

const authListeners = new Set<(event: string, session: any) => void>();

function notifyAuthListeners(event: string, session: any) {
  authListeners.forEach((cb) => {
    try { cb(event, session); } catch (e) { console.error("Auth listener error:", e); }
  });
}

const mockAuth = {
  async getSession() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      seedLocalStorage();
    }
    const userJson = typeof window !== 'undefined' ? localStorage.getItem('local_session_user') : null;
    if (!userJson) {
      return { data: { session: null }, error: null };
    }
    const user = JSON.parse(userJson);
    const session = {
      user,
      access_token: 'local-token',
      refresh_token: 'local-refresh-token'
    };
    return { data: { session }, error: null };
  },
  async getUser() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      seedLocalStorage();
    }
    const userJson = typeof window !== 'undefined' ? localStorage.getItem('local_session_user') : null;
    if (!userJson) {
      return { data: { user: null }, error: null };
    }
    return { data: { user: JSON.parse(userJson) }, error: null };
  },
  async signInWithPassword({ email }: any) {
    seedLocalStorage();
    const user = { id: 'local-user-1', email: email || 'offline@zenterprime.com', created_at: new Date().toISOString() };
    const session = { user, access_token: 'local-token', refresh_token: 'local-refresh-token' };
    localStorage.setItem('local_session_user', JSON.stringify(user));
    localStorage.setItem('activeCompanyId', 'local-company-1');
    localStorage.setItem('activeCompanyName', 'Local Demo Company');
    notifyAuthListeners('SIGNED_IN', session);
    return { data: { user, session }, error: null };
  },
  async signUp({ email }: any) {
    seedLocalStorage();
    const user = { id: 'local-user-1', email: email || 'offline@zenterprime.com', created_at: new Date().toISOString() };
    const session = { user, access_token: 'local-token', refresh_token: 'local-refresh-token' };
    localStorage.setItem('local_session_user', JSON.stringify(user));
    localStorage.setItem('activeCompanyId', 'local-company-1');
    localStorage.setItem('activeCompanyName', 'Local Demo Company');
    notifyAuthListeners('SIGNED_IN', session);
    return { data: { user, session }, error: null };
  },
  async signOut() {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('local_session_user');
      localStorage.removeItem('use_offline_mode');
      localStorage.removeItem('activeCompanyId');
      localStorage.removeItem('activeCompanyName');
    }
    notifyAuthListeners('SIGNED_OUT', null);
    return { error: null };
  },
  onAuthStateChange(callback: any) {
    const isOffline = typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true';
    if (isOffline) {
      seedLocalStorage();
    }
    authListeners.add(callback);

    if (isOffline) {
      const userJson = localStorage.getItem('local_session_user');
      const user = userJson ? JSON.parse(userJson) : null;
      const session = user ? { user, access_token: 'local-token', refresh_token: 'local-refresh-token' } : null;
      setTimeout(() => {
        callback(user ? 'SIGNED_IN' : 'SIGNED_OUT', session);
      }, 0);
    }

    return {
      data: {
        subscription: {
          unsubscribe() {
            authListeners.delete(callback);
          }
        }
      }
    };
  }
};

const mockSupabase = {
  auth: mockAuth,
  from(table: string) {
    return new MockBuilder(table);
  }
};

const OFFLINE_CACHEABLE_TABLES = new Set([
  'users',
  'profiles',
  'companies',
  'licenses',
  'sales_invoices',
  'purchase_bills',
  'purchase_orders',
  'customers',
  'vendors',
  'stock_items',
  'stock_groups',
  'stock_godowns',
  'godowns',
  'cashbook',
  'cashbooks',
  'duties_taxes',
  'delivery_challans',
  'payment_vouchers',
]);

function canFallbackToLocalCache(table: string): boolean {
  return isDeviceVerifiedSession && OFFLINE_CACHEABLE_TABLES.has(table);
}

class ResilientQueryBuilder {
  realQb: any;
  mockQb: MockBuilder;
  table: string;
  mutationType: 'SELECT' | 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE' = 'SELECT';
  mutationPayload: any = null;
  selectColumns: string | undefined = undefined;
  isHeadQuery: boolean = false;

  constructor(table: string) {
    this.table = table;
    this.realQb = realSupabase.from(table);
    this.mockQb = new MockBuilder(table);
  }

  select(...args: any[]) {
    if (typeof args[0] === 'string') {
      this.selectColumns = args[0];
    }
    if (args[1]?.head) {
      this.isHeadQuery = true;
    }
    if (this.realQb?.select) this.realQb = this.realQb.select(...args);
    this.mockQb.select(...args);
    return this;
  }

  private isPartialSelect(): boolean {
    if (!this.selectColumns) return false;
    const trimmed = this.selectColumns.trim();
    if (trimmed === '*' || trimmed.includes('*')) return false;
    return true;
  }

  eq(...args: any[]) {
    if (this.realQb?.eq) this.realQb = (this.realQb.eq as any)(...args);
    (this.mockQb.eq as any)(...args);
    return this;
  }

  neq(...args: any[]) {
    if (this.realQb?.neq) this.realQb = (this.realQb.neq as any)(...args);
    (this.mockQb.neq as any)(...args);
    return this;
  }

  not(...args: any[]) {
    if (this.realQb?.not) this.realQb = (this.realQb.not as any)(...args);
    (this.mockQb.not as any)(...args);
    return this;
  }

  gte(...args: any[]) {
    if (this.realQb?.gte) this.realQb = (this.realQb.gte as any)(...args);
    (this.mockQb.gte as any)(...args);
    return this;
  }

  lte(...args: any[]) {
    if (this.realQb?.lte) this.realQb = (this.realQb.lte as any)(...args);
    (this.mockQb.lte as any)(...args);
    return this;
  }

  gt(...args: any[]) {
    if (this.realQb?.gt) this.realQb = (this.realQb.gt as any)(...args);
    (this.mockQb.gt as any)(...args);
    return this;
  }

  lt(...args: any[]) {
    if (this.realQb?.lt) this.realQb = (this.realQb.lt as any)(...args);
    (this.mockQb.lt as any)(...args);
    return this;
  }

  ilike(...args: any[]) {
    if (this.realQb?.ilike) this.realQb = (this.realQb.ilike as any)(...args);
    (this.mockQb.ilike as any)(...args);
    return this;
  }

  like(...args: any[]) {
    if (this.realQb?.like) this.realQb = (this.realQb.like as any)(...args);
    (this.mockQb.like as any)(...args);
    return this;
  }

  in(...args: any[]) {
    if (this.realQb?.in) this.realQb = (this.realQb.in as any)(...args);
    (this.mockQb.in as any)(...args);
    return this;
  }

  is(...args: any[]) {
    if (this.realQb?.is) this.realQb = (this.realQb.is as any)(...args);
    (this.mockQb.is as any)(...args);
    return this;
  }

  or(...args: any[]) {
    if (this.realQb?.or) this.realQb = (this.realQb.or as any)(...args);
    (this.mockQb.or as any)(...args);
    return this;
  }

  match(...args: any[]) {
    if (this.realQb?.match) this.realQb = (this.realQb.match as any)(...args);
    (this.mockQb.match as any)(...args);
    return this;
  }

  filter(...args: any[]) {
    if (this.realQb?.filter) this.realQb = (this.realQb.filter as any)(...args);
    (this.mockQb.filter as any)(...args);
    return this;
  }

  order(...args: any[]) {
    if (this.realQb?.order) this.realQb = (this.realQb.order as any)(...args);
    (this.mockQb.order as any)(...args);
    return this;
  }

  limit(...args: any[]) {
    if (this.realQb?.limit) this.realQb = (this.realQb.limit as any)(...args);
    (this.mockQb.limit as any)(...args);
    return this;
  }

  insert(...args: any[]) {
    this.mutationType = 'INSERT';
    this.mutationPayload = args[0];
    if (this.realQb?.insert) this.realQb = (this.realQb.insert as any)(...args);
    (this.mockQb.insert as any)(...args);
    return this;
  }

  update(...args: any[]) {
    this.mutationType = 'UPDATE';
    this.mutationPayload = args[0];
    if (this.realQb?.update) this.realQb = (this.realQb.update as any)(...args);
    (this.mockQb.update as any)(...args);
    return this;
  }

  upsert(...args: any[]) {
    this.mutationType = 'UPSERT';
    this.mutationPayload = args[0];
    if (this.realQb?.upsert) this.realQb = (this.realQb.upsert as any)(...args);
    (this.mockQb.upsert as any)(...args);
    return this;
  }

  delete(...args: any[]) {
    this.mutationType = 'DELETE';
    this.mutationPayload = null;
    if (this.realQb?.delete) this.realQb = (this.realQb.delete as any)(...args);
    (this.mockQb.delete as any)(...args);
    return this;
  }

  private isOfflineFastPath(): boolean {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      return true;
    }
    if (isEffectivelyOffline() && canFallbackToLocalCache(this.table)) {
      return true;
    }
    return false;
  }

  private async mirrorOnlineSuccessToIDB(res: any): Promise<void> {
    if (!OFFLINE_CACHEABLE_TABLES.has(this.table)) return;
    const activeTx = getActiveTransaction();

    if (this.mutationType === 'SELECT') {
      if (!this.isHeadQuery) {
        autoCacheOnlineResult(this.table, res, this.isPartialSelect());
      }
      return;
    }

    if (this.mutationType === 'DELETE') {
      const items = this.mockQb.getItems();
      const keysToDelete: string[] = [];
      for (const item of items) {
        let match = true;
        for (const f of this.mockQb.filters) {
          if (!f(item)) {
            match = false;
            break;
          }
        }
        if (match && item?.id) {
          if (activeTx) {
            stageTransactionMutation({
              table: this.table,
              op: 'DELETE',
              recordId: String(item.id),
              isOffline: false,
              workspaceId: extractWorkspaceId(this.table, item)
            });
          } else {
            keysToDelete.push(makeLocalKey(this.table, String(item.id)));
          }
        }
      }
      if (!activeTx && keysToDelete.length > 0) {
        await deleteRecordEnvelopesByKeys(keysToDelete);
      }
      return;
    }

    const returnedRows = Array.isArray(res?.data)
      ? res.data
      : res?.data && typeof res.data === 'object'
      ? [res.data]
      : [];

    if (returnedRows.length > 0) {
      if (activeTx) {
        for (const row of returnedRows) {
          if (row?.id) {
            stageTransactionMutation({
              table: this.table,
              op: this.mutationType === 'INSERT' ? 'INSERT' : this.mutationType === 'UPDATE' ? 'UPDATE' : 'UPSERT',
              recordId: String(row.id),
              payload: row,
              isOffline: false,
              workspaceId: extractWorkspaceId(this.table, row)
            });
          }
        }
      } else {
        await upsertToIDB(this.table as IDBStoreName, returnedRows, 'synced');
      }
      return;
    }

    // Online UPDATE without `.select()` — mirror mutation into cached matching records so IndexedDB stays fresh
    if (this.mutationType === 'UPDATE' && this.mutationPayload && typeof this.mutationPayload === 'object') {
      const items = this.mockQb.getItems();
      const updatedRows: any[] = [];
      for (const item of items) {
        let match = true;
        for (const f of this.mockQb.filters) {
          if (!f(item)) {
            match = false;
            break;
          }
        }
        if (match && item?.id) {
          const merged = { ...item, ...this.mutationPayload, id: item.id };
          if (activeTx) {
            stageTransactionMutation({
              table: this.table,
              op: 'UPDATE',
              recordId: String(item.id),
              payload: merged,
              isOffline: false,
              workspaceId: extractWorkspaceId(this.table, merged)
            });
          } else {
            updatedRows.push(merged);
          }
        }
      }
      if (!activeTx && updatedRows.length > 0) {
        await upsertToIDB(this.table as IDBStoreName, updatedRows, 'synced');
      }
    } else if ((this.mutationType === 'INSERT' || this.mutationType === 'UPSERT') && this.mutationPayload) {
      const rows = Array.isArray(this.mutationPayload) ? this.mutationPayload : [this.mutationPayload];
      const rowsWithId = rows.filter((r: any) => r && r.id);
      if (rowsWithId.length > 0) {
        if (activeTx) {
          for (const r of rowsWithId) {
            stageTransactionMutation({
              table: this.table,
              op: this.mutationType === 'INSERT' ? 'INSERT' : 'UPSERT',
              recordId: String(r.id),
              payload: r,
              isOffline: false,
              workspaceId: extractWorkspaceId(this.table, r)
            });
          }
        } else {
          await upsertToIDB(this.table as IDBStoreName, rowsWithId, 'synced');
        }
      }
    }
  }

  async execute() {
    if (this.isOfflineFastPath()) {
      await initIndexedDB();
      if (this.mutationType !== 'SELECT') markTransactionOffline();
      return await this.mockQb.execute();
    }
    if (isEffectivelyOffline()) {
      return {
        data: null,
        error: { message: 'Network request failed (offline)', status: 503 },
        status: 503
      };
    }
    try {
      const res = await this.realQb;
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error, res.status) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          if (this.mutationType !== 'SELECT') markTransactionOffline();
          return await this.mockQb.execute();
        }
        return res;
      }
      if (res && !res.error) {
        await this.mirrorOnlineSuccessToIDB(res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
        if (this.mutationType !== 'SELECT') markTransactionOffline();
        return await this.mockQb.execute();
      }
      return { data: null, error: err };
    }
  }

  async then(resolve?: any, reject?: any) {
    const handleSuccess = (val: any) => (typeof resolve === 'function' ? resolve(val) : val);

    try {
      const res = await this.execute();
      return handleSuccess(res);
    } catch (err) {
      if (typeof reject === 'function') return reject(err);
      return handleSuccess({ data: null, error: err });
    }
  }

  catch(reject?: any) {
    return this.then(undefined, reject);
  }

  async single() {
    if (this.isOfflineFastPath()) {
      await initIndexedDB();
      if (this.mutationType !== 'SELECT') markTransactionOffline();
      return await this.mockQb.single();
    }
    if (isEffectivelyOffline()) {
      return {
        data: null,
        error: { message: 'Network request failed (offline)', status: 503 },
        status: 503
      };
    }
    try {
      const res = await (this.realQb?.single ? this.realQb.single() : this.realQb);
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error, res.status) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          if (this.mutationType !== 'SELECT') markTransactionOffline();
          return await this.mockQb.single();
        }
        return res;
      }
      if (res && !res.error) {
        await this.mirrorOnlineSuccessToIDB(res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
        if (this.mutationType !== 'SELECT') markTransactionOffline();
        return await this.mockQb.single();
      }
      return { data: null, error: err };
    }
  }

  async maybeSingle() {
    if (this.isOfflineFastPath()) {
      await initIndexedDB();
      if (this.mutationType !== 'SELECT') markTransactionOffline();
      return await this.mockQb.maybeSingle();
    }
    if (isEffectivelyOffline()) {
      return {
        data: null,
        error: { message: 'Network request failed (offline)', status: 503 },
        status: 503
      };
    }
    try {
      const res = await (this.realQb?.maybeSingle ? this.realQb.maybeSingle() : this.realQb);
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error, res.status) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          if (this.mutationType !== 'SELECT') markTransactionOffline();
          return await this.mockQb.maybeSingle();
        }
        return res;
      }
      if (res && !res.error) {
        await this.mirrorOnlineSuccessToIDB(res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
        if (this.mutationType !== 'SELECT') markTransactionOffline();
        return await this.mockQb.maybeSingle();
      }
      return { data: null, error: err };
    }
  }
}

const resilientAuth = {
  async getSession() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      return await mockAuth.getSession();
    }
    if (isEffectivelyOffline()) {
      const persisted = readPersistedSupabaseSession();
      if (persisted) {
        return { data: { session: persisted }, error: null };
      }
    }
    try {
      // If a persisted session exists and its token is expired, GoTrueClient's getSession()
      // triggers _refreshAccessToken() which retries HTTP 503 for up to 30 seconds.
      // Racing against the offline circuit breaker lets offline startup resolve immediately
      // on the very first network failure, while online 400/401 responses never trip the breaker.
      const prePersisted = readPersistedSupabaseSession();
      const getSessionPromise = realSupabase.auth.getSession();
      let res: any;
      if (prePersisted) {
        let onOfflineTrip: (() => void) | null = null;
        const offlineTripPromise = new Promise<{ __offlineTripped: true }>((resolve) => {
          onOfflineTrip = () => resolve({ __offlineTripped: true });
          networkOfflineListeners.add(onOfflineTrip);
        });
        // Prevent unhandled rejection if GoTrueClient's background retry finishes later
        getSessionPromise.catch(() => {});
        try {
          const raced = await Promise.race([getSessionPromise, offlineTripPromise]);
          if (raced && (raced as any).__offlineTripped) {
            const latestPersisted = readPersistedSupabaseSession() || prePersisted;
            return { data: { session: latestPersisted }, error: null };
          }
          res = raced;
        } finally {
          if (onOfflineTrip) networkOfflineListeners.delete(onOfflineTrip);
        }
      } else {
        res = await getSessionPromise;
      }

      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return { data: { session: null }, error: res.error };
        }
        if (isNetworkError(res.error) || isEffectivelyOffline()) {
          const persisted = readPersistedSupabaseSession();
          if (persisted) {
            return { data: { session: persisted }, error: null };
          }
        }
        return res;
      }
      if (!res?.data?.session) {
        const persisted = readPersistedSupabaseSession();
        if (persisted && isEffectivelyOffline()) {
          return { data: { session: persisted }, error: null };
        }
      }
      if (res?.data?.session?.user && res.data.session.user.id !== 'local-user-1') {
        localStorage.removeItem('use_offline_mode');
        if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
        }
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: { session: null }, error: err };
      }
      if (isNetworkError(err) || isEffectivelyOffline()) {
        const persisted = readPersistedSupabaseSession();
        if (persisted) {
          return { data: { session: persisted }, error: null };
        }
      }
      return { data: { session: null }, error: err };
    }
  },
  async getUser() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      return await mockAuth.getUser();
    }
    // Offline fast-path: return the verified persisted session user without a doomed network roundtrip
    if (isEffectivelyOffline()) {
      const persisted = readPersistedSupabaseSession();
      if (persisted?.user) {
        return { data: { user: persisted.user }, error: null };
      }
    }
    try {
      const res = await realSupabase.auth.getUser();
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return { data: { user: null }, error: res.error };
        }
        if (isNetworkError(res.error) || isEffectivelyOffline()) {
          const { data: sessionData } = await resilientAuth.getSession();
          if (sessionData?.session?.user) {
            return { data: { user: sessionData.session.user }, error: null };
          }
        }
        return res;
      }
      if (res?.data?.user && res.data.user.id !== 'local-user-1') {
        localStorage.removeItem('use_offline_mode');
        if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
        }
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: { user: null }, error: err };
      }
      if (isNetworkError(err) || isEffectivelyOffline()) {
        const { data: sessionData } = await resilientAuth.getSession();
        if (sessionData?.session?.user) {
          return { data: { user: sessionData.session.user }, error: null };
        }
      }
      return { data: { user: null }, error: err };
    }
  },
  async signInWithPassword(params: any) {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      return await mockAuth.signInWithPassword(params);
    }
    try {
      const res = await realSupabase.auth.signInWithPassword(params);
      if (res?.error) {
        return res;
      }
      if (res?.data?.user) {
        localStorage.removeItem('use_offline_mode');
        if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
        }
        localStorage.setItem('local_session_user', JSON.stringify(res.data.user));
        notifyAuthListeners('SIGNED_IN', res.data.session);
      }
      return res;
    } catch (err: any) {
      return { data: null, error: err };
    }
  },
  async signUp(params: any) {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      return await mockAuth.signUp(params);
    }
    try {
      const res = await realSupabase.auth.signUp(params);
      if (res?.error) {
        return res;
      }
      if (res?.data?.user) {
        localStorage.removeItem('use_offline_mode');
        if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
        }
        localStorage.setItem('local_session_user', JSON.stringify(res.data.user));
        notifyAuthListeners('SIGNED_IN', res.data.session);
      }
      return res;
    } catch (err: any) {
      return { data: null, error: err };
    }
  },
  async setSession(params: { access_token: string; refresh_token: string }) {
    try {
      const res = await realSupabase.auth.setSession(params);
      if (res?.error) {
        return res;
      }
      const user = res?.data?.user || res?.data?.session?.user;
      if (user) {
        localStorage.removeItem('use_offline_mode');
        if (localStorage.getItem('activeCompanyId') === 'local-company-1') {
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
        }
        localStorage.setItem('local_session_user', JSON.stringify(user));
        notifyAuthListeners('SIGNED_IN', res.data.session);
      }
      return res;
    } catch (err: any) {
      return { data: { user: null, session: null }, error: err };
    }
  },
  async refreshSession(currentSession?: { refresh_token: string }) {
    try {
      const res = await realSupabase.auth.refreshSession(currentSession);
      const user = res?.data?.user || res?.data?.session?.user;
      if (!res?.error && user) {
        localStorage.setItem('local_session_user', JSON.stringify(user));
      }
      return res;
    } catch (err: any) {
      return { data: { user: null, session: null }, error: err };
    }
  },
  async updateUser(attributes: any, options?: any) {
    try {
      return await realSupabase.auth.updateUser(attributes, options);
    } catch (err: any) {
      return { data: { user: null }, error: err };
    }
  },
  async resetPasswordForEmail(email: string, options?: any) {
    try {
      return await realSupabase.auth.resetPasswordForEmail(email, options);
    } catch (err: any) {
      return { data: null, error: err };
    }
  },
  async signOut(opts?: any) {
    if (typeof window !== 'undefined') {
      try {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (
            key &&
            (key.startsWith('sb-') ||
              key.includes('supabase') ||
              key.includes('local_session_user') ||
              key.includes('use_offline_mode') ||
              key.includes('activeCompany') ||
              key.startsWith('local_db_') ||
              key === 'offline_pending_ops_queue' ||
              key === 'device_last_verified' ||
              key === 'active_idb_user_id' ||
              key.startsWith('browser_verification_key') ||
              key.startsWith('zenter_') ||
              key.includes('auth-token'))
          ) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => {
          try {
            localStorage.removeItem(k);
          } catch {}
        });
        sessionStorage.clear();
      } catch {}
    }
    setDeviceVerifiedSession(false);
    await clearAllDataStoresIDB().catch(() => {});
    try {
      await realSupabase.auth.signOut(opts);
    } catch {
      // ignore
    }
    return await mockAuth.signOut();
  },
  onAuthStateChange(callback: any) {
    const mockSub = mockAuth.onAuthStateChange(callback);
    try {
      const realSub = realSupabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          localStorage.removeItem('local_session_user');
          localStorage.removeItem('use_offline_mode');
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
          callback(event, null);
          return;
        }

        if (!session?.user) {
          // If GoTrueClient emitted INITIAL_SESSION with null because an offline token refresh
          // failed with a retryable network error, GoTrueClient kept sb-*-auth-token intact in localStorage.
          // Restore that persisted session instead of destroying local state.
          const persisted = readPersistedSupabaseSession();
          if (persisted) {
            localStorage.setItem('local_session_user', JSON.stringify(persisted.user));
            callback(event, persisted);
            return;
          }

          localStorage.removeItem('local_session_user');
          localStorage.removeItem('use_offline_mode');
          localStorage.removeItem('activeCompanyId');
          localStorage.removeItem('activeCompanyName');
          callback(event, null);
          return;
        }

        localStorage.setItem('local_session_user', JSON.stringify(session.user));
        callback(event, session);
      });
      if (realSub?.data?.subscription) {
        return {
          data: {
            subscription: {
              unsubscribe() {
                try { realSub.data.subscription.unsubscribe(); } catch {}
                try { mockSub.data.subscription.unsubscribe(); } catch {}
              }
            }
          }
        };
      }
    } catch {
      // ignore
    }
    return mockSub;
  }
};

export const supabase = {
  auth: resilientAuth,
  from(table: string) {
    return new ResilientQueryBuilder(table);
  }
} as any;

export async function getAuthUser() {
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error) {
      if (error.message?.includes('Lock broken by another request')) {
        const { data: sessionData } = await supabase.auth.getSession();
        return sessionData?.session?.user || null;
      }
      return null;
    }
    return data?.user || null;
  } catch (err: any) {
    const errMsg = err?.message || (typeof err === 'string' ? err : '');
    if (errMsg.includes('Lock broken by another request') || errMsg.includes('steal')) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        return sessionData?.session?.user || null;
      } catch {
        return null;
      }
    }
    return null;
  }
}
