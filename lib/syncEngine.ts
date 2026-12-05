import { realSupabase, isRefreshTokenError, handleRefreshTokenError, isNetworkError, isEffectivelyOffline } from './supabase';
import {
  initIndexedDB,
  idbRecordEnvelopeCache,
  makeLocalKey,
  extractWorkspaceId,
  getAllSyncQueueEntries,
  putSyncQueueEntry,
  deleteSyncQueueEntry,
  recoverInterruptedSyncEntries,
  putRecordEnvelopes,
  deleteRecordEnvelopesByKeys,
  getSyncMetadata,
  updateSyncMetadata,
  normalizeQueueEntry,
  StoredRecordEnvelope,
  SyncQueueEntry,
  QueuedMutationOp
} from './idb';
import { generateUuid } from './offlineTransaction';
import { getActiveRuntimeLicense, isEntitlementAuthorized } from './licensing';

export type PendingSyncOp = SyncQueueEntry;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(val: unknown): boolean {
  return typeof val === 'string' && UUID_REGEX.test(val);
}

const TRANSIENT_UI_FIELDS = new Set([
  'ghostColumns',
  'displayDate',
  'outstanding',
  '__localOnly'
]);

// Fields that should only be stripped on tables where they are synthetic UI fields
const TABLE_SPECIFIC_STRIP_FIELDS: Record<string, string[]> = {
  sales_invoices: ['type'],
  purchase_bills: ['type']
};

function sanitizePayloadForRemote(table: string, payload: Record<string, any> | undefined): Record<string, any> {
  if (!payload || typeof payload !== 'object') return {};
  const clean: Record<string, any> = {};
  const tableStrips = new Set(TABLE_SPECIFIC_STRIP_FIELDS[table] || []);
  for (const [key, value] of Object.entries(payload)) {
    if (TRANSIENT_UI_FIELDS.has(key) || tableStrips.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

function computeBackoffMs(retryCount: number): number {
  const step = Math.max(0, retryCount - 1);
  const base = 2000 * Math.pow(2, Math.min(step, 8));
  return Math.min(300_000, base); // 2s, 4s, 8s, 16s, ..., max 5m
}

function isMissingRpcError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    msg.includes('apply_offline_transaction') && msg.includes('does not exist')
  );
}

function normalizeComparableValue(val: any): any {
  if (val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val.trim())) {
    return Number(val.trim());
  }
  if (Array.isArray(val)) return val.map(normalizeComparableValue);
  if (val && typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(val).sort()) {
      out[k] = normalizeComparableValue(val[k]);
    }
    return out;
  }
  return val;
}

/**
 * Checks whether a remote record diverged from the local baseline snapshot while the app was offline.
 * Returns a conflict reason string if conflicted, or null if safe to apply.
 */
function detectRecordConflict(
  op: QueuedMutationOp & { forceOverwrite?: boolean },
  remoteRow: Record<string, any> | null
): { reason: 'remote_deleted' | 'remote_modified' } | null {
  if (op.forceOverwrite) return null;

  // Remote row physically deleted while local update pending
  if (op.op === 'UPDATE' && !remoteRow && op.baseRemoteSyncedAt) {
    return { reason: 'remote_deleted' };
  }

  if (!remoteRow) return null;

  const localPayload = op.payload || {};

  // Remote row soft-deleted while local edit attempts active update
  if (remoteRow.is_deleted === true && localPayload.is_deleted !== true && op.baseRemoteSyncedAt) {
    return { reason: 'remote_deleted' };
  }

  // Timestamp-based optimistic concurrency check if table has updated_at
  if (op.baseRemoteSyncedAt && remoteRow.updated_at) {
    const remoteTs = Date.parse(String(remoteRow.updated_at));
    const baseTs = Date.parse(String(op.baseRemoteSyncedAt));
    if (!Number.isNaN(remoteTs) && !Number.isNaN(baseTs) && remoteTs > baseTs) {
      return { reason: 'remote_modified' };
    }
  }

  // Field-level baseline comparison for tables without updated_at
  if (op.op === 'UPDATE' && op.previousData && op.baseRemoteSyncedAt) {
    const keysToCheck = [
      'grand_total',
      'total_without_gst',
      'total_gst',
      'status',
      'is_deleted',
      'balance',
      'in_stock',
      'income_total',
      'expense_total',
      'name',
      'invoice_number',
      'bill_number'
    ];
    for (const k of keysToCheck) {
      if (k in op.previousData && k in remoteRow) {
        const prevNorm = JSON.stringify(normalizeComparableValue(op.previousData[k]));
        const remoteNorm = JSON.stringify(normalizeComparableValue(remoteRow[k]));
        if (prevNorm !== remoteNorm) {
          return { reason: 'remote_modified' };
        }
      }
    }
  }

  return null;
}

