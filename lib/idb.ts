// Persistent Offline-First IndexedDB Data Layer for ZenterPrime Desktop & Web
// Tied permanently to app name (`ZenterPrimeIDB`) — never versioned by app release —
// with non-destructive migration from legacy `PurchaseMasterIDB` and v4 stores.

export const APP_STORAGE_NAME = 'ZenterPrime';
const DB_NAME = `${APP_STORAGE_NAME}IDB`;
const LEGACY_DB_NAME = 'PurchaseMasterIDB';
const DB_VERSION = 5;

export const BUSINESS_TABLES = [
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
  'payment_vouchers'
] as const;

export const IDB_STORES = [
  ...BUSINESS_TABLES,
  'sync_queue',
  'meta',
  'records',
  'workspace_cache',
  'sync_metadata',
  'app_settings',
  'session_metadata'
] as const;

export type IDBStoreName = (typeof IDB_STORES)[number];
export type RecordSyncState =
  | 'synced'
  | 'pending_insert'
  | 'pending_update'
  | 'pending_delete'
  | 'conflict';

export interface StoredRecordEnvelope {
  localKey: string; // `${table}::${localId}`
  localId: string;
  remoteId: string | null;
  table: string;
  workspaceId: string; // company_id for workspace-scoped tables, or '__global__'
  data: Record<string, any>;
  localModifiedAt: string;
  remoteSyncedAt: string | null;
  remoteUpdatedAt: string | null;
  syncState: RecordSyncState;
  isDeleted: boolean;
  localTxId: string | null;
  conflictRemoteData?: Record<string, any> | null;
  conflictReason?: string | null;
  conflictDetectedAt?: string | null;
}

export interface WorkspaceCacheEntry {
  id: string; // company id
  userId: string;
  name: string;
  gstin?: string;
  address?: string;
  phone?: string;
  partner_company_id?: string | null;
  created_by?: string;
  user_id?: string;
  is_deleted?: boolean;
  raw?: Record<string, any>;
  cachedAt: string;
  lastSyncedAt: string | null;
  tablesCached: string[];
}

export interface QueuedMutationOp {
  table: string;
  op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
  recordId: string;
  payload?: Record<string, any>;
  previousData?: Record<string, any> | null;
  baseRemoteSyncedAt?: string | null;
  workspaceId?: string | null;
}

export type SyncQueueStatus = 'PENDING' | 'SYNCING' | 'FAILED' | 'CONFLICT' | 'COMPLETED';

export interface SyncQueueEntry {
  id: string; // unique queue entry ID
  txId: string; // logical transaction ID
  idempotencyKey: string;
  workspaceId: string;
  userId?: string;
  operationType: string;
  // Structured grouped transaction operations
  operations: QueuedMutationOp[];
  // Legacy single-op compatibility fields (populated for single-op entries)
  table?: string;
  op?: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
  recordId?: string;
  payload?: Record<string, any>;
  company_id?: string;
  timestamp: number;
  createdAt: string;
  retryCount: number;
  status: SyncQueueStatus;
  lastAttemptAt: string | null;
  nextRetryAt: number | null;
  lastError?: string | null;
  conflictDetails?: {
    table: string;
    recordId: string;
    reason: string;
    remoteData?: Record<string, any> | null;
    localData?: Record<string, any> | null;
    detectedAt: string;
  } | null;
}

export interface SyncMetadataRecord {
  key: string; // 'global' or `workspace:${workspaceId}` or `receipt:${idempotencyKey}`
  workspaceId?: string;
  lastSuccessfulSyncAt?: string | null;
  lastAttemptedSyncAt?: string | null;
  status?: 'idle' | 'syncing' | 'error' | 'conflict' | 'offline';
  pendingCount?: number;
  conflictCount?: number;
  tableTimestamps?: Record<string, string>;
  lastError?: string | null;
  appliedAt?: string;
  updatedAt: string;
}

export interface AppSettingRecord {
  key: string;
  value: any;
  updatedAt: string;
}

export interface SessionMetadataRecord {
  userId: string;
  email: string;
  deviceId?: string | null;
  deviceName?: string | null;
  activeWorkspaceId?: string | null;
  lastOnlineVerifiedAt: string;
  offlineGraceUntil?: string | null;
  licenseSnapshot?: {
    licenseType: string;
    licenseStatus: string;
    trialStart?: string | null;
    trialEnd?: string | null;
    backendActive?: boolean;
  } | null;
  updatedAt: string;
}

export const WORKSPACE_SCOPED_TABLES = new Set<string>([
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

// In-memory cache for ultra-fast synchronous queries by MockBuilder
export const idbMemoryCache: Record<string, any[]> = {};
// Secondary in-memory envelope map (`${table}::${id}` -> StoredRecordEnvelope)
export const idbRecordEnvelopeCache: Map<string, StoredRecordEnvelope> = new Map();

let dbPromise: Promise<IDBDatabase> | null = null;
let isInitialized = false;
let initPromise: Promise<Record<string, any[]>> | null = null;
let needsLegacyV4Migration = false;

const GLOBAL_WORKSPACE_ID = '__global__';

export function isIndexedDBReady(): boolean {
  return isInitialized;
}

/**
 * Safely deep-clones payloads for IndexedDB structured clone storage so functions,
 * symbols, circular refs, or exotic objects never trigger DataCloneError aborts.
 */
export function cloneSafeForIDB<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return Number(value) as unknown as T;
  if (t === 'function' || t === 'symbol') return undefined as unknown as T;
  if (value instanceof Date) return value.toISOString() as unknown as T;

  if (Array.isArray(value)) {
    if (seen.has(value)) return [] as unknown as T;
    seen.add(value);
    const out: any[] = [];
    for (let i = 0; i < value.length; i++) {
      const cloned = cloneSafeForIDB(value[i], seen);
      out.push(cloned === undefined ? null : cloned);
    }
    return out as unknown as T;
  }

  if (t === 'object') {
    const obj = value as unknown as Record<string, any>;
    if (seen.has(obj)) return {} as unknown as T;
    seen.add(obj);
    const out: Record<string, any> = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (typeof val === 'function' || typeof val === 'symbol') continue;
      const cloned = cloneSafeForIDB(val, seen);
      if (cloned !== undefined) {
        out[key] = cloned;
      }
    }
    return out as unknown as T;
  }

  return value;
}

export function makeLocalKey(table: string, id: string): string {
  return `${table}::${String(id)}`;
}

