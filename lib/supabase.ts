import { createClient } from '@supabase/supabase-js';
import { 
  initIndexedDB, 
  idbMemoryCache, 
  saveAllToIDB, 
  upsertToIDB, 
  deleteFromIDB,
  clearAllDataStoresIDB,
  ensureIDBUserScope,
  IDBStoreName 
} from './idb';
import { enqueueOfflineOp } from './syncEngine';

if (typeof window !== 'undefined') {
  initIndexedDB().catch((err) => console.warn('[IndexedDB] Init warning:', err));
}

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

const rawEnvUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/^['"]|['"]$/g, '');
const rawEnvKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim().replace(/^['"]|['"]$/g, '');

let finalUrl = DEFAULT_SUPABASE_URL;
let supabaseAnonKey = DEFAULT_SUPABASE_ANON_KEY;

if (isValidHttpUrl(rawEnvUrl) && rawEnvKey && !isValidHttpUrl(rawEnvKey)) {
  finalUrl = rawEnvUrl;
  supabaseAnonKey = rawEnvKey;
} else if (!isValidHttpUrl(rawEnvUrl) && isValidHttpUrl(rawEnvKey)) {
  console.warn('[Supabase] Detected swapped VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY; normalizing automatically.');
  finalUrl = rawEnvKey;
  supabaseAnonKey = rawEnvUrl || DEFAULT_SUPABASE_ANON_KEY;
} else {
  if (isValidHttpUrl(rawEnvUrl)) finalUrl = rawEnvUrl;
  if (rawEnvKey && !isValidHttpUrl(rawEnvKey)) supabaseAnonKey = rawEnvKey;
}

export const SUPABASE_URL = finalUrl;
export const SUPABASE_ANON_KEY = supabaseAnonKey;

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
    fetch: async (...args) => {
      try {
        return await fetch(...args);
      } catch (err: any) {
        console.warn('[Supabase Fetch] Intercepted network error:', err);
        return new Response(
          JSON.stringify({
            error: 'Failed to fetch',
            message: 'Network request failed',
            status: 503
          }),
          {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'application/json' }
          }
        );
      }
    }
  }
});

export function isNetworkError(err: any): boolean {
  if (!err) return false;
  if (isRefreshTokenError(err)) return false;

  const status = typeof err === 'object' ? (err.status ?? err.statusCode) : undefined;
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

  const msg = typeof err === 'string' ? err : (err.message || err.details || err.description || err.error_description || err.toString() || '');
  const lower = msg.toLowerCase();
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetch failed') ||
    lower.includes('load failed') ||
    lower.includes('cors') ||
    lower.includes('network_error') ||
    lower.includes('offline') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_name_not_resolved')
  ) {
    return true;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine && (err.__isAuthError || lower === '{}' || lower === '')) {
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
    (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true')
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
    await ensureIDBUserScope(userId);
    console.log(`[IndexedDB Sync] Syncing workspace data for user: ${userId}`);

    const [compRes, profRes, licRes] = await Promise.all([
      supabase
        .from('companies')
        .select('*')
        .or(`created_by.eq.${userId},user_id.eq.${userId}`)
        .eq('is_deleted', false),
      supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle(),
      supabase
        .from('licenses')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle()
    ]);

    if (profRes?.data) {
      await saveAllToIDB('profiles', [profRes.data]);
    }
    if (licRes?.data) {
      await saveAllToIDB('licenses', [licRes.data]);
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

    await saveAllToIDB('companies', companies);

    const companyIds = companies.map((c: any) => c.id).filter(Boolean);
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
      'godowns',
      'cashbook',
      'cashbooks',
      'duties_taxes',
      'delivery_challans',
      'payment_vouchers'
    ] as const;

    await Promise.all(
      workspaceTables.map(async (table) => {
        try {
          const { data: rows, error: tableErr } = await supabase
            .from(table)
            .select('*')
            .in('company_id', companyIds);

          if (!tableErr && Array.isArray(rows)) {
            await saveAllToIDB(table as IDBStoreName, rows);
          }
        } catch (tableErr) {
          console.warn(`[IndexedDB Sync] Error syncing table ${table}:`, tableErr);
        }
      })
    );

    lastSyncedUserId = userId;
    lastSyncTimestamp = Date.now();
    console.log(`[IndexedDB Sync] Finished caching ${companyIds.length} workspace(s) for user ${userId}.`);
  } catch (err) {
    console.warn('[IndexedDB Sync] Unexpected error during sync:', err);
  } finally {
    isSyncingWorkspaces = false;
  }
}

function autoCacheOnlineResult(table: string, result: any) {
  if (!result || result.error || !result.data) return;
  const data = result.data;
  if (Array.isArray(data)) {
    if (data.length > 0) {
      upsertToIDB(table as IDBStoreName, data);
    }
  } else if (typeof data === 'object') {
    upsertToIDB(table as IDBStoreName, data);
  }
}

