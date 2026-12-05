import React, { useState, useMemo, useEffect } from 'react';
import {
  Package,
  FolderPlus,
  Search,
  Check,
  Minus,
  Plus,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ListChecks,
  Eye,
  X
} from 'lucide-react';
import Modal from './Modal';
import { formatCurrency, toStorageValue } from '../utils/helpers';
import { saveStockItemRecord } from '../utils/itemAlias';
import { createNewMasterId } from '../utils/masterIdHelper';
import { supabase } from '../lib/supabase';
import { GodownImportedEntry } from '../utils/godownStorage';

interface GodownImportModalProps {
  isOpen: boolean;
  godown: any | null;
  companyId: string;
  isReadOnly: boolean;
  stockItems: any[];
  stockGroups: any[];
  existingEntries: GodownImportedEntry[];
  loadingData: boolean;
  onClose: () => void;
  onImportEntries: (newEntries: GodownImportedEntry[]) => Promise<void>;
  onItemCreated: (createdItem: any, autoEntry?: GodownImportedEntry) => Promise<void>;
  onSwitchToView: () => void;
}

interface ManualItemDraft {
  name: string;
  hsn: string;
  unit: string;
  in_stock: string;
  selling_price: string;
}

const EMPTY_MANUAL_DRAFT: ManualItemDraft = {
  name: '',
  hsn: '',
  unit: 'PCS',
  in_stock: '',
  selling_price: ''
};

const COMMON_UNITS = ['PCS', 'NOS', 'KG', 'G', 'LTR', 'BOX', 'BAG', 'SET', 'MTR', 'DOZ'];