export function extractWorkspaceId(table: string, record: any): string {
  if (!record || typeof record !== 'object') return GLOBAL_WORKSPACE_ID;
  if (table === 'companies') {
    return record.id ? String(record.id) : GLOBAL_WORKSPACE_ID;
  }
  if (record.company_id) {
    return String(record.company_id);
  }
  return GLOBAL_WORKSPACE_ID;
}

function generateFallbackUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizeToEnvelope(
  table: string,
  item: any,
  overrides?: Partial<StoredRecordEnvelope>
): StoredRecordEnvelope {
  const localId = String(item?.id || generateFallbackUuid());
  const normalizedData = { ...(item || {}), id: localId };
  const existing = idbRecordEnvelopeCache.get(makeLocalKey(table, localId));
  const nowIso = new Date().toISOString();

  return {
    localKey: makeLocalKey(table, localId),
    localId,
    remoteId: overrides?.remoteId !== undefined ? overrides.remoteId : (existing?.remoteId ?? localId),
    table,
    workspaceId: overrides?.workspaceId || extractWorkspaceId(table, normalizedData),
    data: normalizedData,
    localModifiedAt: overrides?.localModifiedAt || nowIso,
    remoteSyncedAt:
      overrides?.remoteSyncedAt !== undefined
        ? overrides.remoteSyncedAt
        : (existing?.remoteSyncedAt ?? null),
    remoteUpdatedAt:
      overrides?.remoteUpdatedAt !== undefined
        ? overrides.remoteUpdatedAt
        : (normalizedData.updated_at || normalizedData.created_at || existing?.remoteUpdatedAt || null),
    syncState: overrides?.syncState || existing?.syncState || 'synced',
    isDeleted:
      overrides?.isDeleted !== undefined
        ? overrides.isDeleted
        : Boolean(normalizedData.is_deleted === true),
    localTxId:
      overrides?.localTxId !== undefined ? overrides.localTxId : (existing?.localTxId ?? null),
    conflictRemoteData:
      overrides?.conflictRemoteData !== undefined
        ? overrides.conflictRemoteData
        : (existing?.conflictRemoteData ?? null),
    conflictReason:
      overrides?.conflictReason !== undefined
        ? overrides.conflictReason
        : (existing?.conflictReason ?? null),
    conflictDetectedAt:
      overrides?.conflictDetectedAt !== undefined
        ? overrides.conflictDetectedAt
        : (existing?.conflictDetectedAt ?? null)
  };
}

function rebuildTableMemoryCache(table: string): void {
  const rows: any[] = [];
  idbRecordEnvelopeCache.forEach((env) => {
    if (env.table === table && env.syncState !== 'pending_delete') {
      rows.push(env.data);
    }
  });
  idbMemoryCache[table] = rows;
}

function rebuildAllTableMemoryCaches(): void {
  const byTable: Record<string, any[]> = {};
  BUSINESS_TABLES.forEach((t) => {
    byTable[t] = [];
  });
  idbRecordEnvelopeCache.forEach((env) => {
    if (env.syncState === 'pending_delete') return;
    if (!byTable[env.table]) byTable[env.table] = [];
    byTable[env.table].push(env.data);
  });
  Object.keys(byTable).forEach((t) => {
    idbMemoryCache[t] = byTable[t];
  });
}

function resetDbPromise() {
  dbPromise = null;
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resetDbPromise();
      reject(new Error('IndexedDB is not supported in this environment'));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      resetDbPromise();
      reject(err);
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const tx = (event.target as IDBOpenDBRequest).transaction;
      const oldVersion = event.oldVersion || 0;

      // Preserve legacy object stores non-destructively so existing v4 data can be migrated safely
      if (oldVersion > 0 && oldVersion < 5) {
        needsLegacyV4Migration = true;
      }

      // 1. Unified `records` store with full indexes
      let recordsStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('records')) {
        recordsStore = db.createObjectStore('records', { keyPath: 'localKey' });
      } else {
        recordsStore = tx!.objectStore('records');
      }
      if (!recordsStore.indexNames.contains('by_table')) {
        recordsStore.createIndex('by_table', 'table', { unique: false });
      }
      if (!recordsStore.indexNames.contains('by_workspace')) {
        recordsStore.createIndex('by_workspace', 'workspaceId', { unique: false });
      }
      if (!recordsStore.indexNames.contains('by_workspace_table')) {
        recordsStore.createIndex('by_workspace_table', ['workspaceId', 'table'], { unique: false });
      }
      if (!recordsStore.indexNames.contains('by_table_remoteId')) {
        recordsStore.createIndex('by_table_remoteId', ['table', 'remoteId'], { unique: false });
      }
      if (!recordsStore.indexNames.contains('by_syncState')) {
        recordsStore.createIndex('by_syncState', 'syncState', { unique: false });
      }
      if (!recordsStore.indexNames.contains('by_txId')) {
        recordsStore.createIndex('by_txId', 'localTxId', { unique: false });
      }

      // 2. `workspace_cache` store
      let wsStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('workspace_cache')) {
        wsStore = db.createObjectStore('workspace_cache', { keyPath: 'id' });
      } else {
        wsStore = tx!.objectStore('workspace_cache');
      }
      if (!wsStore.indexNames.contains('by_user')) {
        wsStore.createIndex('by_user', 'userId', { unique: false });
      }
      if (!wsStore.indexNames.contains('by_cachedAt')) {
        wsStore.createIndex('by_cachedAt', 'cachedAt', { unique: false });
      }

      // 3. `sync_queue` store (non-destructive upgrade preserving existing pending items)
      let queueStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('sync_queue')) {
        queueStore = db.createObjectStore('sync_queue', { keyPath: 'id' });
      } else {
        queueStore = tx!.objectStore('sync_queue');
      }
      if (!queueStore.indexNames.contains('by_workspace')) {
        queueStore.createIndex('by_workspace', 'workspaceId', { unique: false });
      }
      if (!queueStore.indexNames.contains('by_status')) {
        queueStore.createIndex('by_status', 'status', { unique: false });
      }
      if (!queueStore.indexNames.contains('by_createdAt')) {
        queueStore.createIndex('by_createdAt', 'createdAt', { unique: false });
      }
      if (!queueStore.indexNames.contains('by_idempotencyKey')) {
        queueStore.createIndex('by_idempotencyKey', 'idempotencyKey', { unique: false });
      }

      // 4. `sync_metadata` store
      if (!db.objectStoreNames.contains('sync_metadata')) {
        db.createObjectStore('sync_metadata', { keyPath: 'key' });
      }

      // 5. `app_settings` store
      if (!db.objectStoreNames.contains('app_settings')) {
        db.createObjectStore('app_settings', { keyPath: 'key' });
      }

      // 6. `session_metadata` store
      if (!db.objectStoreNames.contains('session_metadata')) {
        db.createObjectStore('session_metadata', { keyPath: 'userId' });
      }

      // 7. Keep `meta` store for device key & user scope compatibility
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    let settled = false;
    let blockedTimer: ReturnType<typeof setTimeout> | null = null;
    const clearBlockedTimer = () => {
      if (blockedTimer !== null) {
        clearTimeout(blockedTimer);
        blockedTimer = null;
      }
    };

    request.onblocked = () => {
      console.warn('[IndexedDB] Upgrade blocked by another open window; waiting briefly before retry.');
      if (blockedTimer === null) {
        blockedTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resetDbPromise();
            reject(new Error('IndexedDB open blocked by another connection'));
          }
        }, 5000);
      }
    };

    request.onsuccess = (event) => {
      clearBlockedTimer();
      const db = (event.target as IDBOpenDBRequest).result;
      if (settled) {
        try {
          db.close();
        } catch {}
        return;
      }
      settled = true;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {}
        resetDbPromise();
      };
      db.onclose = () => {
        resetDbPromise();
      };
      resolve(db);
    };

    request.onerror = (event) => {
      clearBlockedTimer();
      if (settled) return;
      settled = true;
      const err = (event.target as IDBOpenDBRequest).error;
      console.error('[IndexedDB] Failed to open database:', err);
      resetDbPromise();
      reject(err);
    };
  });

  return dbPromise;
}