export async function getPendingSyncQueue(): Promise<SyncQueueEntry[]> {
  await initIndexedDB();
  return await getAllSyncQueueEntries();
}

export async function savePendingSyncQueue(queue: SyncQueueEntry[]): Promise<void> {
  for (const item of queue) {
    await putSyncQueueEntry(normalizeQueueEntry(item));
  }
}

export async function removeQueueItem(id: string): Promise<void> {
  await deleteSyncQueueEntry(id);
}

/**
 * Enqueues a standalone single-record offline mutation (backwards-compatible API).
 * Multi-table accounting workflows should use `runAccountingTransaction(...)` which
 * commits records and a single grouped queue entry atomically.
 */
export async function enqueueOfflineOp(params: {
  table: string;
  op: 'INSERT' | 'UPDATE' | 'UPSERT' | 'DELETE';
  recordId: string;
  payload?: any;
  company_id?: string;
  userId?: string;
  previousData?: Record<string, any> | null;
  baseRemoteSyncedAt?: string | null;
}): Promise<void> {
  if (!params.table || !params.recordId) return;

  await initIndexedDB();
  const queue = await getAllSyncQueueEntries();

  // Only coalesce with another single-op PENDING entry (never mutate a grouped multi-op transaction or CONFLICT entry)
  const existing = queue.find(
    (q) =>
      q.status === 'PENDING' &&
      q.operations.length === 1 &&
      q.operations[0].table === params.table &&
      String(q.operations[0].recordId) === String(params.recordId)
  );

  const cid =
    params.company_id ||
    params.payload?.company_id ||
    (params.table === 'companies' ? params.recordId : undefined) ||
    (typeof window !== 'undefined' ? localStorage.getItem('activeCompanyId') || undefined : undefined);

  const uid =
    params.userId ||
    params.payload?.created_by ||
    params.payload?.user_id ||
    (typeof window !== 'undefined' ? localStorage.getItem('active_idb_user_id') || undefined : undefined);

  const existingEnv = idbRecordEnvelopeCache.get(makeLocalKey(params.table, params.recordId));
  const baseRemoteSyncedAt =
    params.baseRemoteSyncedAt !== undefined
      ? params.baseRemoteSyncedAt
      : (existingEnv?.remoteSyncedAt ?? null);

  if (params.op === 'DELETE') {
    if (existing) {
      if (existing.operations[0].op === 'INSERT') {
        await deleteSyncQueueEntry(existing.id);
        return;
      }
      existing.operations = [
        {
          table: params.table,
          op: 'DELETE',
          recordId: params.recordId,
          previousData: existing.operations[0].previousData ?? params.previousData ?? null,
          baseRemoteSyncedAt: existing.operations[0].baseRemoteSyncedAt ?? baseRemoteSyncedAt,
          workspaceId: cid || existing.workspaceId
        }
      ];
      existing.op = 'DELETE';
      delete existing.payload;
      existing.timestamp = Date.now();
      existing.status = 'PENDING';
      existing.nextRetryAt = null;
      await putSyncQueueEntry(existing);
      return;
    }

    const txId = generateUuid();
    const now = Date.now();
    const newEntry: SyncQueueEntry = {
      id: txId,
      txId,
      idempotencyKey: `tx_${txId}`,
      workspaceId: cid || '__global__',
      userId: uid,
      operationType: `${params.table}_delete`,
      operations: [
        {
          table: params.table,
          op: 'DELETE',
          recordId: params.recordId,
          previousData: params.previousData ?? existingEnv?.data ?? null,
          baseRemoteSyncedAt,
          workspaceId: cid || '__global__'
        }
      ],
      table: params.table,
      op: 'DELETE',
      recordId: params.recordId,
      company_id: cid,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      retryCount: 0,
      status: 'PENDING',
      lastAttemptAt: null,
      nextRetryAt: null,
      lastError: null,
      conflictDetails: null
    };
    await putSyncQueueEntry(newEntry);
    return;
  }

  const payloadToSave = { ...(params.payload || {}), id: params.recordId };
  if (cid && params.table !== 'companies' && params.table !== 'profiles' && params.table !== 'users') {
    payloadToSave.company_id = cid;
  }

  if (existing) {
    const prevOp = existing.operations[0];
    const mergedPayload = { ...(prevOp.payload || {}), ...payloadToSave };
    const nextOpType = prevOp.op === 'INSERT' ? 'INSERT' : params.op;
    existing.operations = [
      {
        ...prevOp,
        op: nextOpType,
        payload: mergedPayload
      }
    ];
    existing.op = nextOpType;
    existing.payload = mergedPayload;
    existing.timestamp = Date.now();
    existing.status = 'PENDING';
    existing.nextRetryAt = null;
    await putSyncQueueEntry(existing);
    return;
  }

  const txId = generateUuid();
  const now = Date.now();
  const newEntry: SyncQueueEntry = {
    id: txId,
    txId,
    idempotencyKey: `tx_${txId}`,
    workspaceId: cid || '__global__',
    userId: uid,
    operationType: `${params.table}_${params.op.toLowerCase()}`,
    operations: [
      {
        table: params.table,
        op: params.op,
        recordId: params.recordId,
        payload: payloadToSave,
        previousData: params.previousData ?? existingEnv?.data ?? null,
        baseRemoteSyncedAt,
        workspaceId: cid || '__global__'
      }
    ],
    table: params.table,
    op: params.op,
    recordId: params.recordId,
    payload: payloadToSave,
    company_id: cid,
    timestamp: now,
    createdAt: new Date(now).toISOString(),
    retryCount: 0,
    status: 'PENDING',
    lastAttemptAt: null,
    nextRetryAt: null,
    lastError: null,
    conflictDetails: null
  };
  await putSyncQueueEntry(newEntry);
}

