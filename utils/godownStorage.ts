import { supabase } from '../lib/supabase';

export interface GodownImportedEntry {
  itemId: string;
  sourceType: 'direct' | 'group';
  groupId: string | null;
  groupName?: string | null;
  addedAt: string;
}

export type GodownEntriesMap = Record<string, GodownImportedEntry[]>;

const getStorageKey = (companyId: string) => `godown_entries_${companyId}`;

const normalizeEntries = (raw: any): GodownImportedEntry[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Map<string, GodownImportedEntry>();
  raw.forEach((entry) => {
    if (!entry || !entry.itemId) return;
    const itemId = String(entry.itemId);
    const sourceType: 'direct' | 'group' = entry.sourceType === 'group' && entry.groupId ? 'group' : 'direct';
    seen.set(itemId, {
      itemId,
      sourceType,
      groupId: sourceType === 'group' ? String(entry.groupId) : null,
      groupName: sourceType === 'group' ? (entry.groupName || null) : null,
      addedAt: entry.addedAt || new Date().toISOString()
    });
  });
  return Array.from(seen.values());
};

export const loadGodownEntriesMap = (companyId: string, godowns: any[] = []): GodownEntriesMap => {
  if (!companyId) return {};
  let stored: GodownEntriesMap = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(getStorageKey(companyId)) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      Object.entries(parsed).forEach(([godownId, list]) => {
        stored[String(godownId)] = normalizeEntries(list);
      });
    }
  } catch {
    stored = {};
  }

  // Merge any remote JSON entries if the stock_godowns table happens to carry an `items` column
  godowns.forEach((g) => {
    if (!g?.id) return;
    const gid = String(g.id);
    if (Array.isArray(g.items) && (!stored[gid] || stored[gid].length === 0)) {
      stored[gid] = normalizeEntries(g.items);
    }
  });

  return stored;
};

export const saveGodownEntriesForGodown = async (
  companyId: string,
  godown: any,
  entries: GodownImportedEntry[]
): Promise<GodownEntriesMap> => {
  const godownId = String(godown.id);
  const cleaned = normalizeEntries(entries);
  const currentMap = loadGodownEntriesMap(companyId);
  const nextMap: GodownEntriesMap = {
    ...currentMap,
    [godownId]: cleaned
  };

  try {
    localStorage.setItem(getStorageKey(companyId), JSON.stringify(nextMap));
  } catch (err) {
    console.error('Failed to persist godown entries to localStorage:', err);
  }

  // Best-effort sync to Supabase ONLY if the fetched godown record already exposes an `items` column
  if (godown && Object.prototype.hasOwnProperty.call(godown, 'items')) {
    try {
      await supabase
        .from('stock_godowns')
        .update({ items: cleaned, updated_at: new Date().toISOString() })
        .eq('id', godown.id)
        .eq('company_id', companyId);
    } catch {
      // Non-fatal: local persistence already succeeded
    }
  }

  return nextMap;
};