async function migrateLegacyV4StoresIfNeeded(db: IDBDatabase): Promise<void> {
  try {
    const migrationDone = await getMetaRaw(db, 'idb_v5_migration_complete');
    if (migrationDone === true && !needsLegacyV4Migration) return;

    const legacyStoresToMigrate = BUSINESS_TABLES.filter((t) => db.objectStoreNames.contains(t));
    if (legacyStoresToMigrate.length === 0) {
      await setMetaRaw(db, 'idb_v5_migration_complete', true);
      needsLegacyV4Migration = false;
      return;
    }

    const envelopesToMigrate: StoredRecordEnvelope[] = [];
    for (const table of legacyStoresToMigrate) {
      const rows = await new Promise<any[]>((resolve) => {
        try {
          const tx = db.transaction(table, 'readonly');
          const req = tx.objectStore(table).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

      for (const row of rows) {
        if (row && typeof row === 'object' && row.id) {
          envelopesToMigrate.push(
            normalizeToEnvelope(table, row, {
              syncState: 'synced',
              remoteSyncedAt: row.created_at || new Date().toISOString()
            })
          );
        }
      }
    }

    if (envelopesToMigrate.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        const store = tx.objectStore('records');
        envelopesToMigrate.forEach((env) => {
          // Only insert if not already present in `records`
          const getReq = store.get(env.localKey);
          getReq.onsuccess = () => {
            if (!getReq.result) {
              store.put(env);
            }
          };
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    // Normalize any legacy v4 `sync_queue` entries to v5 structure non-destructively
    if (db.objectStoreNames.contains('sync_queue')) {
      const existingQueue = await new Promise<any[]>((resolve) => {
        try {
          const tx = db.transaction('sync_queue', 'readonly');
          const req = tx.objectStore('sync_queue').getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

      const migratedQueue = existingQueue
        .filter((item) => item && item.id)
        .map((item) => normalizeQueueEntry(item));

      if (migratedQueue.length > 0) {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('sync_queue', 'readwrite');
          const store = tx.objectStore('sync_queue');
          migratedQueue.forEach((q) => store.put(q));
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
    }

    await setMetaRaw(db, 'idb_v5_migration_complete', true);
    needsLegacyV4Migration = false;
    console.log(`[IndexedDB] Non-destructive v5 migration completed (${envelopesToMigrate.length} records preserved).`);
  } catch (err) {
    console.warn('[IndexedDB] Non-destructive v5 migration warning (will retry safely):', err);
  }
}

export function normalizeQueueEntry(raw: any): SyncQueueEntry {
  const now = Date.now();
  const ts = typeof raw.timestamp === 'number' ? raw.timestamp : now;
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date(ts).toISOString();
  const txId = raw.txId || raw.id || `tx_${ts}_${generateFallbackUuid().slice(0, 8)}`;
  const idempotencyKey = raw.idempotencyKey || `idem_${txId}`;
  const workspaceId =
    raw.workspaceId ||
    raw.company_id ||
    raw.payload?.company_id ||
    (Array.isArray(raw.operations) && raw.operations[0]?.workspaceId) ||
    (Array.isArray(raw.operations) && raw.operations[0]?.payload?.company_id) ||
    GLOBAL_WORKSPACE_ID;

  let operations: QueuedMutationOp[] = Array.isArray(raw.operations) ? raw.operations : [];
  if (operations.length === 0 && raw.table && raw.recordId) {
    operations = [
      {
        table: raw.table,
        op: raw.op || 'UPSERT',
        recordId: String(raw.recordId),
        payload: raw.payload,
        workspaceId
      }
    ];
  }

  return {
    id: String(raw.id || txId),
    txId,
    idempotencyKey,
    workspaceId: String(workspaceId),
    userId: raw.userId || undefined,
    operationType: raw.operationType || (raw.table ? `${raw.table}_${(raw.op || 'upsert').toLowerCase()}` : 'transaction'),
    operations,
    table: raw.table || (operations.length === 1 ? operations[0].table : undefined),
    op: raw.op || (operations.length === 1 ? operations[0].op : undefined),
    recordId: raw.recordId || (operations.length === 1 ? operations[0].recordId : undefined),
    payload: raw.payload || (operations.length === 1 ? operations[0].payload : undefined),
    company_id: raw.company_id || (workspaceId !== GLOBAL_WORKSPACE_ID ? String(workspaceId) : undefined),
    timestamp: ts,
    createdAt,
    retryCount: typeof raw.retryCount === 'number' ? raw.retryCount : 0,
    status: (raw.status as SyncQueueStatus) || 'PENDING',
    lastAttemptAt: raw.lastAttemptAt || null,
    nextRetryAt: typeof raw.nextRetryAt === 'number' ? raw.nextRetryAt : null,
    lastError: raw.lastError || null,
    conflictDetails: raw.conflictDetails || null
  };
}

function getMetaRaw(db: IDBDatabase, key: string): Promise<any> {
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains('meta')) return resolve(null);
      const tx = db.transaction('meta', 'readonly');
      const req = tx.objectStore('meta').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function setMetaRaw(db: IDBDatabase, key: string, value: any): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains('meta')) return resolve();
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function requestPersistentBrowserStorage(): Promise<void> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.persisted === 'function' &&
      typeof navigator.storage.persist === 'function'
    ) {
      const alreadyPersisted = await navigator.storage.persisted();
      if (!alreadyPersisted) {
        await navigator.storage.persist();
      }
    }
  } catch {
    // Best-effort persistent storage request; ignore unsupported environments
  }
}

async function openLegacyDatabaseIfExists(): Promise<{ db: IDBDatabase | null; wasCreatedEmpty: boolean }> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { db: null, wasCreatedEmpty: false };
  }

  // Fast existence check without creating an empty database when supported (Chrome/Electron/Edge)
  try {
    if (typeof window.indexedDB.databases === 'function') {
      const dbs = await window.indexedDB.databases();
      const found = Array.isArray(dbs) && dbs.some((d) => d && d.name === LEGACY_DB_NAME);
      if (!found) {
        return { db: null, wasCreatedEmpty: false };
      }
    }
  } catch {
    // Fall through to safe probe open
  }

  return new Promise((resolve) => {
    let wasCreatedEmpty = false;
    let settled = false;
    let req: IDBOpenDBRequest;
    try {
      req = window.indexedDB.open(LEGACY_DB_NAME);
    } catch {
      resolve({ db: null, wasCreatedEmpty: false });
      return;
    }

    req.onupgradeneeded = (event) => {
      if ((event.oldVersion || 0) === 0) {
        wasCreatedEmpty = true;
      }
    };

    req.onsuccess = () => {
      if (settled) return;
      settled = true;
      const legacyDb = req.result;
      if (wasCreatedEmpty || legacyDb.objectStoreNames.length === 0) {
        try {
          legacyDb.close();
        } catch {}
        if (wasCreatedEmpty) {
          try {
            window.indexedDB.deleteDatabase(LEGACY_DB_NAME);
          } catch {}
        }
        resolve({ db: null, wasCreatedEmpty });
        return;
      }
      resolve({ db: legacyDb, wasCreatedEmpty: false });
    };

    req.onerror = () => {
      if (settled) return;
      settled = true;
      resolve({ db: null, wasCreatedEmpty: false });
    };

    req.onblocked = () => {
      if (settled) return;
      settled = true;
      resolve({ db: null, wasCreatedEmpty: false });
    };
  });
}

async function readAllFromStore(db: IDBDatabase, storeName: string): Promise<any[]> {
  if (!db.objectStoreNames.contains(storeName)) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function copyMissingRowsToTargetStore(
  targetDb: IDBDatabase,
  storeName: string,
  rows: any[],
  keyField: string
): Promise<number> {
  if (!rows.length || !targetDb.objectStoreNames.contains(storeName)) return 0;
  return new Promise((resolve) => {
    let inserted = 0;
    try {
      const tx = targetDb.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const row of rows) {
        if (!row || typeof row !== 'object' || row[keyField] === undefined || row[keyField] === null) continue;
        const safeRow = cloneSafeForIDB(row);
        const checkReq = store.get(safeRow[keyField]);
        checkReq.onsuccess = () => {
          if (!checkReq.result) {
            store.put(safeRow);
            inserted += 1;
          }
        };
      }
      tx.oncomplete = () => resolve(inserted);
      tx.onerror = () => resolve(inserted);
      tx.onabort = () => resolve(inserted);
    } catch {
      resolve(inserted);
    }
  });
}

/**
 * Non-destructive one-time migration from legacy `PurchaseMasterIDB` into the
 * app-name-tied `ZenterPrimeIDB` database so offline users updating from older
 * versions keep 100% of their cached records, workspaces, sync queue, and sessions.
 */
async function migrateFromLegacyNamedDBIfNeeded(targetDb: IDBDatabase): Promise<void> {
  const migrationFlagKey = `migrated_from_${LEGACY_DB_NAME}`;
  try {
    const alreadyDone = await getMetaRaw(targetDb, migrationFlagKey);
    if (alreadyDone === true) return;

    const { db: legacyDb } = await openLegacyDatabaseIfExists();
    if (!legacyDb) {
      await setMetaRaw(targetDb, migrationFlagKey, true);
      return;
    }

    let totalCopied = 0;
    try {
      const directStores: Array<{ name: string; keyField: string; transform?: (r: any) => any }> = [
        { name: 'records', keyField: 'localKey' },
        { name: 'workspace_cache', keyField: 'id' },
        { name: 'sync_queue', keyField: 'id', transform: (r) => normalizeQueueEntry(r) },
        { name: 'sync_metadata', keyField: 'key' },
        { name: 'app_settings', keyField: 'key' },
        { name: 'session_metadata', keyField: 'userId' },
        { name: 'meta', keyField: 'key' }
      ];

      for (const spec of directStores) {
        const legacyRows = await readAllFromStore(legacyDb, spec.name);
        if (legacyRows.length > 0) {
          const prepared = spec.transform
            ? legacyRows.filter((r) => r && typeof r === 'object').map(spec.transform)
            : legacyRows;
          totalCopied += await copyMissingRowsToTargetStore(targetDb, spec.name, prepared, spec.keyField);
        }
      }

      // Also migrate legacy v4 per-table business stores if present in legacy DB
      const legacyEnvelopes: StoredRecordEnvelope[] = [];
      for (const table of BUSINESS_TABLES) {
        if (!legacyDb.objectStoreNames.contains(table)) continue;
        const rows = await readAllFromStore(legacyDb, table);
        for (const row of rows) {
          if (row && typeof row === 'object' && row.id) {
            legacyEnvelopes.push(
              normalizeToEnvelope(table, row, {
                syncState: 'synced',
                remoteSyncedAt: row.created_at || new Date().toISOString()
              })
            );
          }
        }
      }

      if (legacyEnvelopes.length > 0) {
        totalCopied += await copyMissingRowsToTargetStore(targetDb, 'records', legacyEnvelopes, 'localKey');
      }
    } finally {
      try {
        legacyDb.close();
      } catch {}
    }

    await setMetaRaw(targetDb, migrationFlagKey, true);
    if (totalCopied > 0) {
      console.log(`[IndexedDB] Preserved ${totalCopied} offline item(s) from ${LEGACY_DB_NAME} into ${DB_NAME}.`);
    }
  } catch (err) {
    console.warn(`[IndexedDB] Legacy database migration note (${LEGACY_DB_NAME} -> ${DB_NAME}):`, err);
  }
}

export async function initIndexedDB(): Promise<Record<string, any[]>> {
  if (isInitialized) return idbMemoryCache;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      requestPersistentBrowserStorage();
      const db = await openDB();
      await migrateFromLegacyNamedDBIfNeeded(db);
      await migrateLegacyV4StoresIfNeeded(db);

      const allEnvelopes = await new Promise<StoredRecordEnvelope[]>((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const req = tx.objectStore('records').getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });

      // Purge any legacy ghost envelopes created by prior partial selects (rows in workspace-scoped
      // tables that were cached without a company_id and have no pending local changes).
      const corruptedGhostKeys: string[] = [];

      // Merge rather than clear() so any concurrent local write that raced with startup hydration is preserved.
      for (const env of allEnvelopes) {
        if (!env || !env.localKey) continue;
        if (
          WORKSPACE_SCOPED_TABLES.has(env.table) &&
          env.syncState === 'synced' &&
          env.workspaceId === GLOBAL_WORKSPACE_ID &&
          !env.data?.company_id
        ) {
          corruptedGhostKeys.push(env.localKey);
          continue;
        }

        const inMem = idbRecordEnvelopeCache.get(env.localKey);
        if (!inMem) {
          idbRecordEnvelopeCache.set(env.localKey, env);
        } else if (inMem.syncState === 'synced' && env.syncState !== 'synced') {
          idbRecordEnvelopeCache.set(env.localKey, env);
        } else if (
          inMem.syncState === env.syncState &&
          env.localModifiedAt &&
          (!inMem.localModifiedAt || env.localModifiedAt > inMem.localModifiedAt)
        ) {
          idbRecordEnvelopeCache.set(env.localKey, env);
        }
      }

      if (corruptedGhostKeys.length > 0) {
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('records', 'readwrite');
            const store = tx.objectStore('records');
            corruptedGhostKeys.forEach((k) => store.delete(k));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          console.log(`[IndexedDB] Cleaned up ${corruptedGhostKeys.length} legacy incomplete cache row(s).`);
        } catch (cleanErr) {
          console.warn('[IndexedDB] Ghost cleanup warning:', cleanErr);
        }
      }

      rebuildAllTableMemoryCaches();

      // Also hydrate sync_queue into idbMemoryCache['sync_queue'] for legacy readers
      const queueRows = await getAllSyncQueueEntries();
      idbMemoryCache['sync_queue'] = queueRows;

      isInitialized = true;
      console.log(
        `[IndexedDB] Initialized v5 offline store (${idbRecordEnvelopeCache.size} cached records, ${queueRows.length} queued sync transactions).`
      );
    } catch (err) {
      console.warn('[IndexedDB] Fallback to in-memory cache (DB preserved, not cleared):', err);
      BUSINESS_TABLES.forEach((store) => {
        if (!idbMemoryCache[store]) {
          idbMemoryCache[store] = [];
        }
      });
    } finally {
      initPromise = null;
    }

    return idbMemoryCache;
  })();

  return initPromise;
}