async function markEntryConflict(
  entry: SyncQueueEntry,
  conflict: {
    table: string;
    recordId: string;
    reason: string;
    remoteData?: Record<string, any> | null;
    localData?: Record<string, any> | null;
  }
): Promise<void> {
  const detectedAt = new Date().toISOString();
  entry.status = 'CONFLICT';
  entry.lastError = `Sync conflict (${conflict.reason}) on ${conflict.table}`;
  entry.conflictDetails = {
    table: conflict.table,
    recordId: conflict.recordId,
    reason: conflict.reason,
    remoteData: conflict.remoteData ?? null,
    localData: conflict.localData ?? null,
    detectedAt
  };
  await putSyncQueueEntry(entry);

  // Mark the affected local record envelope as conflicted without losing local data
  const localKey = makeLocalKey(conflict.table, conflict.recordId);
  const existingEnv = idbRecordEnvelopeCache.get(localKey);
  if (existingEnv) {
    await putRecordEnvelopes([
      {
        ...existingEnv,
        syncState: 'conflict',
        conflictRemoteData: conflict.remoteData ?? null,
        conflictReason: conflict.reason,
        conflictDetectedAt: detectedAt
      }
    ]);
  }
}

async function reconcileAppliedEntry(
  entry: SyncQueueEntry,
  serverRowsByKey: Map<string, Record<string, any>>
): Promise<void> {
  const nowIso = new Date().toISOString();
  const envelopesToUpdate: StoredRecordEnvelope[] = [];
  const keysToDelete: string[] = [];

  for (const op of entry.operations) {
    const localKey = makeLocalKey(op.table, op.recordId);
    if (op.op === 'DELETE') {
      keysToDelete.push(localKey);
      continue;
    }

    const existing = idbRecordEnvelopeCache.get(localKey);
    const serverRow = serverRowsByKey.get(localKey) || op.payload || existing?.data;
    if (!serverRow) continue;

    const mergedData: Record<string, any> = { ...(existing?.data || {}), ...serverRow, id: op.recordId };
    envelopesToUpdate.push({
      localKey,
      localId: op.recordId,
      remoteId: op.recordId,
      table: op.table,
      workspaceId: extractWorkspaceId(op.table, mergedData),
      data: mergedData,
      localModifiedAt: existing?.localModifiedAt || nowIso,
      remoteSyncedAt: nowIso,
      remoteUpdatedAt: mergedData.updated_at || mergedData.created_at || nowIso,
      syncState: 'synced',
      isDeleted: Boolean(mergedData.is_deleted === true),
      localTxId: null,
      conflictRemoteData: null,
      conflictReason: null,
      conflictDetectedAt: null
    });
  }

  if (keysToDelete.length > 0) {
    await deleteRecordEnvelopesByKeys(keysToDelete);
  }
  if (envelopesToUpdate.length > 0) {
    await putRecordEnvelopes(envelopesToUpdate);
  }

  // Record local idempotency receipt and remove from queue
  await updateSyncMetadata(`receipt:${entry.idempotencyKey}`, {
    workspaceId: entry.workspaceId,
    appliedAt: nowIso,
    status: 'idle'
  });
  await deleteSyncQueueEntry(entry.id);
}

/**
 * Executes a single queue entry via the server-side ACID RPC (`apply_offline_transaction`).
 * If the RPC is not yet deployed in Supabase (`PGRST202` / `42883`), falls back to ordered,
 * conflict-checked per-operation execution.
 */
