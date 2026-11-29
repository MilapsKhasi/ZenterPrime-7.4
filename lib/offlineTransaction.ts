import {
  StoredRecordEnvelope,
  QueuedMutationOp,
  SyncQueueEntry,
  makeLocalKey,
  extractWorkspaceId,
  idbRecordEnvelopeCache,
  idbMemoryCache,
  commitLocalTransactionAtomic,
  restoreRecordsSnapshot,
  putRecordEnvelopes,
  deleteRecordEnvelopesByKeys
} from './idb';

/**
 * Generates an RFC-4122 v4 UUID suitable for PostgreSQL `uuid` primary keys.
 * Never generates non-UUID prefixes like `loc_...`.
 */
export function generateUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {}

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface AccountingTransactionOptions {
  operationType: string;
  workspaceId?: string | null;
  userId?: string | null;
}

export interface ActiveTransactionContext {
  txId: string;
  idempotencyKey: string;
  operationType: string;
  workspaceId: string;
  userId?: string;
  startedAt: string;
  depth: number;
  wentOffline: boolean;
  rollbackSnapshot: Map<string, StoredRecordEnvelope | null>;
  stagedEnvelopes: Map<string, StoredRecordEnvelope>;
  stagedDeletes: Set<string>;
  queuedOps: QueuedMutationOp[];
}

let activeTransaction: ActiveTransactionContext | null = null;

function resolveCurrentWorkspaceId(explicit?: string | null): string {
  if (explicit) return String(explicit);
  if (typeof window !== 'undefined') {
    const active = localStorage.getItem('activeCompanyId');
    if (active) return active;
  }
  return '__global__';
}

function resolveCurrentUserId(explicit?: string | null): string | undefined {
  if (explicit) return String(explicit);
  if (typeof window !== 'undefined') {
    const active = localStorage.getItem('active_idb_user_id');
    if (active) return active;
    try {
      const raw = localStorage.getItem('local_session_user');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.id) return String(parsed.id);
      }
    } catch {}
  }
  return undefined;
}

function rebuildTableMemoryCacheLocal(table: string): void {
  const rows: any[] = [];
  idbRecordEnvelopeCache.forEach((env) => {
    if (env.table === table && env.syncState !== 'pending_delete') {
      rows.push(env.data);
    }
  });
  idbMemoryCache[table] = rows;
}

export function getActiveTransaction(): ActiveTransactionContext | null {
  return activeTransaction;
}

export function markTransactionOffline(): void {
  if (activeTransaction) {
    activeTransaction.wentOffline = true;
  }
}

/**
 * Stages a record mutation inside the currently active accounting transaction.
 * Captures a pre-mutation rollback snapshot and immediately updates in-memory caches
 * so subsequent steps in the same transaction observe consistent state.
 */