export async function clearAllDataStoresIDB(): Promise<void> {
  idbRecordEnvelopeCache.clear();
  BUSINESS_TABLES.forEach((store) => {
    idbMemoryCache[store] = [];
  });
  idbMemoryCache['sync_queue'] = [];

  try {
    const db = await openDB();
    const storesToClear = [
      'records',
      'workspace_cache',
      'sync_queue',
      'sync_metadata',
      'session_metadata',
      ...BUSINESS_TABLES
    ].filter((store) => db.objectStoreNames.contains(store));

    if (storesToClear.length === 0) return;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storesToClear, 'readwrite');
      storesToClear.forEach((storeName) => {
        tx.objectStore(storeName).clear();
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[IndexedDB] Error clearing user-scoped data stores:', err);
  }
}

export async function ensureIDBUserScope(userId: string | null): Promise<void> {
  if (typeof window === 'undefined') return;

  try {
    const prevIdbUser = await getMetaIDB('active_idb_user_id');
    const prevLocalUser = localStorage.getItem('active_idb_user_id');
    const previousUser = prevIdbUser || prevLocalUser || null;

    if (!userId) {
      if (previousUser) {
        await clearAllDataStoresIDB();
        await deleteMetaIDB('active_idb_user_id');
      }
      localStorage.removeItem('active_idb_user_id');
      return;
    }

    if (previousUser && previousUser !== userId) {
      console.log(`[IndexedDB] Switching user scope (${previousUser} -> ${userId}); clearing previous user's local caches.`);
      await clearAllDataStoresIDB();
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith('local_db_') ||
            k === 'offline_pending_ops_queue' ||
            k.startsWith('activeCompany') ||
            k === 'device_last_verified')
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {}
      });
    }

    await setMetaIDB('active_idb_user_id', userId);
    localStorage.setItem('active_idb_user_id', userId);
  } catch (err) {
    console.warn('[IndexedDB] ensureIDBUserScope warning:', err);
  }
}