async function executeSyncQueueEntry(
  entry: SyncQueueEntry
): Promise<
  | { outcome: 'applied'; serverRows: Map<string, Record<string, any>> }
  | {
      outcome: 'conflict';
      conflict: {
        table: string;
        recordId: string;
        reason: string;
        remoteData?: Record<string, any> | null;
        localData?: Record<string, any> | null;
      };
    }
  | { outcome: 'retryable_error'; error: any }
> {
  const rpcOperations = entry.operations.map((op: any) => ({
    table: op.table,
    op: op.op,
    recordId: op.recordId,
    payload: op.op === 'DELETE' ? null : sanitizePayloadForRemote(op.table, op.payload),
    baseRemoteSyncedAt: op.baseRemoteSyncedAt || null,
    forceOverwrite: Boolean(op.forceOverwrite)
  }));

  const workspaceUuid = isUuid(entry.workspaceId) ? entry.workspaceId : null;

  // Attempt atomic server-side PostgreSQL RPC first
  const { data: rpcData, error: rpcError } = await realSupabase.rpc('apply_offline_transaction', {
    p_idempotency_key: entry.idempotencyKey,
    p_workspace_id: workspaceUuid,
    p_tx_id: entry.txId,
    p_operation_type: entry.operationType,
    p_operations: rpcOperations
  });

  if (!rpcError && rpcData) {
    if (rpcData.status === 'conflict') {
      const targetOp = entry.operations.find(
        (o) => o.table === rpcData.table && String(o.recordId) === String(rpcData.record_id)
      );
      return {
        outcome: 'conflict',
        conflict: {
          table: rpcData.table,
          recordId: String(rpcData.record_id),
          reason: rpcData.reason || 'remote_modified',
          remoteData: rpcData.remote_data ?? null,
          localData: targetOp?.payload ?? null
        }
      };
    }

    if (rpcData.status === 'applied' || rpcData.status === 'already_applied') {
      const serverRows = new Map<string, Record<string, any>>();
      const appliedList = Array.isArray(rpcData.applied)
        ? rpcData.applied
        : Array.isArray(rpcData.result?.applied)
        ? rpcData.result.applied
        : [];
      for (const item of appliedList) {
        if (item?.table && item?.record_id && item?.row) {
          serverRows.set(makeLocalKey(item.table, String(item.record_id)), item.row);
        }
      }
      return { outcome: 'applied', serverRows };
    }
  }

  // If RPC failed for a real reason (network, auth, constraint), do not bypass it with fallback
  if (rpcError && !isMissingRpcError(rpcError)) {
    return { outcome: 'retryable_error', error: rpcError };
  }

  // Graceful fallback when `offline_sync_migration.sql` has not yet been applied in Supabase:
  // Execute conflict-checked operations in strict transaction order.
  const serverRows = new Map<string, Record<string, any>>();

  // Pre-flight conflict check across ALL operations in the transaction before mutating remote state
  for (const op of entry.operations as Array<QueuedMutationOp & { forceOverwrite?: boolean }>) {
    if (op.op === 'DELETE' || op.forceOverwrite) continue;
    if (!op.baseRemoteSyncedAt) continue;

    const { data: remoteRow, error: fetchErr } = await realSupabase
      .from(op.table)
      .select('*')
      .eq('id', op.recordId)
      .maybeSingle();

    if (fetchErr) {
      return { outcome: 'retryable_error', error: fetchErr };
    }

    const conflict = detectRecordConflict(op, remoteRow || null);
    if (conflict) {
      return {
        outcome: 'conflict',
        conflict: {
          table: op.table,
          recordId: op.recordId,
          reason: conflict.reason,
          remoteData: remoteRow ?? null,
          localData: op.payload ?? null
        }
      };
    }
  }

  // Apply operations in order
  for (const op of entry.operations) {
    if (op.op === 'DELETE') {
      let delQuery = realSupabase.from(op.table).delete().eq('id', op.recordId);
      if (workspaceUuid && op.table !== 'companies' && op.table !== 'profiles' && op.table !== 'users') {
        delQuery = delQuery.eq('company_id', workspaceUuid);
      }
      const { error } = await delQuery;
      if (error) {
        return { outcome: 'retryable_error', error };
      }
      continue;
    }

    const cleanPayload = sanitizePayloadForRemote(op.table, op.payload);
    cleanPayload.id = op.recordId;
    if (workspaceUuid && op.table !== 'companies' && op.table !== 'profiles' && op.table !== 'users') {
      cleanPayload.company_id = workspaceUuid;
    }

    let { data: savedRows, error } = await realSupabase
      .from(op.table)
      .upsert([cleanPayload], { onConflict: 'id' })
      .select('*');

    if (
      error &&
      (op.table === 'stock_items' || op.table === 'purchase_orders') &&
      (error.code === 'PGRST204' ||
        error.code === '42703' ||
        String(error.message || '').toLowerCase().includes('schema cache'))
    ) {
      const retryPayload = { ...cleanPayload };
      const errMsg = String(error.message || '').toLowerCase();
      if (op.table === 'stock_items') {
        if (errMsg.includes('alias')) delete retryPayload.alias;
        if (errMsg.includes('selling_price')) delete retryPayload.selling_price;
        if (errMsg.includes('master_id')) delete retryPayload.master_id;
        if (errMsg.includes('previous_names')) delete retryPayload.previous_names;
        if (Object.keys(retryPayload).length === Object.keys(cleanPayload).length) {
          delete retryPayload.alias;
        }
      } else if (op.table === 'purchase_orders') {
        if (errMsg.includes('items')) delete retryPayload.items;
        if (errMsg.includes('party_id')) delete retryPayload.party_id;
        if (errMsg.includes('updated_at')) delete retryPayload.updated_at;
        if (errMsg.includes('status')) delete retryPayload.status;
        if (errMsg.includes('converted_bill_id')) delete retryPayload.converted_bill_id;
        if (errMsg.includes('converted_bill_number')) delete retryPayload.converted_bill_number;
        if (Object.keys(retryPayload).length === Object.keys(cleanPayload).length) {
          delete retryPayload.items;
          delete retryPayload.party_id;
          delete retryPayload.status;
          delete retryPayload.converted_bill_id;
          delete retryPayload.converted_bill_number;
        }
      }
      const retryRes = await realSupabase
        .from(op.table)
        .upsert([retryPayload], { onConflict: 'id' })
        .select('*');
      savedRows = retryRes.data;
      error = retryRes.error;
    }

    if (error) {
      return { outcome: 'retryable_error', error };
    }

    const savedRow = Array.isArray(savedRows) ? savedRows[0] : savedRows;
    if (savedRow) {
      let mergedRow = savedRow;
      if (
        op.table === 'stock_items' &&
        !Object.prototype.hasOwnProperty.call(savedRow, 'alias') &&
        op.payload?.alias !== undefined
      ) {
        mergedRow = { ...mergedRow, alias: op.payload.alias };
      }
      if (
        op.table === 'purchase_orders' &&
        !Object.prototype.hasOwnProperty.call(savedRow, 'items') &&
        op.payload?.items !== undefined
      ) {
        mergedRow = { ...mergedRow, items: op.payload.items };
      }
      serverRows.set(makeLocalKey(op.table, op.recordId), mergedRow);
    }
  }

  return { outcome: 'applied', serverRows };
}