export const GodownImportModal: React.FC<GodownImportModalProps> = ({
  isOpen,
  godown,
  companyId,
  isReadOnly,
  stockItems,
  stockGroups,
  existingEntries,
  loadingData,
  onClose,
  onImportEntries,
  onItemCreated,
  onSwitchToView
}) => {
  const [activeTab, setActiveTab] = useState<'items' | 'groups'>('items');
  const [itemSearch, setItemSearch] = useState('');
  const [groupSearch, setGroupSearch] = useState('');

  // Tab 1: Direct item selections
  const [selectedDirectIds, setSelectedDirectIds] = useState<Set<string>>(new Set());

  // Tab 2: Group custom & whole-group selections: Map<groupId, Set<itemId>>
  const [selectedGroupItems, setSelectedGroupItems] = useState<Record<string, Set<string>>>({});
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());

  // Manual item entry state (shared pattern for both Direct Items tab and Import Groups tab)
  const [showDirectManualForm, setShowDirectManualForm] = useState(false);
  const [showGroupToolbarManualForm, setShowGroupToolbarManualForm] = useState(false);
  const [manualSelectedGroupId, setManualSelectedGroupId] = useState<string>('');
  const [manualGroupTargetId, setManualGroupTargetId] = useState<string | null>(null);
  const [manualDraft, setManualDraft] = useState<ManualItemDraft>(EMPTY_MANUAL_DRAFT);
  const [savingManual, setSavingManual] = useState(false);

  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset modal state whenever opened for a godown
  useEffect(() => {
    if (isOpen) {
      setActiveTab('items');
      setItemSearch('');
      setGroupSearch('');
      setSelectedDirectIds(new Set());
      setSelectedGroupItems({});
      setExpandedGroupIds(new Set());
      setShowDirectManualForm(false);
      setShowGroupToolbarManualForm(false);
      setManualSelectedGroupId(stockGroups[0]?.id ? String(stockGroups[0].id) : '');
      setManualGroupTargetId(null);
      setManualDraft(EMPTY_MANUAL_DRAFT);
      setError(null);
    }
  }, [isOpen, godown?.id]);

  const existingByItemId = useMemo(() => {
    const map = new Map<string, GodownImportedEntry>();
    existingEntries.forEach((entry) => {
      map.set(String(entry.itemId), entry);
    });
    return map;
  }, [existingEntries]);

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>();
    stockGroups.forEach((g) => {
      if (g?.id) map.set(String(g.id), g.name);
    });
    return map;
  }, [stockGroups]);

  const itemsByGroupId = useMemo(() => {
    const map = new Map<string, any[]>();
    stockItems.forEach((item) => {
      if (item?.group_id) {
        const gid = String(item.group_id);
        const list = map.get(gid) || [];
        list.push(item);
        map.set(gid, list);
      }
    });
    map.forEach((list, gid) => {
      map.set(
        gid,
        [...list].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
      );
    });
    return map;
  }, [stockItems]);

  // Tab 1 filtered items (ONLY items, never groups list)
  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const matched = stockItems.filter((item) => {
      if (!q) return true;
      return (
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.alias || '').toLowerCase().includes(q) ||
        String(item.sku || '').toLowerCase().includes(q) ||
        String(item.hsn || '').toLowerCase().includes(q)
      );
    });
    return [...matched].sort((a, b) => {
      const aExists = existingByItemId.has(String(a.id)) ? 1 : 0;
      const bExists = existingByItemId.has(String(b.id)) ? 1 : 0;
      if (aExists !== bExists) return aExists - bExists;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [stockItems, itemSearch, existingByItemId]);

  const selectableVisibleItems = useMemo(
    () => filteredItems.filter((item) => !existingByItemId.has(String(item.id))),
    [filteredItems, existingByItemId]
  );

  const allVisibleDirectSelected = useMemo(() => {
    if (selectableVisibleItems.length === 0) return false;
    return selectableVisibleItems.every((item) => selectedDirectIds.has(String(item.id)));
  }, [selectableVisibleItems, selectedDirectIds]);

  // Tab 2 filtered groups
  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return stockGroups;
    return stockGroups.filter((g) => {
      const groupItems = itemsByGroupId.get(String(g.id)) || [];
      const matchesGroupMeta =
        String(g.name || '').toLowerCase().includes(q) ||
        String(g.parent || g.parent_group || '').toLowerCase().includes(q) ||
        String(g.description || '').toLowerCase().includes(q);
      const matchesChildItem = groupItems.some(
        (it) =>
          String(it.name || '').toLowerCase().includes(q) ||
          String(it.hsn || '').toLowerCase().includes(q) ||
          String(it.sku || '').toLowerCase().includes(q)
      );
      return matchesGroupMeta || matchesChildItem;
    });
  }, [stockGroups, groupSearch, itemsByGroupId]);

  // Count selected items in Tab 2
  const groupSelectionSummary = useMemo(() => {
    let totalItems = 0;
    let groupCount = 0;
    Object.entries(selectedGroupItems).forEach(([, set]) => {
      if (set && set.size > 0) {
        groupCount += 1;
        totalItems += set.size;
      }
    });
    return { groupCount, totalItems };
  }, [selectedGroupItems]);

  const toggleDirectItem = (itemId: string) => {
    if (isReadOnly || importing) return;
    setSelectedDirectIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  const toggleSelectAllDirect = () => {
    if (isReadOnly || importing) return;
    setSelectedDirectIds((prev) => {
      const next = new Set(prev);
      if (allVisibleDirectSelected) {
        selectableVisibleItems.forEach((item) => next.delete(String(item.id)));
      } else {
        selectableVisibleItems.forEach((item) => next.add(String(item.id)));
      }
      return next;
    });
  };

  // Toggle whole group checkbox in Import Groups tab
  const toggleWholeGroup = (group: any) => {
    if (isReadOnly || importing) return;
    const gid = String(group.id);
    const groupItems = itemsByGroupId.get(gid) || [];
    const selectableIds = groupItems
      .filter((item) => !existingByItemId.has(String(item.id)))
      .map((item) => String(item.id));

    if (selectableIds.length === 0) return;

    setSelectedGroupItems((prev) => {
      const currentSet = prev[gid] ? new Set(prev[gid]) : new Set<string>();
      const allSelected = selectableIds.every((id) => currentSet.has(id));
      const next = { ...prev };
      if (allSelected) {
        delete next[gid];
      } else {
        next[gid] = new Set(selectableIds);
      }
      return next;
    });
  };

  // Toggle individual item inside a group (custom select)
  const toggleGroupItem = (groupId: string, itemId: string) => {
    if (isReadOnly || importing) return;
    setSelectedGroupItems((prev) => {
      const currentSet = prev[groupId] ? new Set(prev[groupId]) : new Set<string>();
      if (currentSet.has(itemId)) {
        currentSet.delete(itemId);
      } else {
        currentSet.add(itemId);
      }
      const next = { ...prev };
      if (currentSet.size === 0) {
        delete next[groupId];
      } else {
        next[groupId] = currentSet;
      }
      return next;
    });
  };

  const toggleExpandGroup = (groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
        if (manualGroupTargetId === groupId) {
          setManualGroupTargetId(null);
        }
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  // Handle manual item creation (works in BOTH Import Items tab and inside any Group in Import Groups tab)
  const handleManualItemSubmit = async (targetGroup?: any | null) => {
    if (isReadOnly || savingManual) return;
    setError(null);

    const trimmedName = manualDraft.name.trim().toUpperCase();
    if (!trimmedName) {
      setError('Please enter an item name.');
      return;
    }

    if (!companyId) {
      setError('No active workspace selected.');
      return;
    }

    setSavingManual(true);
    try {
      const masterId = await createNewMasterId(companyId, 'stock_items');
      const rateNum = toStorageValue(manualDraft.selling_price);
      const stockNum = toStorageValue(manualDraft.in_stock);

      const itemPayload: Record<string, any> = {
        name: trimmedName,
        hsn: manualDraft.hsn.trim().toUpperCase() || null,
        sku: null,
        unit: manualDraft.unit || 'PCS',
        in_stock: stockNum,
        rate: rateNum,
        selling_price: rateNum,
        tax_rate: 18,
        kg_per_bag: 0,
        master_id: masterId,
        ...(targetGroup?.id ? { group_id: targetGroup.id } : {})
      };

      const res = await saveStockItemRecord({
        companyId,
        itemData: itemPayload
      });

      if (res.error || !res.data?.id) {
        throw res.error || new Error('Unable to save new stock item.');
      }

      let savedItem = res.data;

      // Ensure group_id is persisted if created inside a group
      if (targetGroup?.id && String(savedItem.group_id || '') !== String(targetGroup.id)) {
        try {
          await supabase
            .from('stock_items')
            .update({ group_id: targetGroup.id })
            .eq('id', savedItem.id)
            .eq('company_id', companyId);
          savedItem = { ...savedItem, group_id: targetGroup.id };
        } catch {
          // non-fatal
        }
      }

      const newEntry: GodownImportedEntry = {
        itemId: String(savedItem.id),
        sourceType: targetGroup?.id ? 'group' : 'direct',
        groupId: targetGroup?.id ? String(targetGroup.id) : null,
        groupName: targetGroup?.name || null,
        addedAt: new Date().toISOString()
      };

      await onItemCreated(savedItem, newEntry);
      setManualDraft(EMPTY_MANUAL_DRAFT);
      if (targetGroup?.id) {
        setManualGroupTargetId(null);
        setShowGroupToolbarManualForm(false);
      } else {
        setShowDirectManualForm(false);
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to add manual item.');
    } finally {
      setSavingManual(false);
    }
  };

  // Commit import from active tab
  const handleConfirmImport = async () => {
    if (isReadOnly || importing || !godown) return;
    setError(null);
    const now = new Date().toISOString();
    const entriesToAdd: GodownImportedEntry[] = [];

    if (activeTab === 'items') {
      if (selectedDirectIds.size === 0) return;
      selectedDirectIds.forEach((itemId) => {
        if (!existingByItemId.has(itemId)) {
          entriesToAdd.push({
            itemId,
            sourceType: 'direct',
            groupId: null,
            groupName: null,
            addedAt: now
          });
        }
      });
    } else {
      if (groupSelectionSummary.totalItems === 0) return;
      Object.entries(selectedGroupItems).forEach(([groupId, itemSet]) => {
        const gName = groupNameById.get(groupId) || null;
        itemSet.forEach((itemId) => {
          if (!existingByItemId.has(itemId)) {
            entriesToAdd.push({
              itemId,
              sourceType: 'group',
              groupId,
              groupName: gName,
              addedAt: now
            });
          }
        });
      });
    }

    if (entriesToAdd.length === 0) return;

    setImporting(true);
    try {
      await onImportEntries(entriesToAdd);
      if (activeTab === 'items') {
        setSelectedDirectIds(new Set());
      } else {
        setSelectedGroupItems({});
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to import selected items into godown.');
    } finally {
      setImporting(false);
    }
  };

  const renderManualEntryForm = (
    targetGroup?: any | null,
    options?: { allowGroupSelect?: boolean }
  ) => {
    const resolvedGroup = options?.allowGroupSelect
      ? stockGroups.find((g) => String(g.id) === String(manualSelectedGroupId)) || stockGroups[0] || null
      : targetGroup || null;

    return (
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            {options?.allowGroupSelect
              ? 'Enter New Item Manually into a Stock Group'
              : resolvedGroup
              ? `Enter New Item Manually into ${resolvedGroup.name}`
              : 'Enter New Item Manually into Godown'}
          </span>
          <button
            type="button"
            onClick={() => {
              setManualDraft(EMPTY_MANUAL_DRAFT);
              if (options?.allowGroupSelect) setShowGroupToolbarManualForm(false);
              else if (targetGroup) setManualGroupTargetId(null);
              else setShowDirectManualForm(false);
            }}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            title="Close manual entry"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {options?.allowGroupSelect && stockGroups.length > 0 && (
          <div className="max-w-xs space-y-1">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Select Stock Group *
            </label>
            <select
              value={resolvedGroup?.id ? String(resolvedGroup.id) : ''}
              onChange={(e) => setManualSelectedGroupId(e.target.value)}
              className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
            >
              {stockGroups.map((g) => (
                <option key={g.id} value={String(g.id)}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>
        )}

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
        <div className="sm:col-span-4 space-y-1">
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Item Name *
          </label>
          <input
            type="text"
            value={manualDraft.name}
            onChange={(e) => setManualDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="e.g. COPPER WIRE 2MM"
            className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
          />
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            HSN / SKU
          </label>
          <input
            type="text"
            value={manualDraft.hsn}
            onChange={(e) => setManualDraft((d) => ({ ...d, hsn: e.target.value }))}
            placeholder="Optional"
            className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
          />
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Unit
          </label>
          <select
            value={manualDraft.unit}
            onChange={(e) => setManualDraft((d) => ({ ...d, unit: e.target.value }))}
            className="w-full h-9 px-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary"
          >
            {COMMON_UNITS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Opening Stock
          </label>
          <input
            type="number"
            step="any"
            min="0"
            value={manualDraft.in_stock}
            onChange={(e) => setManualDraft((d) => ({ ...d, in_stock: e.target.value }))}
            placeholder="0"
            className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-primary"
          />
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
            Rate
          </label>
          <input
            type="number"
            step="any"
            min="0"
            value={manualDraft.selling_price}
            onChange={(e) => setManualDraft((d) => ({ ...d, selling_price: e.target.value }))}
            placeholder="0.00"
            className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-primary"
          />
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={savingManual}
          onClick={() => {
            setManualDraft(EMPTY_MANUAL_DRAFT);
            if (options?.allowGroupSelect) setShowGroupToolbarManualForm(false);
            else if (targetGroup) setManualGroupTargetId(null);
            else setShowDirectManualForm(false);
          }}
          className="h-8 px-3 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={savingManual || !manualDraft.name.trim() || (Boolean(options?.allowGroupSelect) && !resolvedGroup)}
          onClick={() => handleManualItemSubmit(resolvedGroup)}
          className="h-8 px-3.5 bg-primary text-white hover:bg-primary-dark rounded text-xs font-medium flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          {savingManual ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          <span>{resolvedGroup ? 'Add to Group & Godown' : 'Add to Godown'}</span>
        </button>
      </div>
    </div>
    );
  };

  const selectedCountForActiveTab =
    activeTab === 'items' ? selectedDirectIds.size : groupSelectionSummary.totalItems;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (importing || savingManual) return;
        onClose();
      }}
      title={godown ? `${godown.name} — Import Stock` : 'Import to Godown'}
      maxWidth="max-w-4xl"
      skipEscWarning={true}
    >
      <div className="bg-white dark:bg-slate-900">
        {/* Top Two-Tab Bar: Import Items | Import Groups */}
        <div className="px-6 pt-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab('items');
                setError(null);
              }}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center gap-2 cursor-pointer ${
                activeTab === 'items'
                  ? 'border-primary text-primary'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Import Items</span>
              <span className="font-mono text-[11px] opacity-75">({stockItems.length})</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('groups');
                setError(null);
              }}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center gap-2 cursor-pointer ${
                activeTab === 'groups'
                  ? 'border-primary text-primary'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Import Groups</span>
              <span className="font-mono text-[11px] opacity-75">({stockGroups.length})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onSwitchToView}
            className="mb-2 sm:mb-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            <span>View Godown ({existingEntries.length})</span>
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* TAB 1: IMPORT ITEMS (Items List Only — No Groups List) */}
          {activeTab === 'items' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative w-full sm:max-w-sm">
                  <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    placeholder="Search items by name, alias, SKU, or HSN..."
                    className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        setManualGroupTargetId(null);
                        setManualDraft(EMPTY_MANUAL_DRAFT);
                        setShowDirectManualForm((prev) => !prev);
                      }}
                      className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-primary hover:text-primary font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Item Manually</span>
                    </button>
                  )}

                  {selectableVisibleItems.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSelectAllDirect}
                      className="text-primary hover:underline font-medium cursor-pointer"
                    >
                      {allVisibleDirectSelected
                        ? 'Clear Visible'
                        : `Select All (${selectableVisibleItems.length})`}
                    </button>
                  )}

                  {selectedDirectIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDirectIds(new Set())}
                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium cursor-pointer"
                    >
                      Clear ({selectedDirectIds.size})
                    </button>
                  )}
                </div>
              </div>

              {showDirectManualForm && !isReadOnly && renderManualEntryForm(null)}

              {loadingData && stockItems.length === 0 ? (
                <div className="h-52 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-primary" />
                </div>
              ) : stockItems.length === 0 ? (
                <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-xl py-12 px-6 text-center space-y-2.5 bg-slate-50/50 dark:bg-slate-800/20">
                  <Package className="w-6 h-6 text-slate-400 mx-auto" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    No Stock Items Available
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                    Use Add Item Manually above to enter a new item directly into this godown.
                  </p>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl">
                  No stock items match "{itemSearch}".
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 max-h-[44vh] overflow-y-auto custom-scrollbar">
                  <table className="w-full text-left border-collapse min-w-[560px]">
                    <thead className="sticky top-0 z-10">
                      <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                        <th className="py-3 px-4 w-12 text-center">Select</th>
                        <th className="py-3 px-4">Item Name</th>
                        <th className="py-3 px-4">HSN / SKU</th>
                        <th className="py-3 px-4 text-right">Stock</th>
                        <th className="py-3 px-4 text-right">Rate</th>
                        <th className="py-3 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
                      {filteredItems.map((item) => {
                        const idStr = String(item.id);
                        const existingEntry = existingByItemId.get(idStr);
                        const isAlreadyInGodown = Boolean(existingEntry);
                        const isSelected = selectedDirectIds.has(idStr);
                        const existingGroupLabel =
                          existingEntry?.sourceType === 'group'
                            ? groupNameById.get(String(existingEntry.groupId || '')) ||
                              existingEntry.groupName ||
                              'Group'
                            : null;

                        return (
                          <tr
                            key={item.id}
                            onClick={() => {
                              if (!isAlreadyInGodown && !isReadOnly && !importing) {
                                toggleDirectItem(idStr);
                              }
                            }}
                            className={`transition-colors select-none ${
                              isAlreadyInGodown
                                ? 'bg-slate-50/70 dark:bg-slate-800/30 opacity-65 cursor-not-allowed'
                                : isSelected
                                ? 'bg-primary/10 dark:bg-primary/20 cursor-pointer'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                            }`}
                          >
                            <td className="py-3 px-4 text-center">
                              <div
                                className={`w-4 h-4 mx-auto rounded border flex items-center justify-center ${
                                  isAlreadyInGodown
                                    ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400'
                                    : isSelected
                                    ? 'bg-primary border-primary text-white'
                                    : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600'
                                }`}
                              >
                                {(isSelected || isAlreadyInGodown) && (
                                  <Check className="w-3 h-3 stroke-[3]" />
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900 dark:text-white uppercase">
                                {item.name}
                              </div>
                              {item.alias && (
                                <div className="text-[11px] text-slate-400 mt-0.5">{item.alias}</div>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                              {item.hsn || item.sku || '-'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                              {Number(item.in_stock || 0)} {item.unit || 'PCS'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {formatCurrency(item.selling_price || item.rate || 0)}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {isAlreadyInGodown ? (
                                existingGroupLabel ? (
                                  <span className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
                                    In Group: {existingGroupLabel}
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                    Imported
                                  </span>
                                )
                              ) : (
                                <span className="text-[11px] text-slate-400">Available</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: IMPORT GROUPS (Whole Group Checkbox + Select Each Items + Manual Entry inside Groups) */}
          {activeTab === 'groups' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative w-full sm:max-w-sm">
                  <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    value={groupSearch}
                    onChange={(e) => setGroupSearch(e.target.value)}
                    placeholder="Search stock groups or items inside groups..."
                    className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {!isReadOnly && stockGroups.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowDirectManualForm(false);
                        setManualGroupTargetId(null);
                        setManualDraft(EMPTY_MANUAL_DRAFT);
                        if (!manualSelectedGroupId && stockGroups[0]?.id) {
                          setManualSelectedGroupId(String(stockGroups[0].id));
                        }
                        setShowGroupToolbarManualForm((prev) => !prev);
                      }}
                      className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-primary hover:text-primary font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Item Manually</span>
                    </button>
                  )}

                  {groupSelectionSummary.totalItems > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedGroupItems({})}
                      className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium cursor-pointer"
                    >
                      Clear Selection ({groupSelectionSummary.totalItems})
                    </button>
                  )}
                </div>
              </div>

              {showGroupToolbarManualForm &&
                !isReadOnly &&
                stockGroups.length > 0 &&
                renderManualEntryForm(null, { allowGroupSelect: true })}

              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Check a group box to import the entire group, or click{' '}
                <strong className="text-slate-700 dark:text-slate-200">Select Each Items</strong> to
                pick specific items or manually enter an item inside that group.
              </p>

              {loadingData && stockGroups.length === 0 ? (
                <div className="h-52 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-primary" />
                </div>
              ) : stockGroups.length === 0 ? (
                <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-xl py-12 px-6 text-center space-y-2 bg-slate-50/50 dark:bg-slate-800/20">
                  <FolderPlus className="w-6 h-6 text-slate-400 mx-auto" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    No Stock Groups Found
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                    Create stock groups in the Stock Groups section first, then import whole groups
                    or individual group items here.
                  </p>
                </div>
              ) : filteredGroups.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl">
                  No stock groups match "{groupSearch}".
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[46vh] overflow-y-auto custom-scrollbar pr-0.5">
                  {filteredGroups.map((group) => {
                    const gid = String(group.id);
                    const groupItems = itemsByGroupId.get(gid) || [];
                    const alreadyInGodownItems = groupItems.filter((it) =>
                      existingByItemId.has(String(it.id))
                    );
                    const selectableItems = groupItems.filter(
                      (it) => !existingByItemId.has(String(it.id))
                    );
                    const selectedSet = selectedGroupItems[gid] || new Set<string>();
                    const selectedCount = selectedSet.size;
                    const allSelectableSelected =
                      selectableItems.length > 0 &&
                      selectableItems.every((it) => selectedSet.has(String(it.id)));
                    const isPartiallySelected =
                      selectedCount > 0 && !allSelectableSelected;
                    const allAlreadyImported =
                      groupItems.length > 0 && selectableItems.length === 0;
                    const isExpanded = expandedGroupIds.has(gid);
                    const showManualForGroup = manualGroupTargetId === gid;

                    return (
                      <div
                        key={gid}
                        className={`border rounded-xl overflow-hidden transition-colors ${
                          allSelectableSelected || isPartiallySelected
                            ? 'border-primary/50 bg-primary/[0.03] dark:bg-primary/[0.07]'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                        }`}
                      >
                        {/* Group Row Header */}
                        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-start sm:items-center gap-3 min-w-0">
                            {/* Whole Group Checkbox */}
                            <button
                              type="button"
                              disabled={isReadOnly || importing || selectableItems.length === 0}
                              onClick={() => toggleWholeGroup(group)}
                              title={
                                groupItems.length === 0
                                  ? 'No items in this group yet'
                                  : allAlreadyImported
                                  ? 'All items in this group are already imported'
                                  : 'Select whole group for import'
                              }
                              className={`mt-0.5 sm:mt-0 w-4 h-4 shrink-0 rounded border flex items-center justify-center transition-colors ${
                                allAlreadyImported
                                  ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600 text-slate-500 cursor-not-allowed'
                                  : allSelectableSelected
                                  ? 'bg-primary border-primary text-white cursor-pointer'
                                  : isPartiallySelected
                                  ? 'bg-primary/20 border-primary text-primary cursor-pointer'
                                  : selectableItems.length === 0
                                  ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 cursor-not-allowed'
                                  : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 hover:border-primary cursor-pointer'
                              }`}
                            >
                              {(allSelectableSelected || allAlreadyImported) && (
                                <Check className="w-3 h-3 stroke-[3]" />
                              )}
                              {isPartiallySelected && <Minus className="w-3 h-3 stroke-[3]" />}
                            </button>

                            <div className="min-w-0">
                              <div className="flex items-center flex-wrap gap-2">
                                <span className="text-xs font-bold text-slate-900 dark:text-white uppercase truncate">
                                  {group.name}
                                </span>
                                {allAlreadyImported && (
                                  <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                    All Imported
                                  </span>
                                )}
                                {!allAlreadyImported && allSelectableSelected && (
                                  <span className="text-[11px] font-medium text-primary">
                                    Whole Group Selected ({selectedCount})
                                  </span>
                                )}
                                {isPartiallySelected && (
                                  <span className="text-[11px] font-medium text-primary">
                                    {selectedCount} of {selectableItems.length} selected
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center flex-wrap gap-x-2 gap-y-0.5">
                                <span>
                                  Parent: {group.parent || group.parent_group || 'Primary'}
                                </span>
                                <span>•</span>
                                <span className="font-mono">
                                  {groupItems.length}{' '}
                                  {groupItems.length === 1 ? 'item' : 'items'}
                                </span>
                                {alreadyInGodownItems.length > 0 && !allAlreadyImported && (
                                  <>
                                    <span>•</span>
                                    <span className="text-teal-600 dark:text-teal-400">
                                      {alreadyInGodownItems.length} already in godown
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Select Each Items Button */}
                          <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                            <button
                              type="button"
                              onClick={() => toggleExpandGroup(gid)}
                              className={`px-3 py-1.5 rounded-md border text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                                isExpanded
                                  ? 'border-primary text-primary bg-primary/5 dark:bg-primary/15'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800'
                              }`}
                            >
                              <ListChecks className="w-3.5 h-3.5" />
                              <span>Select Each Items</span>
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Expanded Insider Items Custom Picker */}
                        {isExpanded && (
                          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 px-4 py-3 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                                Items inside {group.name}
                              </span>

                              <div className="flex items-center gap-3 text-xs">
                                {!isReadOnly && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowDirectManualForm(false);
                                      setManualDraft(EMPTY_MANUAL_DRAFT);
                                      setManualGroupTargetId((prev) =>
                                        prev === gid ? null : gid
                                      );
                                    }}
                                    className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-primary hover:text-primary flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    <span>Add Item Manually</span>
                                  </button>
                                )}

                                {selectableItems.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleWholeGroup(group)}
                                    className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
                                  >
                                    {allSelectableSelected ? 'Deselect All' : 'Select All'}
                                  </button>
                                )}
                              </div>
                            </div>

                            {showManualForGroup && !isReadOnly && renderManualEntryForm(group)}

                            {groupItems.length === 0 ? (
                              <div className="py-5 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
                                No items in this group yet. Use{' '}
                                <strong className="text-slate-700 dark:text-slate-300">
                                  Add Item Manually
                                </strong>{' '}
                                to enter an item directly into this group and godown.
                              </div>
                            ) : (
                              <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-900">
                                <table className="w-full text-left border-collapse">
                                  <thead>
                                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                                      <th className="py-2 px-3 w-10 text-center">Select</th>
                                      <th className="py-2 px-3">Item Name</th>
                                      <th className="py-2 px-3">HSN / SKU</th>
                                      <th className="py-2 px-3 text-right">Stock</th>
                                      <th className="py-2 px-3 text-right">Status</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
                                    {groupItems.map((item) => {
                                      const itemIdStr = String(item.id);
                                      const existingEntry = existingByItemId.get(itemIdStr);
                                      const isAlreadyInGodown = Boolean(existingEntry);
                                      const isChecked = selectedSet.has(itemIdStr);

                                      return (
                                        <tr
                                          key={itemIdStr}
                                          onClick={() => {
                                            if (!isAlreadyInGodown && !isReadOnly && !importing) {
                                              toggleGroupItem(gid, itemIdStr);
                                            }
                                          }}
                                          className={`transition-colors select-none ${
                                            isAlreadyInGodown
                                              ? 'bg-slate-50/70 dark:bg-slate-800/30 opacity-65 cursor-not-allowed'
                                              : isChecked
                                              ? 'bg-primary/10 dark:bg-primary/20 cursor-pointer'
                                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                                          }`}
                                        >
                                          <td className="py-2.5 px-3 text-center">
                                            <div
                                              className={`w-4 h-4 mx-auto rounded border flex items-center justify-center ${
                                                isAlreadyInGodown
                                                  ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600 text-slate-500'
                                                  : isChecked
                                                  ? 'bg-primary border-primary text-white'
                                                  : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600'
                                              }`}
                                            >
                                              {(isChecked || isAlreadyInGodown) && (
                                                <Check className="w-3 h-3 stroke-[3]" />
                                              )}
                                            </div>
                                          </td>
                                          <td className="py-2.5 px-3">
                                            <div className="font-semibold text-slate-900 dark:text-white uppercase">
                                              {item.name}
                                            </div>
                                            {item.alias && (
                                              <div className="text-[11px] text-slate-400">
                                                {item.alias}
                                              </div>
                                            )}
                                          </td>
                                          <td className="py-2.5 px-3 font-mono text-slate-500 dark:text-slate-400">
                                            {item.hsn || item.sku || '-'}
                                          </td>
                                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                            {Number(item.in_stock || 0)} {item.unit || 'PCS'}
                                          </td>
                                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                            {isAlreadyInGodown ? (
                                              <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                                Imported
                                              </span>
                                            ) : (
                                              <span className="text-[11px] text-slate-400">
                                                Available
                                              </span>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Footer Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {activeTab === 'items' ? (
                selectedDirectIds.size > 0 ? (
                  <span>
                    <strong className="font-mono text-slate-900 dark:text-white">
                      {selectedDirectIds.size}
                    </strong>{' '}
                    {selectedDirectIds.size === 1 ? 'item' : 'items'} selected for direct import
                  </span>
                ) : (
                  <span className="text-slate-400">No items selected</span>
                )
              ) : groupSelectionSummary.totalItems > 0 ? (
                <span>
                  <strong className="font-mono text-slate-900 dark:text-white">
                    {groupSelectionSummary.groupCount}
                  </strong>{' '}
                  {groupSelectionSummary.groupCount === 1 ? 'group' : 'groups'} •{' '}
                  <strong className="font-mono text-slate-900 dark:text-white">
                    {groupSelectionSummary.totalItems}
                  </strong>{' '}
                  {groupSelectionSummary.totalItems === 1 ? 'item' : 'items'} selected
                </span>
              ) : (
                <span className="text-slate-400">No groups or items selected</span>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={importing || savingManual}
                onClick={onClose}
                className="h-9 px-4 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded-md disabled:opacity-50 cursor-pointer"
              >
                Close
              </button>

              <button
                type="button"
                disabled={selectedCountForActiveTab === 0 || importing || isReadOnly}
                onClick={handleConfirmImport}
                className="h-9 px-4 bg-primary text-white hover:bg-primary-dark rounded-md text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {importing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>
                  {selectedCountForActiveTab > 0
                    ? `Import ${selectedCountForActiveTab} ${
                        selectedCountForActiveTab === 1 ? 'Item' : 'Items'
                      }`
                    : activeTab === 'items'
                    ? 'Import Items'
                    : 'Import Groups'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default GodownImportModal;