/* ========================================================================== */
/* Unified `records` Store Operations                                         */
/* ========================================================================== */

export function getRecordEnvelopeSync(table: string, id: string): StoredRecordEnvelope | null {
  return idbRecordEnvelopeCache.get(makeLocalKey(table, id)) || null;
}

export async function getRecordsByTable(table: string): Promise<StoredRecordEnvelope[]> {
  try {
    const db = await openDB();
    return await new Promise<StoredRecordEnvelope[]>((resolve, reject) => {
      const tx = db.transaction('records', 'readonly');
      const idx = tx.objectStore('records').index('by_table');
      const req = idx.getAll(IDBKeyRange.only(table));
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    const list: StoredRecordEnvelope[] = [];
    idbRecordEnvelopeCache.forEach((env) => {
      if (env.table === table) list.push(env);
    });
    return list;
  }
}

export async function getRecordsByWorkspaceAndTable(
  workspaceId: string,
  table: string
): Promise<StoredRecordEnvelope[]> {
  try {
    const db = await openDB();
    return await new Promise<StoredRecordEnvelope[]>((resolve, reject) => {
      const tx = db.transaction('records', 'readonly');
      const idx = tx.objectStore('records').index('by_workspace_table');
      const req = idx.getAll(IDBKeyRange.only([workspaceId, table]));
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    const list: StoredRecordEnvelope[] = [];
    idbRecordEnvelopeCache.forEach((env) => {
      if (env.workspaceId === workspaceId && env.table === table) list.push(env);
    });
    return list;
  }
}

export async function getPendingOrConflictedRecords(): Promise<StoredRecordEnvelope[]> {
  const result: StoredRecordEnvelope[] = [];
  idbRecordEnvelopeCache.forEach((env) => {
    if (env.syncState !== 'synced') {
      result.push(env);
    }
  });
  return result;
}

/**
 * Safely merges a remote table snapshot for a specific set of workspaces (or global) into IndexedDB `records`.
 * CRITICAL ACCOUNTING SAFEGUARD: Never overwrites or deletes local records with unsynced pending mutations or conflicts!
 */
export async function reconcileRemoteTableSnapshot(
  table: string,
  remoteRows: any[],
  scopeWorkspaceIds?: string[]
): Promise<void> {
  await initIndexedDB();
  const nowIso = new Date().toISOString();
  const remoteMap = new Map<string, any>();
  for (const row of remoteRows || []) {
    if (row && typeof row === 'object' && row.id) {
      remoteMap.set(String(row.id), row);
    }
  }

  const scopeSet = scopeWorkspaceIds && scopeWorkspaceIds.length > 0 ? new Set(scopeWorkspaceIds.map(String)) : null;
  const toPut: StoredRecordEnvelope[] = [];
  const toDeleteKeys: string[] = [];

  // 1. Check existing local records in this table
  idbRecordEnvelopeCache.forEach((existing, key) => {
    if (existing.table !== table) return;
    if (scopeSet && !scopeSet.has(existing.workspaceId)) return;

    const remoteRow = remoteMap.get(existing.localId);
    if (!remoteRow) {
      // Only remove locally if it was previously synced (never discard pending local inserts/updates/conflicts!)
      if (existing.syncState === 'synced') {
        toDeleteKeys.push(key);
      }
    }
  });

  // 2. Upsert remote rows where local record is either absent or cleanly synced
  remoteMap.forEach((remoteRow, id) => {
    const key = makeLocalKey(table, id);
    const existing = idbRecordEnvelopeCache.get(key);
    if (existing && existing.syncState !== 'synced') {
      // Preserve pending local changes; keep remote reference metadata if helpful without clobbering local edits
      return;
    }
    const env = cloneSafeForIDB(
      normalizeToEnvelope(table, remoteRow, {
        remoteId: id,
        syncState: 'synced',
        remoteSyncedAt: nowIso,
        remoteUpdatedAt: remoteRow.updated_at || remoteRow.created_at || nowIso,
        isDeleted: Boolean(remoteRow.is_deleted === true),
        localTxId: null,
        conflictRemoteData: null,
        conflictReason: null,
        conflictDetectedAt: null
      })
    );
    toPut.push(env);
  });

  // Persist atomically in IndexedDB first, then sync memory cache
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      toDeleteKeys.forEach((k) => store.delete(k));
      toPut.forEach((env) => store.put(env));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Reconcile snapshot transaction aborted'));
    });

    toDeleteKeys.forEach((k) => idbRecordEnvelopeCache.delete(k));
    toPut.forEach((env) => idbRecordEnvelopeCache.set(env.localKey, env));
    rebuildTableMemoryCache(table);
  } catch (err) {
    console.warn(`[IndexedDB] Error reconciling remote snapshot for ${table}:`, err);
  }
}

/**
 * Atomically commits a local grouped accounting transaction:
 * Writes all mutated `records` envelopes, persists the grouped `sync_queue` entry (if offline/queued),
 * and updates `sync_metadata` inside ONE single IndexedDB readwrite transaction.
 */
export async function commitLocalTransactionAtomic(params: {
  envelopesToPut: StoredRecordEnvelope[];
  keysToDelete?: string[];
  queueEntry?: SyncQueueEntry | null;
  workspaceId?: string;
}): Promise<void> {
  const { envelopesToPut, keysToDelete = [], queueEntry = null, workspaceId } = params;
  const safeEnvelopes = envelopesToPut.map((env) => cloneSafeForIDB(env));
  const safeQueueEntry = queueEntry ? cloneSafeForIDB(normalizeQueueEntry(queueEntry)) : null;
  const affectedTables = new Set<string>();

  // Persist atomically to IndexedDB first; only finalize memory cache once IDB commits cleanly
  try {
    const db = await openDB();
    const storeNames = ['records', 'sync_queue', 'sync_metadata'];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeNames, 'readwrite');
      const recStore = tx.objectStore('records');
      const qStore = tx.objectStore('sync_queue');
      const metaStore = tx.objectStore('sync_metadata');

      keysToDelete.forEach((k) => recStore.delete(k));
      safeEnvelopes.forEach((env) => {
        recStore.put(env);
        affectedTables.add(env.table);
      });

      if (safeQueueEntry) {
        qStore.put(safeQueueEntry);
      }

      if (workspaceId && workspaceId !== GLOBAL_WORKSPACE_ID) {
        const metaKey = `workspace:${workspaceId}`;
        const getReq = metaStore.get(metaKey);
        getReq.onsuccess = () => {
          const prev: SyncMetadataRecord = getReq.result || {
            key: metaKey,
            workspaceId,
            pendingCount: 0,
            conflictCount: 0,
            updatedAt: new Date().toISOString()
          };
          metaStore.put(
            cloneSafeForIDB({
              ...prev,
              pendingCount: safeQueueEntry ? (prev.pendingCount || 0) + 1 : (prev.pendingCount || 0),
              updatedAt: new Date().toISOString()
            })
          );
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } catch (err) {
    console.error('[IndexedDB] Atomic transaction commit error:', err);
    throw err;
  }

  // Update in-memory caches consistently after atomic commit
  keysToDelete.forEach((k) => {
    const prev = idbRecordEnvelopeCache.get(k);
    if (prev) affectedTables.add(prev.table);
    idbRecordEnvelopeCache.delete(k);
  });
  safeEnvelopes.forEach((env) => {
    idbRecordEnvelopeCache.set(env.localKey, env);
    affectedTables.add(env.table);
  });
  affectedTables.forEach((t) => rebuildTableMemoryCache(t));

  if (safeQueueEntry) {
    const currentQ: SyncQueueEntry[] = Array.isArray(idbMemoryCache['sync_queue'])
      ? [...idbMemoryCache['sync_queue']]
      : [];
    const idx = currentQ.findIndex((q) => q.id === safeQueueEntry.id);
    if (idx >= 0) currentQ[idx] = safeQueueEntry;
    else currentQ.push(safeQueueEntry);
    idbMemoryCache['sync_queue'] = currentQ;
  }
}

/**
 * Rolls back in-memory and persisted local record changes to a previously captured snapshot.
 */
export async function restoreRecordsSnapshot(
  snapshot: Map<string, StoredRecordEnvelope | null>
): Promise<void> {
  if (!snapshot || snapshot.size === 0) return;

  const affectedTables = new Set<string>();
  const toPut: StoredRecordEnvelope[] = [];
  const toDelete: string[] = [];

  snapshot.forEach((prevEnv, localKey) => {
    const [table] = localKey.split('::');
    if (table) affectedTables.add(table);
    if (prevEnv) {
      idbRecordEnvelopeCache.set(localKey, prevEnv);
      toPut.push(prevEnv);
    } else {
      idbRecordEnvelopeCache.delete(localKey);
      toDelete.push(localKey);
    }
  });

  affectedTables.forEach((t) => rebuildTableMemoryCache(t));

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      toDelete.forEach((k) => store.delete(k));
      toPut.forEach((env) => store.put(env));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[IndexedDB] Error restoring rollback snapshot:', err);
  }
}

export async function putRecordEnvelopes(
  envelopes: StoredRecordEnvelope[],
  options?: { throwOnError?: boolean }
): Promise<void> {
  if (!envelopes.length) return;
  const safeEnvelopes = envelopes.map((env) => cloneSafeForIDB(env));
  const affectedTables = new Set<string>();

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      safeEnvelopes.forEach((env) => store.put(env));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB putRecordEnvelopes failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB putRecordEnvelopes aborted'));
    });

    safeEnvelopes.forEach((env) => {
      idbRecordEnvelopeCache.set(env.localKey, env);
      affectedTables.add(env.table);
    });
    affectedTables.forEach((t) => rebuildTableMemoryCache(t));
  } catch (err) {
    console.error('[IndexedDB] Error putting record envelopes:', err);
    if (options?.throwOnError) {
      throw err;
    }
  }
}