function isEntryAuthorizedForUser(
  entry: SyncQueueEntry,
  currentUserId: string,
  allowedCompanyIds: Set<string>
): boolean {
  if (entry.userId && entry.userId !== currentUserId) {
    return false;
  }

  for (const op of entry.operations) {
    if (op.table === 'profiles' || op.table === 'users') {
      if (String(op.recordId) !== currentUserId) return false;
      continue;
    }

    if (op.table === 'companies') {
      const ownerMatches =
        op.payload?.created_by === currentUserId ||
        op.payload?.user_id === currentUserId ||
        allowedCompanyIds.has(String(op.recordId));
      if (!ownerMatches) return false;
      continue;
    }

    const opWorkspaceId = op.workspaceId || op.payload?.company_id || entry.workspaceId;
    if (!opWorkspaceId || opWorkspaceId === '__global__') {
      return false;
    }
    if (!allowedCompanyIds.has(String(opWorkspaceId))) {
      // Check if an earlier op in the same transaction creates this company for currentUserId
      const createsCompany = entry.operations.some(
        (prev) =>
          prev.table === 'companies' &&
          (prev.op === 'INSERT' || prev.op === 'UPSERT') &&
          String(prev.recordId) === String(opWorkspaceId) &&
          (prev.payload?.created_by === currentUserId || prev.payload?.user_id === currentUserId)
      );
      if (!createsCompany) {
        return false;
      }
    }
  }

  return true;
}

let isSyncingQueue = false;

export async function getSyncConflicts(): Promise<SyncQueueEntry[]> {
  await initIndexedDB();
  const all = await getAllSyncQueueEntries();
  return all.filter((q) => q.status === 'CONFLICT');
}

