import { supabase } from '../lib/supabase';

const LOCAL_ALIAS_STORAGE_PREFIX = 'zenter_stock_item_aliases_';

export interface LocalAliasStore {
  byId: Record<string, string>;
  byName: Record<string, string>;
}

export interface StockItemMatchResult {
  item: any;
  matchedByAlias: boolean;
  matchedByName: boolean;
  score: number;
}

export function normalizeAlias(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).trim();
}

function getAliasStorageKey(companyId: string): string {
  return `${LOCAL_ALIAS_STORAGE_PREFIX}${companyId}`;
}

export function readLocalAliasStore(companyId?: string | null): LocalAliasStore {
  if (!companyId || typeof window === 'undefined') {
    return { byId: {}, byName: {} };
  }
  try {
    const raw = localStorage.getItem(getAliasStorageKey(companyId));
    if (!raw) return { byId: {}, byName: {} };
    const parsed = JSON.parse(raw);
    return {
      byId: parsed && typeof parsed.byId === 'object' && parsed.byId ? parsed.byId : {},
      byName: parsed && typeof parsed.byName === 'object' && parsed.byName ? parsed.byName : {}
    };
  } catch {
    return { byId: {}, byName: {} };
  }
}

export function writeLocalAliasStore(companyId: string, store: LocalAliasStore): void {
  if (!companyId || typeof window === 'undefined') return;
  try {
    localStorage.setItem(getAliasStorageKey(companyId), JSON.stringify(store));
  } catch {
    // ignore quota errors
  }
}

export function setLocalAliasForItem(
  companyId: string,
  itemId: string | number | null | undefined,
  itemName: string | null | undefined,
  alias: unknown
): void {
  if (!companyId) return;
  const store = readLocalAliasStore(companyId);
  const cleanAlias = normalizeAlias(alias);
  const idKey = itemId !== undefined && itemId !== null && String(itemId).trim() !== '' ? String(itemId) : '';
  const nameKey = itemName ? String(itemName).trim().toUpperCase() : '';

  if (cleanAlias) {
    if (idKey) store.byId[idKey] = cleanAlias;
    if (nameKey) store.byName[nameKey] = cleanAlias;
  } else {
    if (idKey) delete store.byId[idKey];
    if (nameKey) delete store.byName[nameKey];
  }

  writeLocalAliasStore(companyId, store);
}

/**
 * Hydrates a stock item with its alias.
 * - If the database record explicitly carries an `alias` column value (string or null from DB),
 *   non-empty DB values take precedence; if DB doesn't yet have the `alias` column (`alias === undefined`),
 *   we fall back to the local workspace alias store so aliases persist seamlessly even before DB migration.
 */
export function hydrateStockItemAlias<T extends Record<string, any>>(
  item: T,
  companyId?: string | null,
  preloadedStore?: LocalAliasStore
): T {
  if (!item || typeof item !== 'object') return item;

  const hasExplicitDbColumn = Object.prototype.hasOwnProperty.call(item, 'alias');
  const dbAlias = normalizeAlias(item.alias);

  if (hasExplicitDbColumn) {
    // Database has the alias column — trust DB value (empty/null means no alias or removed)
    return { ...item, alias: dbAlias };
  }

  // Remote DB does not have the alias column yet — read from local workspace fallback store
  const store = preloadedStore ?? readLocalAliasStore(companyId || item.company_id);
  const idKey = item.id !== undefined && item.id !== null ? String(item.id) : '';
  const nameKey = item.name ? String(item.name).trim().toUpperCase() : '';
  const fallbackAlias = normalizeAlias((idKey && store.byId[idKey]) || (nameKey && store.byName[nameKey]) || '');

  return { ...item, alias: fallbackAlias };
}

export function hydrateStockItemsWithAliases<T extends Record<string, any>>(
  items: T[] | null | undefined,
  companyId?: string | null
): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const store = readLocalAliasStore(companyId);
  return items.map((item) => hydrateStockItemAlias(item, companyId, store));
}

function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error.details || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('schema cache') ||
    msg.includes('could not find the') ||
    msg.includes('column') && msg.includes('does not exist')
  );
}