export async function deleteRecordEnvelopesByKeys(
  localKeys: string[],
  options?: { throwOnError?: boolean }
): Promise<void> {
  if (!localKeys.length) return;
  const affectedTables = new Set<string>();

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      localKeys.forEach((k) => store.delete(k));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB deleteRecordEnvelopesByKeys failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB deleteRecordEnvelopesByKeys aborted'));
    });

    localKeys.forEach((k) => {
      const prev = idbRecordEnvelopeCache.get(k);
      if (prev) affectedTables.add(prev.table);
      idbRecordEnvelopeCache.delete(k);
    });
    affectedTables.forEach((t) => rebuildTableMemoryCache(t));
  } catch (err) {
    console.error('[IndexedDB] Error deleting record envelopes:', err);
    if (options?.throwOnError) {
      throw err;
    }
  }
}

/* ========================================================================== */
/* `workspace_cache` Store Operations                                         */
/* ========================================================================== */

export async function saveWorkspaceCacheEntries(entries: WorkspaceCacheEntry[]): Promise<void> {
  if (!entries.length) return;
  const safeEntries = entries.map((e) => cloneSafeForIDB(e));
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('workspace_cache', 'readwrite');
      const store = tx.objectStore('workspace_cache');
      safeEntries.forEach((entry) => store.put(entry));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('workspace_cache transaction aborted'));
    });
  } catch (err) {
    console.warn('[IndexedDB] Error saving workspace_cache:', err);
  }
}