export async function getSyncStatusSnapshot(): Promise<{
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  lastSuccessfulSyncAt: string | null;
}> {
  await initIndexedDB();
  const entries = await getAllSyncQueueEntries();
  const globalMeta = await getSyncMetadata('global');
  return {
    isOnline: !isEffectivelyOffline(),
    isSyncing: isSyncingQueue,
    pendingCount: entries.filter((e) => e.status === 'PENDING' || e.status === 'SYNCING').length,
    failedCount: entries.filter((e) => e.status === 'FAILED').length,
    conflictCount: entries.filter((e) => e.status === 'CONFLICT').length,
    lastSuccessfulSyncAt: globalMeta?.lastSuccessfulSyncAt || null
  };
}

export async function processOfflineSyncQueue(options?: {
  forceRetry?: boolean;
}): Promise<{
  success: boolean;
  processedCount: number;
  remainingCount: number;
  conflictCount: number;
}> {
  if (isSyncingQueue) {
    return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
  }

  if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
    return { success: true, processedCount: 0, remainingCount: 0, conflictCount: 0 };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
  }

  if (!options?.forceRetry && isEffectivelyOffline()) {
    return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
  }

  if (getActiveRuntimeLicense() && !isEntitlementAuthorized('dualSync')) {
    return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
  }

  isSyncingQueue = true;

  try {
    await initIndexedDB();

    // Crash recovery: reset any entries interrupted mid-flight back to PENDING
    await recoverInterruptedSyncEntries();

    const { data: userData, error: userErr } = await realSupabase.auth.getUser();
    if (userErr || !userData?.user) {
      if (userErr && !isNetworkError(userErr) && isRefreshTokenError(userErr)) {
        handleRefreshTokenError();
      }
      isSyncingQueue = false;
      return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
    }

    const currentUserId = userData.user.id;

    // Fetch authoritative user workspaces directly from Supabase (never local cache)
    const { data: userCompanies, error: compErr } = await realSupabase
      .from('companies')
      .select('id')
      .or(`created_by.eq.${currentUserId},user_id.eq.${currentUserId}`);

    if (compErr) {
      isSyncingQueue = false;
      return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
    }

    const allowedCompanyIds = new Set(
      (userCompanies || []).map((c: any) => String(c.id)).filter(Boolean)
    );

    const queue = await getAllSyncQueueEntries();
    if (!queue.length) {
      await updateSyncMetadata('global', {
        status: 'idle',
        pendingCount: 0,
        conflictCount: 0
      });
      isSyncingQueue = false;
      return { success: true, processedCount: 0, remainingCount: 0, conflictCount: 0 };
    }

    await updateSyncMetadata('global', {
      status: 'syncing',
      lastAttemptedSyncAt: new Date().toISOString()
    });

    queue.sort((a, b) => a.timestamp - b.timestamp);

    let processedCount = 0;
    let conflictCount = 0;
    const touchedWorkspaces = new Set<string>();
    const blockedWorkspaces = new Set<string>();
    const nowMs = Date.now();

    for (const entry of queue) {
      if (entry.status === 'COMPLETED') {
        await deleteSyncQueueEntry(entry.id);
        continue;
      }

      if (entry.status === 'CONFLICT') {
        conflictCount++;
        blockedWorkspaces.add(entry.workspaceId);
        continue;
      }

      // Preserve strict FIFO ordering within a workspace if an earlier transaction failed or conflicted
      if (blockedWorkspaces.has(entry.workspaceId)) {
        continue;
      }

      // Respect exponential backoff unless forced
      if (
        !options?.forceRetry &&
        entry.status === 'FAILED' &&
        typeof entry.nextRetryAt === 'number' &&
        entry.nextRetryAt > nowMs
      ) {
        blockedWorkspaces.add(entry.workspaceId);
        continue;
      }

      // Strict workspace isolation & user ownership verification
      if (!isEntryAuthorizedForUser(entry, currentUserId, allowedCompanyIds)) {
        console.warn(
          `[Sync Engine] Blocked unauthorized transaction ${entry.txId} (workspace=${entry.workspaceId}).`
        );
        entry.status = 'FAILED';
        entry.lastError = 'Workspace authorization mismatch';
        entry.retryCount = (entry.retryCount || 0) + 1;
        entry.nextRetryAt = Date.now() + computeBackoffMs(entry.retryCount);
        await putSyncQueueEntry(entry);
        blockedWorkspaces.add(entry.workspaceId);
        continue;
      }

      // Local idempotency receipt guard (prevents replay even if crash occurred right after remote commit)
      const localReceipt = await getSyncMetadata(`receipt:${entry.idempotencyKey}`);
      if (localReceipt?.appliedAt) {
        await reconcileAppliedEntry(entry, new Map());
        processedCount++;
        touchedWorkspaces.add(entry.workspaceId);
        continue;
      }

      // Mark SYNCING before dispatch
      entry.status = 'SYNCING';
      entry.lastAttemptAt = new Date().toISOString();
      await putSyncQueueEntry(entry);

      try {
        const result = await executeSyncQueueEntry(entry);

        if (result.outcome === 'applied') {
          await reconcileAppliedEntry(entry, result.serverRows);
          // If a company was inserted in this transaction, add it to allowedCompanyIds for subsequent ops
          for (const op of entry.operations) {
            if (op.table === 'companies' && (op.op === 'INSERT' || op.op === 'UPSERT')) {
              allowedCompanyIds.add(String(op.recordId));
            }
          }
          processedCount++;
          touchedWorkspaces.add(entry.workspaceId);
        } else if (result.outcome === 'conflict') {
          await markEntryConflict(entry, result.conflict);
          conflictCount++;
          blockedWorkspaces.add(entry.workspaceId);
          touchedWorkspaces.add(entry.workspaceId);
        } else {
          const err = result.error;
          entry.status = 'FAILED';
          entry.retryCount = (entry.retryCount || 0) + 1;
          entry.nextRetryAt = Date.now() + computeBackoffMs(entry.retryCount);
          entry.lastError = err?.message || String(err || 'Unknown sync error');
          await putSyncQueueEntry(entry);
          blockedWorkspaces.add(entry.workspaceId);

          if (isNetworkError(err)) {
            break; // Network dropped mid-sync; retry cleanly on next reconnect
          }
        }
      } catch (err: any) {
        entry.status = 'FAILED';
        entry.retryCount = (entry.retryCount || 0) + 1;
        entry.nextRetryAt = Date.now() + computeBackoffMs(entry.retryCount);
        entry.lastError = err?.message || String(err || 'Sync exception');
        await putSyncQueueEntry(entry);
        blockedWorkspaces.add(entry.workspaceId);
        if (isNetworkError(err)) {
          break;
        }
      }
    }

    const remainingQueue = await getAllSyncQueueEntries();
    const totalPending = remainingQueue.filter(
      (e) => e.status === 'PENDING' || e.status === 'SYNCING' || e.status === 'FAILED'
    ).length;
    const totalConflicts = remainingQueue.filter((e) => e.status === 'CONFLICT').length;
    const nowIso = new Date().toISOString();

    await updateSyncMetadata('global', {
      status: totalConflicts > 0 ? 'conflict' : totalPending > 0 ? 'error' : 'idle',
      pendingCount: totalPending,
      conflictCount: totalConflicts,
      lastSuccessfulSyncAt: processedCount > 0 || totalPending === 0 ? nowIso : undefined
    });

    for (const wsId of touchedWorkspaces) {
      if (!wsId || wsId === '__global__') continue;
      const wsEntries = remainingQueue.filter((e) => e.workspaceId === wsId);
      const wsPending = wsEntries.filter((e) => e.status !== 'CONFLICT').length;
      const wsConflicts = wsEntries.filter((e) => e.status === 'CONFLICT').length;
      await updateSyncMetadata(`workspace:${wsId}`, {
        workspaceId: wsId,
        status: wsConflicts > 0 ? 'conflict' : wsPending > 0 ? 'error' : 'idle',
        pendingCount: wsPending,
        conflictCount: wsConflicts,
        lastSuccessfulSyncAt: wsPending === 0 && wsConflicts === 0 ? nowIso : undefined
      });
    }

    isSyncingQueue = false;

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('offlineSyncUpdated', {
          detail: {
            type: 'sync_complete',
            processedCount,
            remainingCount: remainingQueue.length,
            conflictCount: totalConflicts
          }
        })
      );
      if (processedCount > 0) {
        window.dispatchEvent(new Event('appSettingsChanged'));
      }
    }

    return {
      success: totalPending === 0 && totalConflicts === 0,
      processedCount,
      remainingCount: remainingQueue.length,
      conflictCount: totalConflicts
    };
  } catch (err) {
    console.warn('[Sync Engine] Queue processing error:', err);
    isSyncingQueue = false;
    return { success: false, processedCount: 0, remainingCount: -1, conflictCount: 0 };
  }
}