export function stageTransactionMutation(params: {
  table: string;
  op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
  recordId: string;
  payload?: Record<string, any>;
  isOffline: boolean;
  workspaceId?: string | null;
}): void {
  const ctx = activeTransaction;
  if (!ctx) return;

  const { table, op, recordId, payload, isOffline } = params;
  const localKey = makeLocalKey(table, recordId);
  const existing = idbRecordEnvelopeCache.get(localKey) || null;

  // Capture exact pre-transaction state once per touched key for full rollback on error
  if (!ctx.rollbackSnapshot.has(localKey)) {
    ctx.rollbackSnapshot.set(
      localKey,
      existing ? { ...existing, data: { ...existing.data } } : null
    );
  }

  const nowIso = new Date().toISOString();
  const effectiveWorkspaceId =
    params.workspaceId ||
    extractWorkspaceId(table, payload || existing?.data) ||
    ctx.workspaceId;

  if (ctx.workspaceId === '__global__' && effectiveWorkspaceId !== '__global__') {
    ctx.workspaceId = effectiveWorkspaceId;
  }

  if (isOffline) {
    ctx.wentOffline = true;
  }

  if (op === 'DELETE') {
    if (isOffline) {
      const wasUnsyncedInsert = existing?.syncState === 'pending_insert';
      if (wasUnsyncedInsert) {
        idbRecordEnvelopeCache.delete(localKey);
        ctx.stagedEnvelopes.delete(localKey);
        ctx.stagedDeletes.add(localKey);
      } else {
        const deletedEnv: StoredRecordEnvelope = {
          localKey,
          localId: recordId,
          remoteId: existing?.remoteId ?? recordId,
          table,
          workspaceId: effectiveWorkspaceId,
          data: existing ? { ...existing.data, is_deleted: true } : { id: recordId, is_deleted: true },
          localModifiedAt: nowIso,
          remoteSyncedAt: existing?.remoteSyncedAt ?? null,
          remoteUpdatedAt: existing?.remoteUpdatedAt ?? null,
          syncState: 'pending_delete',
          isDeleted: true,
          localTxId: ctx.txId
        };
        idbRecordEnvelopeCache.set(localKey, deletedEnv);
        ctx.stagedEnvelopes.set(localKey, deletedEnv);
        ctx.stagedDeletes.delete(localKey);
      }

      ctx.queuedOps.push({
        table,
        op: 'DELETE',
        recordId,
        previousData: existing?.data ? { ...existing.data } : null,
        baseRemoteSyncedAt: existing?.remoteSyncedAt ?? null,
        workspaceId: effectiveWorkspaceId
      });
    } else {
      idbRecordEnvelopeCache.delete(localKey);
      ctx.stagedEnvelopes.delete(localKey);
      ctx.stagedDeletes.add(localKey);
    }

    rebuildTableMemoryCacheLocal(table);
    return;
  }

  // INSERT / UPDATE / UPSERT
  const mergedData: Record<string, any> =
    op === 'UPDATE' && existing
      ? { ...existing.data, ...(payload || {}), id: recordId }
      : { ...(existing?.data || {}), ...(payload || {}), id: recordId };

  let nextSyncState: StoredRecordEnvelope['syncState'] = 'synced';
  if (isOffline) {
    if (op === 'INSERT' || existing?.syncState === 'pending_insert') {
      nextSyncState = 'pending_insert';
    } else {
      nextSyncState = 'pending_update';
    }
  }

  const envelope: StoredRecordEnvelope = {
    localKey,
    localId: recordId,
    remoteId: isOffline ? (existing?.remoteId ?? recordId) : recordId,
    table,
    workspaceId: effectiveWorkspaceId,
    data: mergedData,
    localModifiedAt: nowIso,
    remoteSyncedAt: isOffline ? (existing?.remoteSyncedAt ?? null) : nowIso,
    remoteUpdatedAt: isOffline
      ? (existing?.remoteUpdatedAt ?? null)
      : (mergedData.updated_at || mergedData.created_at || nowIso),
    syncState: nextSyncState,
    isDeleted: Boolean(mergedData.is_deleted === true),
    localTxId: isOffline ? ctx.txId : null,
    conflictRemoteData: null,
    conflictReason: null,
    conflictDetectedAt: null
  };

  idbRecordEnvelopeCache.set(localKey, envelope);
  ctx.stagedEnvelopes.set(localKey, envelope);
  ctx.stagedDeletes.delete(localKey);
  rebuildTableMemoryCacheLocal(table);

  if (isOffline) {
    ctx.queuedOps.push({
      table,
      op,
      recordId,
      payload: { ...mergedData },
      previousData: existing?.data ? { ...existing.data } : null,
      baseRemoteSyncedAt: existing?.remoteSyncedAt ?? null,
      workspaceId: effectiveWorkspaceId
    });
  }
}

/**
 * Collapses redundant mutations targeting the same `(table, recordId)` inside the same logical
 * transaction while strictly preserving cross-table ordering.
 */
function collapseTransactionOps(ops: QueuedMutationOp[]): QueuedMutationOp[] {
  const result: QueuedMutationOp[] = [];
  const indexByKey = new Map<string, number>();

  for (const op of ops) {
    const key = makeLocalKey(op.table, op.recordId);
    const prevIdx = indexByKey.get(key);

    if (prevIdx === undefined) {
      indexByKey.set(key, result.length);
      result.push({
        ...op,
        payload: op.payload ? { ...op.payload } : undefined
      });
      continue;
    }

    const prev = result[prevIdx];
    if (op.op === 'DELETE') {
      if (prev.op === 'INSERT') {
        // Created and deleted within the exact same transaction: cancel out
        result[prevIdx] = { ...prev, table: '__noop__' };
      } else {
        result[prevIdx] = {
          ...op,
          previousData: prev.previousData,
          baseRemoteSyncedAt: prev.baseRemoteSyncedAt
        };
      }
      continue;
    }

    // Subsequent INSERT/UPDATE/UPSERT on same record
    const mergedPayload = {
      ...(prev.payload || {}),
      ...(op.payload || {}),
      id: op.recordId
    };
    result[prevIdx] = {
      ...prev,
      op: prev.op === 'INSERT' ? 'INSERT' : op.op === 'UPDATE' ? 'UPDATE' : 'UPSERT',
      payload: mergedPayload
    };
  }

  return result.filter((o) => o.table !== '__noop__');
}