function extractMissingColumnName(error: any): string | null {
  const msg = String(error?.message || error?.details || '');
  // PostgREST format: "Could not find the 'alias' column of 'stock_items' in the schema cache"
  const pgrstMatch = msg.match(/['"]([a-zA-Z0-9_]+)['"]\s+column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  // Postgres format: 'column "alias" of relation "stock_items" does not exist'
  const pgMatch = msg.match(/column\s+["']?([a-zA-Z0-9_]+)["']?\s+of\s+relation/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

const OPTIONAL_FALLBACK_COLUMNS = ['alias', 'selling_price', 'master_id', 'previous_names'];

/**
 * Persists a stock item (insert or update) with full compatibility for both:
 * - Schemas that include `stock_items.alias` (primary Postgres & IndexedDB path)
 * - Existing remote Supabase schemas that have not yet added optional columns (`alias`, `selling_price`, etc.)
 */
export async function saveStockItemRecord(params: {
  companyId: string;
  itemData: Record<string, any>;
  editingId?: string | null;
}): Promise<{ data: any; error: any }> {
  const { companyId, itemData, editingId } = params;
  const cleanAlias = normalizeAlias(itemData.alias);

  const basePayload: Record<string, any> = {
    ...itemData,
    alias: cleanAlias || null
  };

  if (!editingId) {
    basePayload.company_id = companyId;
    basePayload.is_deleted = false;
  } else {
    delete basePayload.id;
  }

  let currentPayload = { ...basePayload };
  const strippedColumns = new Set<string>();
  let res: any = null;

  for (let attempt = 0; attempt <= OPTIONAL_FALLBACK_COLUMNS.length; attempt++) {
    if (editingId) {
      res = await supabase.from('stock_items').update(currentPayload).eq('id', editingId).select();
    } else {
      res = await supabase.from('stock_items').insert([currentPayload]).select();
    }

    if (!res?.error) {
      break;
    }

    if (!isMissingColumnError(res.error)) {
      return { data: null, error: res.error };
    }

    const missingCol = extractMissingColumnName(res.error);
    if (missingCol && Object.prototype.hasOwnProperty.call(currentPayload, missingCol) && !strippedColumns.has(missingCol)) {
      strippedColumns.add(missingCol);
      delete currentPayload[missingCol];
      continue;
    }

    // Fallback: strip next known optional column if error message didn't specify which column
    const nextOptional = OPTIONAL_FALLBACK_COLUMNS.find(
      (col) => Object.prototype.hasOwnProperty.call(currentPayload, col) && !strippedColumns.has(col)
    );
    if (nextOptional) {
      strippedColumns.add(nextOptional);
      delete currentPayload[nextOptional];
      continue;
    }

    return { data: null, error: res.error };
  }

  if (res?.error) {
    return { data: null, error: res.error };
  }

  let savedItem = Array.isArray(res?.data) ? res.data[0] : res?.data;
  if (!savedItem && !editingId && itemData.name) {
    const { data: fetchRes } = await supabase
      .from('stock_items')
      .select('*')
      .eq('company_id', companyId)
      .eq('name', itemData.name)
      .eq('is_deleted', false)
      .maybeSingle();
    savedItem = fetchRes || null;
  }

  const finalId = savedItem?.id || editingId || null;
  const finalName = savedItem?.name || itemData.name || '';

  // Keep local alias mirror synchronized for seamless persistence across schema versions
  setLocalAliasForItem(companyId, finalId, finalName, cleanAlias);

  const hydratedItem = savedItem
    ? { ...savedItem, alias: cleanAlias }
    : { ...itemData, id: finalId, alias: cleanAlias };

  return { data: hydratedItem, error: null };
}

/**
 * Resolves the actual stock item master record for a line item.
 */
export function findStockItemForRow(
  stockItems: any[],
  itemName?: string | null,
  itemId?: string | number | null
): any | null {
  if (!Array.isArray(stockItems) || stockItems.length === 0) return null;

  if (itemId !== undefined && itemId !== null && String(itemId).trim() !== '') {
    const byId = stockItems.find((s) => String(s.id) === String(itemId));
    if (byId) return byId;
  }

  const cleanName = (itemName || '').trim().toLowerCase();
  if (!cleanName) return null;

  return stockItems.find((s) => (s.name || '').trim().toLowerCase() === cleanName) || null;
}

/**
 * Searches and ranks stock items by both Item Name and Item Alias (plus SKU / HSN).
 * - Preserves all matching original inventory items (including when multiple items share a duplicate alias).
 * - Never fabricates or duplicates stock records.
 */
export function filterAndRankStockItems(
  stockItems: any[],
  rawQuery: string,
  mode: 'item' | 'alias' = 'item'
): StockItemMatchResult[] {
  const list = Array.isArray(stockItems) ? stockItems : [];
  const term = rawQuery.trim().toLowerCase();

  if (!term) {
    const results = list.map((item) => {
      const hasAlias = normalizeAlias(item.alias).length > 0;
      return {
        item,
        matchedByAlias: false,
        matchedByName: false,
        // In alias mode with empty input, surface items that have aliases first while keeping all items selectable
        score: mode === 'alias' ? (hasAlias ? 1 : 0) : 0
      };
    });
    if (mode === 'alias') {
      results.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return String(a.item.name || '').localeCompare(String(b.item.name || ''));
      });
    }
    return results;
  }

  const matches: StockItemMatchResult[] = [];

  for (const item of list) {
    const nameLower = String(item.name || '').trim().toLowerCase();
    const aliasLower = normalizeAlias(item.alias).toLowerCase();
    const skuLower = String(item.sku || '').trim().toLowerCase();
    const hsnLower = String(item.hsn || '').trim().toLowerCase();

    const matchedByAlias = Boolean(aliasLower && aliasLower.includes(term));
    const matchedByName = Boolean(nameLower && nameLower.includes(term));
    const matchedBySku = Boolean(skuLower && skuLower.includes(term));
    const matchedByHsn = Boolean(hsnLower && hsnLower.includes(term));

    if (!matchedByAlias && !matchedByName && !matchedBySku && !matchedByHsn) {
      continue;
    }

    let score = 0;
    if (mode === 'alias') {
      if (aliasLower === term) score = 100;
      else if (aliasLower.startsWith(term)) score = 85;
      else if (matchedByAlias) score = 70;
      else if (nameLower === term) score = 60;
      else if (nameLower.startsWith(term)) score = 45;
      else if (matchedByName) score = 30;
      else score = 15;
    } else {
      if (nameLower === term) score = 100;
      else if (aliasLower === term) score = 95;
      else if (nameLower.startsWith(term)) score = 85;
      else if (aliasLower.startsWith(term)) score = 80;
      else if (matchedByName) score = 65;
      else if (matchedByAlias) score = 60;
      else if (matchedBySku) score = 40;
      else score = 25;
    }

    matches.push({ item, matchedByAlias, matchedByName, score });
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.item.name || '').localeCompare(String(b.item.name || ''));
  });

  return matches;
}