/**
 * Resolves a conflicted queue entry by explicitly choosing the local offline version
 * and retrying the transaction with `forceOverwrite: true`.
 */
export async function resolveConflictKeepLocal(queueId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  await initIndexedDB();
  const entries = await getAllSyncQueueEntries();
  const entry = entries.find((e) => e.id === queueId);
  if (!entry) return { success: false, error: 'Conflict entry not found' };

  entry.operations = entry.operations.map((op) => ({
    ...op,
    forceOverwrite: true
  })) as QueuedMutationOp[];
  entry.status = 'PENDING';
  entry.nextRetryAt = null;
  entry.lastError = null;
  entry.conflictDetails = null;
  await putSyncQueueEntry(entry);

  // Restore local envelopes from conflict -> pending state
  const envelopesToUpdate: StoredRecordEnvelope[] = [];
  for (const op of entry.operations) {
    const existing = idbRecordEnvelopeCache.get(makeLocalKey(op.table, op.recordId));
    if (existing) {
      envelopesToUpdate.push({
        ...existing,
        syncState: op.op === 'INSERT' ? 'pending_insert' : op.op === 'DELETE' ? 'pending_delete' : 'pending_update',
        conflictRemoteData: null,
        conflictReason: null,
        conflictDetectedAt: null
      });
    }
  }
  if (envelopesToUpdate.length > 0) {
    await putRecordEnvelopes(envelopesToUpdate);
  }

  const syncRes = await processOfflineSyncQueue({ forceRetry: true });
  return { success: syncRes.success };
}