/**
 * Runs a multi-table accounting workflow inside a coordinated local transaction.
 *
 * Guarantees:
 * - Nested calls share the outer transaction seamlessly.
 * - If any step throws an error, all staged local record changes are rolled back atomically
 *   and zero partial queue entries are created.
 * - When executed offline (or on network fallback), all mutated records and ONE grouped
 *   `sync_queue` transaction entry are persisted together inside a single IndexedDB readwrite tx.
 * - When executed online, mirrored `records` envelopes are persisted cleanly with no queue entry.
 */
export async function runAccountingTransaction<T>(
  options: AccountingTransactionOptions,
  fn: () => Promise<T>
): Promise<T> {
  // Re-entrant nested transaction support
  if (activeTransaction) {
    activeTransaction.depth += 1;
    try {
      return await fn();
    } finally {
      if (activeTransaction) {
        activeTransaction.depth -= 1;
      }
    }
  }

  const txId = generateUuid();
  const idempotencyKey = `tx_${txId}`;
  const ctx: ActiveTransactionContext = {
    txId,
    idempotencyKey,
    operationType: options.operationType,
    workspaceId: resolveCurrentWorkspaceId(options.workspaceId),
    userId: resolveCurrentUserId(options.userId),
    startedAt: new Date().toISOString(),
    depth: 1,
    wentOffline: false,
    rollbackSnapshot: new Map(),
    stagedEnvelopes: new Map(),
    stagedDeletes: new Set(),
    queuedOps: []
  };

  activeTransaction = ctx;

  try {
    const result = await fn();

    // Commit phase
    const envelopesToPut = Array.from(ctx.stagedEnvelopes.values());
    const keysToDelete = Array.from(ctx.stagedDeletes.values());
    const collapsedOps = collapseTransactionOps(ctx.queuedOps);

    if (ctx.wentOffline && collapsedOps.length > 0) {
      const now = Date.now();
      const singleOp = collapsedOps.length === 1 ? collapsedOps[0] : null;
      const queueEntry: SyncQueueEntry = {
        id: ctx.txId,
        txId: ctx.txId,
        idempotencyKey: ctx.idempotencyKey,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        operationType: ctx.operationType,
        operations: collapsedOps,
        table: singleOp?.table,
        op: singleOp?.op,
        recordId: singleOp?.recordId,
        payload: singleOp?.payload,
        company_id: ctx.workspaceId !== '__global__' ? ctx.workspaceId : undefined,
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
        envelopesToPut,
        keysToDelete,
        queueEntry,
        workspaceId: ctx.workspaceId
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('offlineSyncUpdated', {
            detail: {
              type: 'queued',
              txId: ctx.txId,
              operationType: ctx.operationType,
              workspaceId: ctx.workspaceId,
              operationsCount: collapsedOps.length
            }
          })
        );
      }
    } else if (envelopesToPut.length > 0 || keysToDelete.length > 0) {
      // Online execution completed cleanly — mirror into IndexedDB `records` without queuing
      if (envelopesToPut.length > 0) {
        await putRecordEnvelopes(envelopesToPut);
      }
      if (keysToDelete.length > 0) {
        await deleteRecordEnvelopesByKeys(keysToDelete);
      }
    }

    return result;
  } catch (err) {
    // Atomic local rollback on any error inside the transaction
    try {
      await restoreRecordsSnapshot(ctx.rollbackSnapshot);
    } catch (rollbackErr) {
      console.warn('[OfflineTransaction] Rollback warning:', rollbackErr);
    }
    throw err;
  } finally {
    activeTransaction = null;
  }
}