export async function getWorkspaceCacheByUser(userId: string): Promise<WorkspaceCacheEntry[]> {
  if (!userId) return [];
  try {
    const db = await openDB();
    return await new Promise<WorkspaceCacheEntry[]>((resolve, reject) => {
      const tx = db.transaction('workspace_cache', 'readonly');
      const idx = tx.objectStore('workspace_cache').index('by_user');
      const req = idx.getAll(IDBKeyRange.only(userId));
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function getWorkspaceCacheEntry(workspaceId: string): Promise<WorkspaceCacheEntry | null> {
  if (!workspaceId) return null;
  try {
    const db = await openDB();
    return await new Promise<WorkspaceCacheEntry | null>((resolve, reject) => {
      const tx = db.transaction('workspace_cache', 'readonly');
      const req = tx.objectStore('workspace_cache').get(workspaceId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/* ========================================================================== */
/* `sync_queue` Store Operations                                              */
/* ========================================================================== */

export async function getAllSyncQueueEntries(): Promise<SyncQueueEntry[]> {
  try {
    const db = await openDB();
    const rows = await new Promise<any[]>((resolve, reject) => {
      const tx = db.transaction('sync_queue', 'readonly');
      const req = tx.objectStore('sync_queue').getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    const normalized = rows.map(normalizeQueueEntry).sort((a, b) => a.timestamp - b.timestamp);
    idbMemoryCache['sync_queue'] = normalized;
    return normalized;
  } catch {
    return Array.isArray(idbMemoryCache['sync_queue']) ? (idbMemoryCache['sync_queue'] as SyncQueueEntry[]) : [];
  }
}

export async function putSyncQueueEntry(entry: SyncQueueEntry): Promise<void> {
  const normalized = cloneSafeForIDB(normalizeQueueEntry(entry));
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').put(normalized);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB putSyncQueueEntry failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB putSyncQueueEntry aborted'));
  });

  const currentQ: SyncQueueEntry[] = Array.isArray(idbMemoryCache['sync_queue'])
    ? [...idbMemoryCache['sync_queue']]
    : [];
  const idx = currentQ.findIndex((q) => q.id === normalized.id);
  if (idx >= 0) currentQ[idx] = normalized;
  else currentQ.push(normalized);
  idbMemoryCache['sync_queue'] = currentQ;
}

export async function deleteSyncQueueEntry(id: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sync_queue', 'readwrite');
      tx.objectStore('sync_queue').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    if (Array.isArray(idbMemoryCache['sync_queue'])) {
      idbMemoryCache['sync_queue'] = idbMemoryCache['sync_queue'].filter((q: any) => String(q.id) !== String(id));
    }
  } catch (err) {
    console.warn('[IndexedDB] Error deleting sync_queue entry:', err);
  }
}

/**
 * Crash-recovery helper: resets any queue item stuck in 'SYNCING' state after an abrupt restart/crash
 * back to 'PENDING' so it can be safely retried using its idempotency key.
 */
export async function recoverInterruptedSyncEntries(): Promise<number> {
  const entries = await getAllSyncQueueEntries();
  let recovered = 0;
  for (const entry of entries) {
    if (entry.status === 'SYNCING') {
      entry.status = 'PENDING';
      entry.nextRetryAt = null;
      await putSyncQueueEntry(entry);
      recovered++;
    }
  }
  return recovered;
}

/* ========================================================================== */
/* `sync_metadata`, `app_settings`, and `session_metadata` Store Operations   */
/* ========================================================================== */

export async function getSyncMetadata(key: string): Promise<SyncMetadataRecord | null> {
  try {
    const db = await openDB();
    return await new Promise<SyncMetadataRecord | null>((resolve, reject) => {
      const tx = db.transaction('sync_metadata', 'readonly');
      const req = tx.objectStore('sync_metadata').get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function updateSyncMetadata(
  key: string,
  patch: Partial<Omit<SyncMetadataRecord, 'key'>>
): Promise<SyncMetadataRecord> {
  const existing = (await getSyncMetadata(key)) || { key, updatedAt: new Date().toISOString() };
  const merged: SyncMetadataRecord = {
    ...existing,
    ...patch,
    key,
    updatedAt: new Date().toISOString()
  };

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sync_metadata', 'readwrite');
      tx.objectStore('sync_metadata').put(merged);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn(`[IndexedDB] Error updating sync_metadata(${key}):`, err);
  }
  return merged;
}

export async function getAppSettingIDB(key: string): Promise<any> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('app_settings', 'readonly');
      const req = tx.objectStore('app_settings').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function setAppSettingIDB(key: string, value: any): Promise<void> {
  const record: AppSettingRecord = { key, value, updatedAt: new Date().toISOString() };
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('app_settings', 'readwrite');
      tx.objectStore('app_settings').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn(`[IndexedDB] Error setting app_settings(${key}):`, err);
  }
}

export async function saveSessionMetadataIDB(meta: SessionMetadataRecord): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('session_metadata', 'readwrite');
      tx.objectStore('session_metadata').put({
        ...meta,
        updatedAt: new Date().toISOString()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[IndexedDB] Error saving session_metadata:', err);
  }
}

export async function getSessionMetadataIDB(userId: string): Promise<SessionMetadataRecord | null> {
  if (!userId) return null;
  try {
    const db = await openDB();
    return await new Promise<SessionMetadataRecord | null>((resolve, reject) => {
      const tx = db.transaction('session_metadata', 'readonly');
      const req = tx.objectStore('session_metadata').get(userId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearSessionMetadataIDB(userId?: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('session_metadata', 'readwrite');
      const store = tx.objectStore('session_metadata');
      if (userId) store.delete(userId);
      else store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[IndexedDB] Error clearing session_metadata:', err);
  }
}

/* ========================================================================== */
/* Backwards-Compatible Legacy API (Routes seamlessly through `records`)      */
/* ========================================================================== */

export async function getAllFromIDB(storeName: IDBStoreName): Promise<any[]> {
  if (storeName === 'sync_queue') {
    return await getAllSyncQueueEntries();
  }
  const envelopes = await getRecordsByTable(storeName);
  const rows = envelopes.filter((e) => e.syncState !== 'pending_delete').map((e) => e.data);
  idbMemoryCache[storeName] = rows;
  return rows;
}

export async function saveAllToIDB(storeName: IDBStoreName, items: any[]): Promise<void> {
  if (storeName === 'sync_queue') {
    const normalized = (items || []).map(normalizeQueueEntry);
    idbMemoryCache['sync_queue'] = normalized;
    try {
      const db = await openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('sync_queue', 'readwrite');
        const store = tx.objectStore('sync_queue');
        store.clear();
        normalized.forEach((item) => store.put(item));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {
      console.warn('[IndexedDB] Error saving sync_queue:', err);
    }
    return;
  }

  // Safely reconcile without ever wiping pending local offline mutations or conflicts
  await reconcileRemoteTableSnapshot(storeName, items || []);
}

export async function upsertToIDB(
  storeName: IDBStoreName,
  itemOrItems: any | any[],
  syncStateOverride?: RecordSyncState,
  options?: { partialSelect?: boolean; throwOnError?: boolean }
): Promise<void> {
  const newItems = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems];
  if (!newItems.length) return;

  if (storeName === 'sync_queue') {
    for (const item of newItems) {
      if (item && typeof item === 'object') {
        await putSyncQueueEntry(normalizeQueueEntry(item));
      }
    }
    return;
  }

  const nowIso = new Date().toISOString();
  const envelopes: StoredRecordEnvelope[] = [];
  const isWorkspaceScoped = WORKSPACE_SCOPED_TABLES.has(storeName);

  for (const rawItem of newItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    // Never invent synthetic UUIDs for partial read results lacking `id` (prevents ghost records)
    if (!rawItem.id) continue;

    const itemId = String(rawItem.id);
    const existing = idbRecordEnvelopeCache.get(makeLocalKey(storeName, itemId));

    // When caching an online read result (`syncStateOverride` undefined), never clobber an unsynced local mutation
    if (!syncStateOverride && existing && existing.syncState !== 'synced') {
      continue;
    }

    // For partial column selects (e.g. `select('id, name')`), only enrich an already-cached full record;
    // never insert an incomplete new envelope missing `company_id` or `is_deleted`.
    if (options?.partialSelect && !existing) {
      continue;
    }

    const mergedData = existing ? { ...existing.data, ...rawItem, id: itemId } : { ...rawItem, id: itemId };

    // Never insert workspace-scoped rows without `company_id`
    if (isWorkspaceScoped && !mergedData.company_id) {
      continue;
    }

    envelopes.push(
      normalizeToEnvelope(storeName, mergedData, {
        remoteId: itemId,
        syncState: syncStateOverride || 'synced',
        remoteSyncedAt: syncStateOverride && syncStateOverride !== 'synced' ? existing?.remoteSyncedAt ?? null : nowIso,
        isDeleted: Boolean(mergedData.is_deleted === true)
      })
    );
  }

  if (envelopes.length > 0) {
    await putRecordEnvelopes(envelopes, { throwOnError: options?.throwOnError });
  }
}

export async function deleteFromIDB(storeName: IDBStoreName, id: string): Promise<void> {
  if (storeName === 'sync_queue') {
    await deleteSyncQueueEntry(id);
    return;
  }
  await deleteRecordEnvelopesByKeys([makeLocalKey(storeName, id)]);
}

export async function setMetaIDB(key: string, value: any): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn(`[IndexedDB] Error setting meta ${key}:`, err);
  }
}

export async function getMetaIDB(key: string): Promise<any> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('meta', 'readonly');
      const req = tx.objectStore('meta').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn(`[IndexedDB] Error getting meta ${key}:`, err);
    return null;
  }
}

export async function deleteMetaIDB(key: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn(`[IndexedDB] Error deleting meta ${key}:`, err);
  }
}