/**
 * Resolves a conflicted queue entry by accepting the authoritative remote version
 * and discarding the conflicting local mutation cleanly.
 */
export async function resolveConflictAcceptRemote(queueId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  await initIndexedDB();
  const entries = await getAllSyncQueueEntries();
  const entry = entries.find((e) => e.id === queueId);
  if (!entry) return { success: false, error: 'Conflict entry not found' };

  const nowIso = new Date().toISOString();
  const envelopesToPut: StoredRecordEnvelope[] = [];
  const keysToDelete: string[] = [];

  for (const op of entry.operations) {
    const localKey = makeLocalKey(op.table, op.recordId);
    let remoteRow: Record<string, any> | null =
      entry.conflictDetails &&
      entry.conflictDetails.table === op.table &&
      String(entry.conflictDetails.recordId) === String(op.recordId)
        ? entry.conflictDetails.remoteData || null
        : null;

    if (!remoteRow && !isEffectivelyOffline()) {
      try {
        const { data } = await realSupabase
          .from(op.table)
          .select('*')
          .eq('id', op.recordId)
          .maybeSingle();
        if (data) remoteRow = data;
      } catch {}
    }

    if (remoteRow) {
      envelopesToPut.push({
        localKey,
        localId: op.recordId,
        remoteId: op.recordId,
        table: op.table,
        workspaceId: extractWorkspaceId(op.table, remoteRow),
        data: { ...remoteRow, id: op.recordId },
        localModifiedAt: nowIso,
        remoteSyncedAt: nowIso,
        remoteUpdatedAt: remoteRow.updated_at || remoteRow.created_at || nowIso,
        syncState: 'synced',
        isDeleted: Boolean(remoteRow.is_deleted === true),
        localTxId: null,
        conflictRemoteData: null,
        conflictReason: null,
        conflictDetectedAt: null
      });
    } else if (op.previousData) {
      envelopesToPut.push({
        localKey,
        localId: op.recordId,
        remoteId: op.recordId,
        table: op.table,
        workspaceId: extractWorkspaceId(op.table, op.previousData),
        data: { ...op.previousData, id: op.recordId },
        localModifiedAt: nowIso,
        remoteSyncedAt: op.baseRemoteSyncedAt || nowIso,
        remoteUpdatedAt: op.previousData.updated_at || op.previousData.created_at || nowIso,
        syncState: 'synced',
        isDeleted: Boolean(op.previousData.is_deleted === true),
        localTxId: null,
        conflictRemoteData: null,
        conflictReason: null,
        conflictDetectedAt: null
      });
    } else {
      keysToDelete.push(localKey);
    }
  }

  if (keysToDelete.length > 0) await deleteRecordEnvelopesByKeys(keysToDelete);
  if (envelopesToPut.length > 0) await putRecordEnvelopes(envelopesToPut);

  await deleteSyncQueueEntry(entry.id);

  const remaining = await getAllSyncQueueEntries();
  await updateSyncMetadata('global', {
    pendingCount: remaining.filter((e) => e.status !== 'CONFLICT').length,
    conflictCount: remaining.filter((e) => e.status === 'CONFLICT').length,
    status: remaining.some((e) => e.status === 'CONFLICT') ? 'conflict' : 'idle'
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('offlineSyncUpdated', { detail: { type: 'conflict_resolved', queueId } }));
    window.dispatchEvent(new Event('appSettingsChanged'));
  }

  return { success: true };
}

// Auto-sync listeners for reconnect and periodic retry
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log('[Sync Engine] Network status: ONLINE. Reconciling offline queue...');
    processOfflineSyncQueue({ forceRetry: true }).catch((err) =>
      console.warn('[Sync Engine] Background sync error:', err)
    );
  });

  setInterval(() => {
    if (!isEffectivelyOffline() && localStorage.getItem('use_offline_mode') !== 'true') {
      processOfflineSyncQueue().catch(() => {});
    }
  }, 30000);
}
