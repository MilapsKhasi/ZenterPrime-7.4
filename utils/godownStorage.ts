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

const isMissingColumnError = (error: any): boolean => {
  const msg = String(error?.message || error?.details || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('could not find the') ||
    (msg.includes('column') && msg.includes('does not exist'))
  );
};

const extractMissingColumnName = (error: any): string | null => {
  const msg = String(error?.message || error?.details || '');
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column\s+"?([a-zA-Z0-9_]+)"?\s+does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
};

/**
 * Inserts or updates a godown in the Supabase `godowns` table.
 * Gracefully adapts if optional columns (e.g. `location` vs `address`, `contact_person`, `updated_at`) differ in schema.
 */
export const saveGodownRecord = async (params: {
  companyId: string;
  editingId?: string | null;
  name: string;
  location: string;
  contactPerson: string;
}): Promise<{ data: any; error: any }> => {
  const { companyId, editingId, name, location, contactPerson } = params;

  const payload: Record<string, any> = {
    name: name.trim().toUpperCase(),
    location: location.trim() || null,
    contact_person: contactPerson.trim() || null,
    company_id: companyId,
    is_deleted: false
  };

  let mappedLocationToAddress = false;
  const stripped = new Set<string>();

  for (let attempt = 0; attempt < 6; attempt++) {
    const query = editingId
      ? supabase
          .from('godowns')
          .update(payload)
          .eq('id', editingId)
          .eq('company_id', companyId)
          .select()
          .single()
      : supabase.from('godowns').insert([payload]).select().single();

    const res = await query;
    if (!res.error) {
      return { data: res.data, error: null };
    }

    if (!isMissingColumnError(res.error)) {
      return { data: null, error: res.error };
    }

    const missingCol = extractMissingColumnName(res.error);
    if (missingCol === 'location' && !mappedLocationToAddress) {
      mappedLocationToAddress = true;
      payload.address = payload.location;
      delete payload.location;
      continue;
    }

    if (missingCol && Object.prototype.hasOwnProperty.call(payload, missingCol) && !stripped.has(missingCol)) {
      stripped.add(missingCol);
      delete payload[missingCol];
      continue;
    }

    return { data: null, error: res.error };
  }

  return { data: null, error: new Error('Unable to save godown to Supabase.') };
};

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

  // Prefer remote Supabase `godowns.items` if present on the record
  godowns.forEach((g) => {
    if (!g?.id) return;
    const gid = String(g.id);
    if (Array.isArray(g.items)) {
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

  // Persist to Supabase `godowns.items` if the table includes an `items` jsonb column
  if (godown && Object.prototype.hasOwnProperty.call(godown, 'items')) {
    try {
      await supabase
        .from('godowns')
        .update({ items: cleaned })
        .eq('id', godown.id)
        .eq('company_id', companyId);
    } catch {
      // Non-fatal: local mirror already updated
    }
  }

  return nextMap;
};