// --- Mock Offline Supabase Client ---
class MockBuilder {
  table: string;
  filters: Array<(item: any) => boolean> = [];
  orderByField: string | null = null;
  orderAscending: boolean = true;
  limitNum: number | null = null;
  isHead: boolean = false;
  pendingOp: (() => any) | null = null;

  constructor(table: string) {
    this.table = table;
  }

  getItems() {
    if (idbMemoryCache[this.table] && Array.isArray(idbMemoryCache[this.table]) && idbMemoryCache[this.table].length > 0) {
      return idbMemoryCache[this.table];
    }
    const key = `local_db_${this.table}`;
    const raw = localStorage.getItem(key);
    if (!raw) return idbMemoryCache[this.table] || [];
    try {
      const items = JSON.parse(raw);
      if (Array.isArray(items) && items.length > 0) {
        idbMemoryCache[this.table] = items;
        upsertToIDB(this.table as IDBStoreName, items);
      }
      return items;
    } catch {
      return idbMemoryCache[this.table] || [];
    }
  }

  saveItems(items: any[]) {
    idbMemoryCache[this.table] = items;
    saveAllToIDB(this.table as IDBStoreName, items);
    const key = `local_db_${this.table}`;
    try {
      localStorage.setItem(key, JSON.stringify(items));
    } catch {}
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
      return String(item[column]) === String(value);
    });
    return this;
  }

  neq(column: string, value: any) {
    this.filters.push((item: any) => String(item[column]) !== String(value));
    return this;
  }

  not(column: string, operator: string, value: any) {
    if (operator === 'eq') {
      this.filters.push((item: any) => String(item[column]) !== String(value));
    }
    return this;
  }

  gte(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return String(val) >= String(value);
    });
    return this;
  }

  lte(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return String(val) <= String(value);
    });
    return this;
  }

  gt(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return String(val) > String(value);
    });
    return this;
  }

  lt(column: string, value: any) {
    this.filters.push((item: any) => {
      const val = item[column];
      if (val === null || val === undefined) return false;
      return String(val) < String(value);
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
    this.orderByField = column;
    this.orderAscending = options?.ascending !== false;
    return this;
  }

  limit(num: number) {
    this.limitNum = num;
    return this;
  }

  insert(rows: any | any[]) {
    this.pendingOp = () => {
      const items = this.getItems();
      const newRows = Array.isArray(rows) ? rows : [rows];
      const inserted: any[] = [];
      for (const row of newRows) {
        const newRow = {
          id: row.id || ('loc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9)),
          created_at: new Date().toISOString(),
          ...row
        };
        items.push(newRow);
        inserted.push(newRow);
        enqueueOfflineOp({
          table: this.table,
          op: 'INSERT',
          recordId: newRow.id,
          payload: newRow
        }).catch(() => {});
      }
      this.saveItems(items);
      return { data: inserted, error: null };
    };
    return this;
  }

  update(payload: any) {
    this.pendingOp = () => {
      const items = this.getItems();
      let updatedCount = 0;
      const updatedItems: any[] = [];
      const modified = items.map((item: any) => {
        let match = true;
        for (const filter of this.filters) {
          if (!filter(item)) {
            match = false;
            break;
          }
        }
        if (match) {
          updatedCount++;
          const updated = { ...item, ...payload };
          updatedItems.push(updated);
          enqueueOfflineOp({
            table: this.table,
            op: 'UPSERT',
            recordId: updated.id,
            payload: updated
          }).catch(() => {});
          return updated;
        }
        return item;
      });
      this.saveItems(modified);
      return { data: updatedItems, error: null, count: updatedCount };
    };
    return this;
  }

  upsert(payload: any) {
    this.pendingOp = () => {
      const items = this.getItems();
      const payloads = Array.isArray(payload) ? payload : [payload];
      const upserted: any[] = [];
      for (const p of payloads) {
        const index = items.findIndex((item: any) => item.id === p.id);
        let itemToSave: any;
        if (index !== -1) {
          items[index] = { ...items[index], ...p };
          itemToSave = items[index];
          upserted.push(items[index]);
        } else {
          itemToSave = {
            id: p.id || ('loc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9)),
            created_at: new Date().toISOString(),
            ...p
          };
          items.push(itemToSave);
          upserted.push(itemToSave);
        }
        enqueueOfflineOp({
          table: this.table,
          op: 'UPSERT',
          recordId: itemToSave.id,
          payload: itemToSave
        }).catch(() => {});
      }
      this.saveItems(items);
      return { data: upserted, error: null };
    };
    return this;
  }

  delete() {
    this.pendingOp = () => {
      const items = this.getItems();
      const remaining: any[] = [];
      for (const item of items) {
        let match = true;
        for (const filter of this.filters) {
          if (!filter(item)) {
            match = false;
            break;
          }
        }
        if (match) {
          enqueueOfflineOp({
            table: this.table,
            op: 'DELETE',
            recordId: item.id
          }).catch(() => {});
        } else {
          remaining.push(item);
        }
      }
      this.saveItems(remaining);
      return { data: null, error: null };
    };
    return this;
  }

  execute() {
    if (this.pendingOp) {
      const res = this.pendingOp();
      this.pendingOp = null;
      return res;
    }

    let items = this.getItems();
    for (const filter of this.filters) {
      items = items.filter(filter);
    }
    if (this.orderByField) {
      const col = this.orderByField;
      const asc = this.orderAscending;
      items.sort((a: any, b: any) => {
        const valA = a[col];
        const valB = b[col];
        if (valA === valB) return 0;
        if (valA === null || valA === undefined) return 1;
        if (valB === null || valB === undefined) return -1;
        if (typeof valA === 'number' && typeof valB === 'number') {
          return asc ? valA - valB : valB - valA;
        }
        return asc 
          ? String(valA).localeCompare(String(valB)) 
          : String(valB).localeCompare(String(valA));
      });
    }
    const count = items.length;
    if (this.isHead) {
      items = [];
    } else if (this.limitNum !== null) {
      items = items.slice(0, this.limitNum);
    }
    return { data: items, error: null, count };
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
    const { data } = await this.execute();
    const arr = Array.isArray(data) ? data : (data ? [data] : []);
    return { data: arr[0] || null, error: null };
  }

  async single() {
    const { data } = await this.execute();
    const arr = Array.isArray(data) ? data : (data ? [data] : []);
    if (arr.length === 0) {
      return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
    }
    return { data: arr[0], error: null };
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

  constructor(table: string) {
    this.table = table;
    this.realQb = realSupabase.from(table);
    this.mockQb = new MockBuilder(table);
  }

  select(...args: any[]) {
    if (this.realQb?.select) this.realQb = this.realQb.select(...args);
    this.mockQb.select(...args);
    return this;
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
    if (this.realQb?.insert) this.realQb = (this.realQb.insert as any)(...args);
    (this.mockQb.insert as any)(...args);
    return this;
  }

  update(...args: any[]) {
    if (this.realQb?.update) this.realQb = (this.realQb.update as any)(...args);
    (this.mockQb.update as any)(...args);
    return this;
  }

  upsert(...args: any[]) {
    if (this.realQb?.upsert) this.realQb = (this.realQb.upsert as any)(...args);
    (this.mockQb.upsert as any)(...args);
    return this;
  }

  delete(...args: any[]) {
    if (this.realQb?.delete) this.realQb = (this.realQb.delete as any)(...args);
    (this.mockQb.delete as any)(...args);
    return this;
  }

  async execute() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      await initIndexedDB();
      return this.mockQb.execute();
    }
    try {
      const res = await this.realQb;
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          return this.mockQb.execute();
        }
        return res;
      }
      if (res && !res.error) {
        autoCacheOnlineResult(this.table, res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
        return this.mockQb.execute();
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
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      await initIndexedDB();
      return await this.mockQb.single();
    }
    try {
      const res = await (this.realQb?.single ? this.realQb.single() : this.realQb);
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          return await this.mockQb.single();
        }
        return res;
      }
      if (res && !res.error) {
        autoCacheOnlineResult(this.table, res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
        return await this.mockQb.single();
      }
      return { data: null, error: err };
    }
  }

  async maybeSingle() {
    if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
      await initIndexedDB();
      return await this.mockQb.maybeSingle();
    }
    try {
      const res = await (this.realQb?.maybeSingle ? this.realQb.maybeSingle() : this.realQb);
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return res;
        }
        if (isNetworkError(res.error) && canFallbackToLocalCache(this.table)) {
          await initIndexedDB();
          return await this.mockQb.maybeSingle();
        }
        return res;
      }
      if (res && !res.error) {
        autoCacheOnlineResult(this.table, res);
      }
      return res;
    } catch (err: any) {
      if (isRefreshTokenError(err)) {
        handleRefreshTokenError();
        return { data: null, error: err };
      }
      if (isNetworkError(err) && canFallbackToLocalCache(this.table)) {
        await initIndexedDB();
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
    try {
      const res = await realSupabase.auth.getSession();
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return { data: { session: null }, error: res.error };
        }
        if (isNetworkError(res.error)) {
          const persisted = readPersistedSupabaseSession();
          if (persisted) {
            return { data: { session: persisted }, error: null };
          }
        }
        return res;
      }
      if (!res?.data?.session) {
        const persisted = readPersistedSupabaseSession();
        if (persisted && typeof navigator !== 'undefined' && !navigator.onLine) {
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
      if (isNetworkError(err)) {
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
    try {
      const res = await realSupabase.auth.getUser();
      if (res?.error) {
        if (isRefreshTokenError(res.error)) {
          handleRefreshTokenError();
          return { data: { user: null }, error: res.error };
        }
        if (isNetworkError(res.error)) {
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
      if (isNetworkError(err)) {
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
