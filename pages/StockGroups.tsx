import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Plus,
  Edit,
  Trash2,
  FolderPlus,
  Loader2,
  Search,
  Lock,
  AlertCircle,
  Package,
  Check,
  X
} from 'lucide-react';
import {
  getActiveCompanyId,
  sortTransactionsNewestFirst,
  fetchStockItemsWithBalance,
  formatCurrency
} from '../utils/helpers';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { useLicense } from '../context/LicenseContext';
import { useCompany } from '../context/CompanyContext';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { TableAnimationOverlay } from '../components/TableAnimationOverlay';

export const StockGroups = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { activeCompany, loading: companyLoading } = useCompany();
  const activeCid = activeCompany?.id || getActiveCompanyId();

  const [groups, setGroups] = useState<any[]>([]);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [stockItemsLoading, setStockItemsLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [groupName, setGroupName] = useState('');
  const [parentGroup, setParentGroup] = useState('Primary');
  const [description, setDescription] = useState('');

  // Popup 1: Group Items Viewer Modal
  const [viewingGroup, setViewingGroup] = useState<any | null>(null);
  const [groupItemSearch, setGroupItemSearch] = useState('');
  const [groupModalError, setGroupModalError] = useState<string | null>(null);
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);

  // Popup 2: Add Items from Stock Register (Multi-Select Picker)
  const [isAddItemModalOpen, setIsAddItemModalOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [addingItems, setAddingItems] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; group: any | null }>({
    isOpen: false,
    group: null
  });

  const modalBusyRef = useRef(false);
  modalBusyRef.current = isModalOpen;

  const loadDataRef = useRef<(opts?: { silent?: boolean }) => Promise<void>>(async () => {});
  const rowAnim = useRowAnimations<any>({
    setItems: setGroups,
    onSilentSync: () => loadDataRef.current({ silent: true }),
  });

  const loadStockItems = async (cid: string, options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setStockItemsLoading(true);
    }
    try {
      const itemsWithBalance = await fetchStockItemsWithBalance(cid);
      setStockItems(itemsWithBalance || []);
    } catch (err) {
      console.error('Error loading stock items for stock groups:', err);
    } finally {
      if (!options?.silent) {
        setStockItemsLoading(false);
      }
    }
  };

  const loadData = async (options?: { silent?: boolean }) => {
    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) {
      setGroups([]);
      setStockItems([]);
      if (!options?.silent) setLoading(false);
      return;
    }

    if (!options?.silent) {
      setLoading(true);
    }
    setPageError(null);

    try {
      const [groupsRes] = await Promise.all([
        supabase
          .from('stock_groups')
          .select('*')
          .eq('company_id', cid)
          .not('is_deleted', 'is', true)
          .order('created_at', { ascending: false })
          .order('name', { ascending: true }),
        loadStockItems(cid, { silent: options?.silent })
      ]);

      if (groupsRes.error) throw groupsRes.error;

      const sorted = sortTransactionsNewestFirst(groupsRes.data || []);
      if (options?.silent && rowAnim.queueSilentSyncIfAnimating()) {
        return;
      }
      setGroups(sorted);
    } catch (err: any) {
      console.error('Error loading stock groups:', err);
      setPageError(err?.message || 'Failed to load stock groups for the current workspace.');
      if (!options?.silent) {
        setGroups([]);
      }
    } finally {
      if (!options?.silent) {
        setLoading(false);
      }
    }
  };
  loadDataRef.current = loadData;

  useEffect(() => {
    if (companyLoading) return;
    setViewingGroup(null);
    setIsAddItemModalOpen(false);
    setSelectedItemIds(new Set());
    loadData();
    const handleRefresh = () => {
      if (modalBusyRef.current || rowAnim.queueSilentSyncIfAnimating()) return;
      loadData({ silent: true });
    };
    window.addEventListener('appSettingsChanged', handleRefresh);
    window.addEventListener('workspaceSynced', handleRefresh);
    window.addEventListener('stockUpdated', handleRefresh);
    return () => {
      window.removeEventListener('appSettingsChanged', handleRefresh);
      window.removeEventListener('workspaceSynced', handleRefresh);
      window.removeEventListener('stockUpdated', handleRefresh);
    };
  }, [activeCid, companyLoading]);

  // Keep viewingGroup metadata synced if renamed/edited
  useEffect(() => {
    if (!viewingGroup) return;
    const latest = groups.find((g) => String(g.id) === String(viewingGroup.id));
    if (!latest) {
      setViewingGroup(null);
      setIsAddItemModalOpen(false);
    } else if (latest !== viewingGroup) {
      setViewingGroup(latest);
    }
  }, [groups]);

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>();
    groups.forEach((g) => {
      if (g?.id) map.set(String(g.id), g.name);
    });
    return map;
  }, [groups]);

  const itemCountByGroupId = useMemo(() => {
    const counts = new Map<string, number>();
    stockItems.forEach((item) => {
      if (item?.group_id) {
        const key = String(item.group_id);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    });
    return counts;
  }, [stockItems]);

  const currentGroupItems = useMemo(() => {
    if (!viewingGroup?.id) return [];
    const gid = String(viewingGroup.id);
    const q = groupItemSearch.trim().toLowerCase();
    return stockItems.filter((item) => {
      if (String(item.group_id || '') !== gid) return false;
      if (!q) return true;
      return (
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.alias || '').toLowerCase().includes(q) ||
        String(item.sku || '').toLowerCase().includes(q) ||
        String(item.hsn || '').toLowerCase().includes(q)
      );
    });
  }, [stockItems, viewingGroup, groupItemSearch]);

  const totalItemsInViewingGroup = useMemo(() => {
    if (!viewingGroup?.id) return 0;
    return itemCountByGroupId.get(String(viewingGroup.id)) || 0;
  }, [viewingGroup, itemCountByGroupId]);

  // Picker items: show items not yet in this group first, then already-in-group items
  const filteredPickerItems = useMemo(() => {
    if (!viewingGroup?.id) return [];
    const gid = String(viewingGroup.id);
    const q = pickerSearch.trim().toLowerCase();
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
      const aInGroup = String(a.group_id || '') === gid ? 1 : 0;
      const bInGroup = String(b.group_id || '') === gid ? 1 : 0;
      if (aInGroup !== bInGroup) return aInGroup - bInGroup;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [stockItems, viewingGroup, pickerSearch]);

  const selectableFilteredPickerItems = useMemo(() => {
    if (!viewingGroup?.id) return [];
    const gid = String(viewingGroup.id);
    return filteredPickerItems.filter((item) => String(item.group_id || '') !== gid);
  }, [filteredPickerItems, viewingGroup]);

  const allVisibleSelected = useMemo(() => {
    if (selectableFilteredPickerItems.length === 0) return false;
    return selectableFilteredPickerItems.every((item) => selectedItemIds.has(String(item.id)));
  }, [selectableFilteredPickerItems, selectedItemIds]);

  const resetForm = () => {
    setEditingGroup(null);
    setGroupName('');
    setParentGroup('Primary');
    setDescription('');
    setFormError(null);
  };

  const openCreateModal = () => {
    if (isReadOnly) return;
    resetForm();
    setIsModalOpen(true);
  };

  const openGroupItemsModal = (group: any) => {
    setViewingGroup(group);
    setGroupItemSearch('');
    setGroupModalError(null);
    const cid = activeCompany?.id || getActiveCompanyId();
    if (cid) {
      loadStockItems(cid, { silent: stockItems.length > 0 });
    }
  };

  const openAddItemPicker = () => {
    if (isReadOnly || !viewingGroup) return;
    setPickerSearch('');
    setSelectedItemIds(new Set());
    setPickerError(null);
    setIsAddItemModalOpen(true);
    const cid = activeCompany?.id || getActiveCompanyId();
    if (cid) {
      loadStockItems(cid, { silent: stockItems.length > 0 });
    }
  };

  const toggleItemSelection = (itemId: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        selectableFilteredPickerItems.forEach((item) => next.delete(String(item.id)));
      } else {
        selectableFilteredPickerItems.forEach((item) => next.add(String(item.id)));
      }
      return next;
    });
  };

  const handleAddSelectedItemsToGroup = async () => {
    if (addingItems || isReadOnly || !viewingGroup?.id) return;
    const idsToAdd = Array.from(selectedItemIds);
    if (idsToAdd.length === 0) return;

    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) {
      setPickerError('No active workspace selected.');
      return;
    }

    setAddingItems(true);
    setPickerError(null);

    try {
      const { error } = await supabase
        .from('stock_items')
        .update({ group_id: viewingGroup.id })
        .in('id', idsToAdd)
        .eq('company_id', cid);

      if (error) throw error;

      const addedSet = new Set(idsToAdd.map(String));
      setStockItems((prev) =>
        prev.map((item) =>
          addedSet.has(String(item.id)) ? { ...item, group_id: viewingGroup.id } : item
        )
      );

      setSelectedItemIds(new Set());
      setPickerSearch('');
      setIsAddItemModalOpen(false);
      window.dispatchEvent(new Event('stockUpdated'));
    } catch (err: any) {
      console.error('Error adding items to stock group:', err);
      setPickerError(err?.message || 'Failed to add selected items to the group.');
    } finally {
      setAddingItems(false);
    }
  };

  const handleRemoveItemFromGroup = async (item: any) => {
    if (isReadOnly || !viewingGroup?.id || removingItemId) return;
    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) return;

    const itemIdStr = String(item.id);
    setRemovingItemId(itemIdStr);
    setGroupModalError(null);

    try {
      const { error } = await supabase
        .from('stock_items')
        .update({ group_id: null })
        .eq('id', item.id)
        .eq('company_id', cid);

      if (error) throw error;

      setStockItems((prev) =>
        prev.map((it) => (String(it.id) === itemIdStr ? { ...it, group_id: null } : it))
      );
      window.dispatchEvent(new Event('stockUpdated'));
    } catch (err: any) {
      console.error('Error removing item from stock group:', err);
      setGroupModalError(err?.message || 'Failed to remove item from this group.');
    } finally {
      setRemovingItemId(null);
    }
  };

  useEffect(() => {
    if (location.state && (location.state as any).createNew) {
      if (!isReadOnly) {
        resetForm();
        setIsModalOpen(true);
      }
    }
  }, [location.state, isReadOnly]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    if (isReadOnly) {
      setFormError('Evaluation license expired. Read-only mode.');
      return;
    }
    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) {
      setFormError('No active workspace selected.');
      return;
    }
    const normalizedName = groupName.trim().toUpperCase();
    if (!normalizedName) {
      setFormError('Stock group name is mandatory.');
      return;
    }

    setSaving(true);
    const payload = {
      name: normalizedName,
      parent: parentGroup || 'Primary',
      description: description.trim() || null,
      company_id: cid,
      is_deleted: false
    };

    try {
      const targetEditing = editingGroup;
      let savedRow: any = null;

      await rowAnim.withLocalMutation(async () => {
        if (targetEditing?.id) {
          const { data, error } = await supabase
            .from('stock_groups')
            .update(payload)
            .eq('id', targetEditing.id)
            .eq('company_id', cid)
            .select()
            .single();
          if (error) throw error;
          savedRow = data || { ...targetEditing, ...payload };
        } else {
          const { data, error } = await supabase
            .from('stock_groups')
            .insert([payload])
            .select()
            .single();
          if (error) throw error;
          savedRow = data;
        }
      });

      rowAnim.markMutationSuppress(1500);

      if (isSaveAndNew) {
        resetForm();
      } else {
        setIsModalOpen(false);
        resetForm();
      }

      if (savedRow) {
        if (targetEditing?.id) {
          const prevRow = groups.find((g) => String(g.id) === String(targetEditing.id)) || targetEditing;
          rowAnim.triggerEdit(savedRow.id, prevRow, savedRow);
        } else {
          rowAnim.triggerAdd(savedRow);
        }
      } else {
        await loadData({ silent: true });
      }

      window.dispatchEvent(new Event('appSettingsChanged'));
    } catch (err: any) {
      console.error('Error saving stock group:', err);
      setFormError(err?.message || 'Failed to save stock group to database.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (isReadOnly || !deleteDialog.group) return;
    const item = deleteDialog.group;
    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) return;
    setDeleteDialog({ isOpen: false, group: null });
    setPageError(null);

    try {
      await rowAnim.withLocalMutation(async () => {
        const { error } = await supabase
          .from('stock_groups')
          .update({ is_deleted: true })
          .eq('id', item.id)
          .eq('company_id', cid);
        if (error) throw error;
        rowAnim.triggerDelete(item.id, filtered);
      });
      rowAnim.markMutationSuppress(1500);
      window.dispatchEvent(new Event('appSettingsChanged'));
    } catch (err: any) {
      console.error('Error deleting stock group:', err);
      setPageError(err?.message || 'Failed to delete stock group.');
    }
  };

  const filtered = groups.filter((g) => {
    const q = searchQuery.toLowerCase();
    const parentVal = (g.parent || g.parent_group || 'Primary').toLowerCase();
    return (
      g.name?.toLowerCase().includes(q) ||
      parentVal.includes(q) ||
      (g.description || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {/* Create / Edit Stock Group Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setFormError(null);
        }}
        title={editingGroup ? 'Edit Stock Group' : 'Create Stock Group'}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSubmit} className="p-6 space-y-6 bg-white dark:bg-slate-900">
          {formError && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Primary Group Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Stock Group Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g. ELECTRONICS, RAW MATERIALS"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Parent Group
              </label>
              <select
                value={parentGroup}
                onChange={(e) => setParentGroup(e.target.value)}
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary"
              >
                <option value="Primary">Primary</option>
                {groups
                  .filter((g) => g.id !== editingGroup?.id)
                  .map((g: any) => (
                    <option key={g.id} value={g.name}>
                      {g.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* Remark / Description Section */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Description / Remark
            </label>
            <textarea
              rows={3}
              placeholder="Enter category notes, storage guidelines, or classification details..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full p-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs resize-none h-28 focus:border-primary"
            />
          </div>

          {/* Action Buttons Horizontal Bar */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-6 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setIsModalOpen(false);
                setFormError(null);
              }}
              disabled={saving}
              className="h-10 px-4 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              Discard
            </button>

            <button
              type="submit"
              onClick={() => setIsSaveAndNew(false)}
              disabled={saving}
              className="h-10 px-5 bg-primary text-white hover:bg-primary-dark text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving && !isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{editingGroup ? 'Update Group' : 'Save'}</span>
            </button>

            <button
              type="submit"
              onClick={() => setIsSaveAndNew(true)}
              disabled={saving}
              className="h-10 px-5 bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-900 dark:hover:bg-slate-600 text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving && isSaveAndNew && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Save & New</span>
            </button>
          </div>
        </form>
      </Modal>

      {/* Popup 1: Stock Group Items Modal */}
      <Modal
        isOpen={!!viewingGroup}
        onClose={() => {
          setViewingGroup(null);
          setGroupItemSearch('');
          setGroupModalError(null);
        }}
        title={viewingGroup ? `${viewingGroup.name} — Items` : 'Stock Group Items'}
        maxWidth="max-w-4xl"
        skipEscWarning={true}
      >
        <div className="p-6 space-y-5 bg-white dark:bg-slate-900">
          {groupModalError && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{groupModalError}</span>
            </div>
          )}

          {/* Group Summary & Add Item Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Parent Group:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {viewingGroup?.parent || viewingGroup?.parent_group || 'Primary'}
                  </strong>
                </span>
                <span>•</span>
                <span>
                  Items Added:{' '}
                  <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                    {totalItemsInViewingGroup}
                  </strong>
                </span>
              </div>
              {viewingGroup?.description && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {viewingGroup.description}
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={isReadOnly}
              onClick={openAddItemPicker}
              className={`shrink-0 px-4 py-2 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm ${
                isReadOnly
                  ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                  : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
              }`}
              title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'Add items from Stock Register'}
            >
              {isReadOnly ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>Add Item</span>
            </button>
          </div>

          {/* Search inside group */}
          {totalItemsInViewingGroup > 0 && (
            <div className="relative w-full sm:max-w-xs">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={groupItemSearch}
                onChange={(e) => setGroupItemSearch(e.target.value)}
                placeholder="Search items in this group..."
                className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
          )}

          {/* Items Table / Empty State */}
          {stockItemsLoading && stockItems.length === 0 ? (
            <div className="h-48 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : totalItemsInViewingGroup === 0 ? (
            <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-xl py-12 px-6 text-center space-y-3 bg-slate-50/60 dark:bg-slate-800/20">
              <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                <Package className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  No Items in {viewingGroup?.name}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Add items from your Stock Register to organize them under this stock group.
                </p>
              </div>
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={openAddItemPicker}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white hover:bg-primary-dark rounded-md text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Item</span>
                </button>
              )}
            </div>
          ) : currentGroupItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl">
              No items in this group match "{groupItemSearch}".
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 max-h-[50vh] overflow-y-auto custom-scrollbar">
              <table className="w-full text-left border-collapse min-w-[560px]">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    <th className="py-3 px-4 w-12 text-center border-r border-slate-200 dark:border-slate-700">Sr</th>
                    <th className="py-3 px-4">Item Name</th>
                    <th className="py-3 px-4">HSN / SKU</th>
                    <th className="py-3 px-4 text-right">Stock</th>
                    <th className="py-3 px-4 text-right">Rate</th>
                    {!isReadOnly && <th className="py-3 px-4 text-center w-24">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
                  {currentGroupItems.map((item, idx) => {
                    const isRemoving = removingItemId === String(item.id);
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 text-center font-mono text-slate-400 border-r border-slate-100 dark:border-slate-800">
                          {idx + 1}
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
                        {!isReadOnly && (
                          <td className="py-3 px-4 text-center">
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={() => handleRemoveItemFromGroup(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer"
                              title="Remove item from this group"
                            >
                              {isRemoving ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <X className="w-3 h-3" />
                              )}
                              <span>Remove</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setViewingGroup(null);
                setGroupItemSearch('');
                setGroupModalError(null);
              }}
              className="h-9 px-4 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded-md cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      {/* Popup 2: Add Items from Stock Register (Multi-Select) */}
      <Modal
        isOpen={isAddItemModalOpen}
        onClose={() => {
          if (addingItems) return;
          setIsAddItemModalOpen(false);
          setSelectedItemIds(new Set());
          setPickerSearch('');
          setPickerError(null);
        }}
        title={`Add Items to ${viewingGroup?.name || 'Stock Group'}`}
        maxWidth="max-w-4xl"
        skipEscWarning={true}
      >
        <div className="p-6 space-y-4 bg-white dark:bg-slate-900">
          {pickerError && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{pickerError}</span>
            </div>
          )}

          {/* Search & Bulk Select Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-sm">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                placeholder="Search stock register by name, alias, SKU, or HSN..."
                className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            <div className="flex items-center gap-3 text-xs">
              {selectableFilteredPickerItems.length > 0 && (
                <button
                  type="button"
                  onClick={toggleSelectAllVisible}
                  className="text-primary hover:underline font-medium cursor-pointer"
                >
                  {allVisibleSelected ? 'Clear Visible' : `Select All (${selectableFilteredPickerItems.length})`}
                </button>
              )}
              {selectedItemIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedItemIds(new Set())}
                  className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium cursor-pointer"
                >
                  Clear ({selectedItemIds.size})
                </button>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Click items from the Stock Register to select them, then click{' '}
            <strong className="text-slate-700 dark:text-slate-200">Add to Group</strong>.
          </p>

          {/* Stock Register List */}
          {stockItemsLoading && stockItems.length === 0 ? (
            <div className="h-56 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : stockItems.length === 0 ? (
            <div className="border border-dashed border-slate-200 dark:border-slate-800 rounded-xl py-12 px-6 text-center space-y-2">
              <Package className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                Stock Register is Empty
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create stock items in Stock Master first before adding them to a group.
              </p>
            </div>
          ) : filteredPickerItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl">
              No stock items match "{pickerSearch}".
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 max-h-[48vh] overflow-y-auto custom-scrollbar">
              <table className="w-full text-left border-collapse min-w-[560px]">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    <th className="py-3 px-4 w-12 text-center">Select</th>
                    <th className="py-3 px-4">Item Name</th>
                    <th className="py-3 px-4">HSN / SKU</th>
                    <th className="py-3 px-4 text-right">Stock</th>
                    <th className="py-3 px-4 text-right">Rate</th>
                    <th className="py-3 px-4 text-right">Group Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
                  {filteredPickerItems.map((item) => {
                    const idStr = String(item.id);
                    const isAlreadyInThisGroup =
                      Boolean(viewingGroup?.id) && String(item.group_id || '') === String(viewingGroup.id);
                    const isSelected = selectedItemIds.has(idStr);
                    const otherGroupName =
                      !isAlreadyInThisGroup && item.group_id
                        ? groupNameById.get(String(item.group_id)) || null
                        : null;

                    return (
                      <tr
                        key={item.id}
                        onClick={() => {
                          if (!isAlreadyInThisGroup && !addingItems) {
                            toggleItemSelection(idStr);
                          }
                        }}
                        className={`transition-colors select-none ${
                          isAlreadyInThisGroup
                            ? 'bg-slate-50/70 dark:bg-slate-800/30 opacity-60 cursor-not-allowed'
                            : isSelected
                            ? 'bg-primary/10 dark:bg-primary/20 cursor-pointer'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                        }`}
                      >
                        <td className="py-3 px-4 text-center">
                          <div
                            className={`w-4 h-4 mx-auto rounded border flex items-center justify-center ${
                              isAlreadyInThisGroup
                                ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400'
                                : isSelected
                                ? 'bg-primary border-primary text-white'
                                : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {(isSelected || isAlreadyInThisGroup) && (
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
                          {isAlreadyInThisGroup ? (
                            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                              Already in Group
                            </span>
                          ) : otherGroupName ? (
                            <span className="text-[11px] text-amber-700 dark:text-amber-400">
                              In: {otherGroupName}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">Ungrouped</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Footer Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {selectedItemIds.size > 0 ? (
                <span>
                  <strong className="font-mono text-slate-900 dark:text-white">
                    {selectedItemIds.size}
                  </strong>{' '}
                  {selectedItemIds.size === 1 ? 'item' : 'items'} selected
                </span>
              ) : (
                <span className="text-slate-400">No items selected</span>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={addingItems}
                onClick={() => {
                  setIsAddItemModalOpen(false);
                  setSelectedItemIds(new Set());
                  setPickerSearch('');
                  setPickerError(null);
                }}
                className="h-9 px-4 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded-md disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={selectedItemIds.size === 0 || addingItems || isReadOnly}
                onClick={handleAddSelectedItemsToGroup}
                className="h-9 px-4 bg-primary text-white hover:bg-primary-dark rounded-md text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {addingItems ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>
                  {selectedItemIds.size > 0
                    ? `Add ${selectedItemIds.size} ${selectedItemIds.size === 1 ? 'Item' : 'Items'} to Group`
                    : 'Add to Group'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, group: null })}
        onConfirm={confirmDelete}
        title="Delete Stock Group"
        message={`Are you sure you want to delete stock group "${deleteDialog.group?.name}"?`}
      />

      <PageHeader
        icon={FolderPlus}
        iconColor="text-sky-600 dark:text-sky-400"
        title="Stock Groups"
        subtitle="Organize inventory items into hierarchical categories and stock groups"
        actions={
          <button
            disabled={isReadOnly}
            onClick={openCreateModal}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Stock Group'}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Stock Group
          </button>
        }
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden p-4 sm:p-6 space-y-4">
        {pageError && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{pageError}</span>
          </div>
        )}

        <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="relative w-full md:max-w-xs shrink-0">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search stock groups..."
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">Total Stock Groups</p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1 tabular-nums">{filtered.length}</p>
            </div>
            <SectionIcon icon={FolderPlus} className="text-sky-600 dark:text-sky-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No Stock Groups"
            message="Create stock groups to organize your inventory items into clean categories and reporting hierarchies."
            actionLabel={isReadOnly ? undefined : 'Create Stock Group'}
            onAction={isReadOnly ? undefined : openCreateModal}
          />
        ) : (
          <div ref={rowAnim.wrapperRef} className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table ref={rowAnim.tableRef} className="w-full text-left border-collapse min-w-[650px]">
              <thead className={rowAnim.getTheadClassName()}>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6">Group Name</th>
                  <th className="py-3.5 px-6">Parent Group</th>
                  <th className="py-3.5 px-6 text-center w-24">Items</th>
                  <th className="py-3.5 px-6">Description</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((g, i) => {
                  const c1 = rowAnim.getColRecord(g, 1);
                  const c2 = rowAnim.getColRecord(g, 2);
                  const c4 = rowAnim.getColRecord(g, 4);
                  const groupItemCount = itemCountByGroupId.get(String(g.id)) || 0;
                  return (
                    <tr
                      key={g.id}
                      ref={(el) => rowAnim.registerRowRef(g.id, el)}
                      onClick={() => openGroupItemsModal(g)}
                      className={`border-b border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer ${rowAnim.getRowClassName(g.id, i, false)}`}
                    >
                      <td className="py-4 px-6 text-center font-mono text-xs text-slate-400 border-r border-slate-100 dark:border-slate-800">{rowAnim.getDisplaySr(i)}</td>
                      <td className={`py-4 px-6 font-bold text-slate-900 dark:text-white uppercase text-sm ${rowAnim.getColCellClass(g.id, 1)}`}>{c1.name}</td>
                      <td className={`py-4 px-6 font-medium text-slate-700 dark:text-slate-300 text-sm ${rowAnim.getColCellClass(g.id, 2)}`}>{c2.parent || c2.parent_group || 'Primary'}</td>
                      <td className="py-4 px-6 text-center font-mono text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                        {groupItemCount}
                      </td>
                      <td className={`py-4 px-6 text-slate-600 dark:text-slate-400 text-sm ${rowAnim.getColCellClass(g.id, 4)}`}>{c4.description || '-'}</td>
                      <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                        <ActionMenu
                          items={[
                            {
                              label: 'View Items',
                              icon: Package,
                              onClick: () => openGroupItemsModal(g)
                            },
                            {
                              label: 'Edit Group',
                              icon: Edit,
                              disabled: isReadOnly,
                              onClick: () => {
                                setEditingGroup(g);
                                setGroupName(g.name || '');
                                setParentGroup(g.parent || g.parent_group || 'Primary');
                                setDescription(g.description || '');
                                setFormError(null);
                                setIsModalOpen(true);
                              }
                            },
                            {
                              label: 'Delete Group',
                              icon: Trash2,
                              variant: 'danger',
                              disabled: isReadOnly,
                              onClick: () => setDeleteDialog({ isOpen: true, group: g })
                            }
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <TableAnimationOverlay
              wrapperRef={rowAnim.wrapperRef}
              tableRef={rowAnim.tableRef}
              rowRefs={rowAnim.rowRefs}
              animMap={rowAnim.animMap}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default StockGroups;


