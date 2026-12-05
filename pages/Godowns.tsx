import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Plus,
  Edit,
  Trash2,
  Building,
  Loader2,
  Search,
  Lock,
  AlertCircle,
  Eye,
  Package,
  Download
} from 'lucide-react';
import { getActiveCompanyId, fetchStockItemsWithBalance } from '../utils/helpers';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import SectionIcon from '../components/SectionIcon';
import GodownImportModal from '../components/GodownImportModal';
import GodownViewModal from '../components/GodownViewModal';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { useLicense } from '../context/LicenseContext';
import { useCompany } from '../context/CompanyContext';
import {
  GodownEntriesMap,
  GodownImportedEntry,
  loadGodownEntriesMap,
  saveGodownEntriesForGodown
} from '../utils/godownStorage';

export const Godowns = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const { activeCompany, loading: companyLoading } = useCompany();
  const activeCid = activeCompany?.id || getActiveCompanyId() || '';

  const [godowns, setGodowns] = useState<any[]>([]);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [stockGroups, setStockGroups] = useState<any[]>([]);
  const [godownEntriesMap, setGodownEntriesMap] = useState<GodownEntriesMap>({});
  const [loading, setLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);

  const [saving, setSaving] = useState(false);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGodown, setEditingGodown] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [godownName, setGodownName] = useState('');
  const [locationName, setLocationName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  // Popup: Import Items / Import Groups (opens on clicking a godown row)
  const [importingGodown, setImportingGodown] = useState<any | null>(null);
  // Popup: View Godown (opens on clicking View Godown button)
  const [viewingGodown, setViewingGodown] = useState<any | null>(null);

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; godown: any | null }>({
    isOpen: false,
    godown: null
  });

  const getLocalGodowns = (cid: string): any[] => {
    try {
      const parsed = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
      return Array.isArray(parsed) ? parsed.filter((g: any) => !g?.is_deleted) : [];
    } catch {
      return [];
    }
  };

  const loadCatalogData = useCallback(async (cid: string, options?: { silent?: boolean }) => {
    if (!cid) {
      setStockItems([]);
      setStockGroups([]);
      return;
    }
    if (!options?.silent) setCatalogLoading(true);
    try {
      const [itemsRes, groupsRes] = await Promise.all([
        fetchStockItemsWithBalance(cid),
        supabase
          .from('stock_groups')
          .select('*')
          .eq('company_id', cid)
          .not('is_deleted', 'is', true)
          .order('name', { ascending: true })
      ]);
      setStockItems(itemsRes || []);
      if (!groupsRes.error) {
        setStockGroups(groupsRes.data || []);
      }
    } catch (err) {
      console.error('Error loading stock catalog for godowns:', err);
    } finally {
      if (!options?.silent) setCatalogLoading(false);
    }
  }, []);

  const loadData = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setLoading(true);
      setPageError(null);
      const cid = activeCompany?.id || getActiveCompanyId();
      if (!cid) {
        setGodowns([]);
        setStockItems([]);
        setStockGroups([]);
        setGodownEntriesMap({});
        if (!options?.silent) setLoading(false);
        return;
      }

      let resolvedGodowns: any[] = [];
      try {
        const { data, error } = await supabase
          .from('stock_godowns')
          .select('*')
          .eq('company_id', cid)
          .eq('is_deleted', false)
          .order('name');

        if (error) {
          resolvedGodowns = getLocalGodowns(cid);
        } else {
          resolvedGodowns = data || [];
        }
      } catch {
        resolvedGodowns = getLocalGodowns(cid);
      }

      setGodowns(resolvedGodowns);
      setGodownEntriesMap(loadGodownEntriesMap(cid, resolvedGodowns));
      await loadCatalogData(cid, { silent: options?.silent });

      if (!options?.silent) setLoading(false);
    },
    [activeCompany?.id, loadCatalogData]
  );

  useEffect(() => {
    if (companyLoading) return;
    setImportingGodown(null);
    setViewingGodown(null);
    loadData();
    const handleRefresh = () => loadData({ silent: true });
    window.addEventListener('appSettingsChanged', handleRefresh);
    window.addEventListener('stockUpdated', handleRefresh);
    window.addEventListener('workspaceSynced', handleRefresh);
    return () => {
      window.removeEventListener('appSettingsChanged', handleRefresh);
      window.removeEventListener('stockUpdated', handleRefresh);
      window.removeEventListener('workspaceSynced', handleRefresh);
    };
  }, [activeCid, companyLoading, loadData]);

  // Keep active modal godown references synced if renamed/deleted
  useEffect(() => {
    if (importingGodown) {
      const latest = godowns.find((g) => String(g.id) === String(importingGodown.id));
      if (!latest) setImportingGodown(null);
      else if (latest !== importingGodown) setImportingGodown(latest);
    }
    if (viewingGodown) {
      const latest = godowns.find((g) => String(g.id) === String(viewingGodown.id));
      if (!latest) setViewingGodown(null);
      else if (latest !== viewingGodown) setViewingGodown(latest);
    }
  }, [godowns]);

  const activeStockItemIds = useMemo(() => {
    const set = new Set<string>();
    stockItems.forEach((item) => {
      if (item?.id) set.add(String(item.id));
    });
    return set;
  }, [stockItems]);

  const getActiveEntriesForGodown = useCallback(
    (godownId: string): GodownImportedEntry[] => {
      const raw = godownEntriesMap[String(godownId)] || [];
      if (stockItems.length === 0) return raw;
      return raw.filter((entry) => activeStockItemIds.has(String(entry.itemId)));
    },
    [godownEntriesMap, stockItems.length, activeStockItemIds]
  );

  const resetForm = () => {
    setEditingGodown(null);
    setGodownName('');
    setLocationName('');
    setContactPerson('');
    setFormError(null);
  };

  const openCreateModal = () => {
    if (isReadOnly) return;
    resetForm();
    setIsModalOpen(true);
  };

  const openEditModal = (g: any) => {
    if (isReadOnly) return;
    setEditingGodown(g);
    setGodownName(g.name || '');
    setLocationName(g.location || '');
    setContactPerson(g.contact_person || '');
    setFormError(null);
    setIsModalOpen(true);
  };

  const closeModal = () => {
    if (saving) return;
    setIsModalOpen(false);
    setFormError(null);
  };

  const openImportModalForGodown = (g: any) => {
    if (isReadOnly) {
      openViewModalForGodown(g);
      return;
    }
    setViewingGodown(null);
    setImportingGodown(g);
    if (activeCid) {
      loadCatalogData(activeCid, { silent: stockItems.length > 0 });
    }
  };

  const openViewModalForGodown = (g: any) => {
    setImportingGodown(null);
    setViewingGodown(g);
    if (activeCid) {
      loadCatalogData(activeCid, { silent: stockItems.length > 0 });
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
    setFormError(null);

    if (isReadOnly) {
      setFormError('Evaluation license expired. Application is in read-only mode.');
      return;
    }

    const cid = activeCompany?.id || getActiveCompanyId();
    if (!cid) {
      setFormError('No active workspace selected.');
      return;
    }

    const trimmedName = godownName.trim();
    if (!trimmedName) {
      setFormError('Please enter a godown or warehouse name.');
      return;
    }

    const duplicate = godowns.find(
      (g) =>
        g.id !== editingGodown?.id &&
        String(g.name || '').trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicate) {
      setFormError(`A godown named "${trimmedName}" already exists in this workspace.`);
      return;
    }

    const payload = {
      name: trimmedName,
      location: locationName.trim(),
      contact_person: contactPerson.trim(),
      company_id: cid,
      is_deleted: false,
      updated_at: new Date().toISOString()
    };

    setSaving(true);
    try {
      if (editingGodown?.id) {
        const { error } = await supabase.from('stock_godowns').update(payload).eq('id', editingGodown.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('stock_godowns').insert([payload]);
        if (error) throw error;
      }
    } catch {
      const localAll = (() => {
        try {
          const parsed = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })();

      if (editingGodown?.id) {
        const updated = localAll.map((g: any) =>
          g.id === editingGodown.id ? { ...g, ...payload } : g
        );
        localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(updated));
      } else {
        localAll.push({ id: `gd_${Date.now()}`, ...payload });
        localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(localAll));
      }
    } finally {
      setSaving(false);
    }

    if (isSaveAndNew) {
      resetForm();
    } else {
      setIsModalOpen(false);
      setFormError(null);
    }

    await loadData({ silent: true });
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const confirmDelete = async () => {
    if (isReadOnly || !deleteDialog.godown) return;
    const item = deleteDialog.godown;
    const cid = activeCompany?.id || getActiveCompanyId();
    setPageError(null);

    try {
      const { error } = await supabase
        .from('stock_godowns')
        .update({ is_deleted: true })
        .eq('id', item.id);
      if (error) throw error;
    } catch {
      if (cid) {
        try {
          const local = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
          const updated = Array.isArray(local)
            ? local.map((g: any) => (g.id === item.id ? { ...g, is_deleted: true } : g))
            : [];
          localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(updated));
        } catch {
          setPageError('Unable to delete godown right now. Please try again.');
        }
      }
    }

    setDeleteDialog({ isOpen: false, godown: null });
    await loadData({ silent: true });
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  // Persist newly imported entries into the active importingGodown
  const handleImportEntries = async (newEntries: GodownImportedEntry[]) => {
    if (!importingGodown || !activeCid || newEntries.length === 0) return;
    const gid = String(importingGodown.id);
    const current = godownEntriesMap[gid] || [];
    const mergedMap = new Map<string, GodownImportedEntry>();
    current.forEach((entry) => mergedMap.set(String(entry.itemId), entry));
    newEntries.forEach((entry) => mergedMap.set(String(entry.itemId), entry));

    const updatedMap = await saveGodownEntriesForGodown(
      activeCid,
      importingGodown,
      Array.from(mergedMap.values())
    );
    setGodownEntriesMap(updatedMap);
  };

  // Persist a manually created item (and immediately add it to the active godown)
  const handleManualItemCreated = async (
    createdItem: any,
    autoEntry?: GodownImportedEntry
  ) => {
    setStockItems((prev) => {
      const exists = prev.some((it) => String(it.id) === String(createdItem.id));
      if (exists) {
        return prev.map((it) => (String(it.id) === String(createdItem.id) ? createdItem : it));
      }
      return [...prev, createdItem].sort((a, b) =>
        String(a.name || '').localeCompare(String(b.name || ''))
      );
    });

    if (autoEntry && importingGodown && activeCid) {
      const gid = String(importingGodown.id);
      const current = godownEntriesMap[gid] || [];
      const mergedMap = new Map<string, GodownImportedEntry>();
      current.forEach((entry) => mergedMap.set(String(entry.itemId), entry));
      mergedMap.set(String(autoEntry.itemId), autoEntry);

      const updatedMap = await saveGodownEntriesForGodown(
        activeCid,
        importingGodown,
        Array.from(mergedMap.values())
      );
      setGodownEntriesMap(updatedMap);
    }

    window.dispatchEvent(new Event('stockUpdated'));
  };

  const handleRemoveItemFromViewingGodown = async (itemId: string) => {
    if (!viewingGodown || !activeCid) return;
    const gid = String(viewingGodown.id);
    const current = godownEntriesMap[gid] || [];
    const next = current.filter((entry) => String(entry.itemId) !== String(itemId));
    const updatedMap = await saveGodownEntriesForGodown(activeCid, viewingGodown, next);
    setGodownEntriesMap(updatedMap);
  };

  const handleRemoveGroupFromViewingGodown = async (groupId: string) => {
    if (!viewingGodown || !activeCid) return;
    const gid = String(viewingGodown.id);
    const current = godownEntriesMap[gid] || [];
    const next = current.filter(
      (entry) => !(entry.sourceType === 'group' && String(entry.groupId || '') === String(groupId))
    );
    const updatedMap = await saveGodownEntriesForGodown(activeCid, viewingGodown, next);
    setGodownEntriesMap(updatedMap);
  };

  const handleRemoveAllFromViewingGodown = async () => {
    if (!viewingGodown || !activeCid) return;
    const updatedMap = await saveGodownEntriesForGodown(activeCid, viewingGodown, []);
    setGodownEntriesMap(updatedMap);
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filtered = godowns.filter((g) => {
    if (!normalizedQuery) return true;
    return (
      String(g.name || '').toLowerCase().includes(normalizedQuery) ||
      String(g.location || '').toLowerCase().includes(normalizedQuery) ||
      String(g.contact_person || '').toLowerCase().includes(normalizedQuery)
    );
  });

  const totalAssignedItemsCount = useMemo(() => {
    return filtered.reduce(
      (sum, g) => sum + getActiveEntriesForGodown(String(g.id)).length,
      0
    );
  }, [filtered, getActiveEntriesForGodown]);

  return (
    <div className="space-y-6">
      {/* Create / Edit Godown Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={closeModal}
        title={editingGodown ? 'Edit Godown' : 'Create Godown'}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSubmit} className="p-6 space-y-6 bg-white dark:bg-slate-900">
          {formError && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Primary Godown Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Godown / Warehouse Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g. MAIN WAREHOUSE, STORE ROOM A"
                value={godownName}
                onChange={(e) => setGodownName(e.target.value)}
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary uppercase"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                In-charge / Contact Person
              </label>
              <input
                type="text"
                placeholder="Optional contact person name..."
                value={contactPerson}
                onChange={(e) => setContactPerson(e.target.value)}
                className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-primary"
              />
            </div>
          </div>

          {/* Location / Address Section */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Location / Address
            </label>
            <textarea
              rows={3}
              placeholder="Enter warehouse address, industrial area, city, or storage bay details..."
              value={locationName}
              onChange={(e) => setLocationName(e.target.value)}
              className="w-full p-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none text-xs resize-none h-28 focus:border-primary"
            />
          </div>

          {/* Action Buttons Horizontal Bar */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-6 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={closeModal}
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
              <span>{editingGodown ? 'Update Godown' : 'Save'}</span>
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

      {/* Popup 1: Import Items & Import Groups (opens when clicking a godown row) */}
      <GodownImportModal
        isOpen={Boolean(importingGodown)}
        godown={importingGodown}
        companyId={activeCid}
        isReadOnly={isReadOnly}
        stockItems={stockItems}
        stockGroups={stockGroups}
        existingEntries={
          importingGodown ? getActiveEntriesForGodown(String(importingGodown.id)) : []
        }
        loadingData={catalogLoading}
        onClose={() => setImportingGodown(null)}
        onImportEntries={handleImportEntries}
        onItemCreated={handleManualItemCreated}
        onSwitchToView={() => {
          if (importingGodown) {
            const target = importingGodown;
            setImportingGodown(null);
            setViewingGodown(target);
          }
        }}
      />

      {/* Popup 2: View Godown (direct items list + group-titled item sections) */}
      <GodownViewModal
        isOpen={Boolean(viewingGodown)}
        godown={viewingGodown}
        isReadOnly={isReadOnly}
        entries={viewingGodown ? getActiveEntriesForGodown(String(viewingGodown.id)) : []}
        stockItems={stockItems}
        stockGroups={stockGroups}
        loadingData={catalogLoading}
        onClose={() => setViewingGodown(null)}
        onOpenImport={() => {
          if (viewingGodown && !isReadOnly) {
            const target = viewingGodown;
            setViewingGodown(null);
            setImportingGodown(target);
          }
        }}
        onRemoveItem={handleRemoveItemFromViewingGodown}
        onRemoveGroup={handleRemoveGroupFromViewingGodown}
        onRemoveAll={handleRemoveAllFromViewingGodown}
      />

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, godown: null })}
        onConfirm={confirmDelete}
        title="Delete Godown"
        message={`Are you sure you want to delete godown "${deleteDialog.godown?.name}"?`}
      />

      <PageHeader
        icon={Building}
        iconColor="text-teal-600 dark:text-teal-400"
        title="Godowns"
        subtitle="Manage warehouse locations, storage sites, and in-charge contacts"
        actions={
          <button
            disabled={isReadOnly}
            onClick={openCreateModal}
            className={`w-full sm:w-auto px-5 py-2.5 rounded-md font-medium text-sm flex items-center justify-center shadow-sm ${
              isReadOnly
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : 'New Godown'}
          >
            {isReadOnly ? <Lock className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />} New Godown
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
              placeholder="Search godowns..."
              className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">
                Total Godowns
              </p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1 tabular-nums">
                {filtered.length}
              </p>
            </div>
            <SectionIcon icon={Building} className="text-teal-600 dark:text-teal-400" size={20} />
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block">
                Imported Items
              </p>
              <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1 tabular-nums">
                {totalAssignedItemsCount}
              </p>
            </div>
            <SectionIcon icon={Package} className="text-teal-600 dark:text-teal-400" size={20} />
          </div>
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title={normalizedQuery ? 'No Matching Godowns' : 'No Godowns'}
            message={
              normalizedQuery
                ? `No godowns matched "${searchQuery.trim()}". Try adjusting your search or create a new godown.`
                : 'Create godowns and warehouses to track storage locations, branches, and warehouse contacts.'
            }
            actionLabel={isReadOnly ? undefined : 'Create Godown'}
            onAction={isReadOnly ? undefined : openCreateModal}
          />
        ) : (
          <div className="relative overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">
                    Sr
                  </th>
                  <th className="py-3.5 px-6">Godown Name</th>
                  <th className="py-3.5 px-6">Location / Address</th>
                  <th className="py-3.5 px-6">Contact Person</th>
                  <th className="py-3.5 px-6 text-center w-24">Items</th>
                  <th className="py-3.5 px-6 text-right w-44">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((g, i) => {
                  const godownItemCount = getActiveEntriesForGodown(String(g.id)).length;
                  return (
                    <tr
                      key={g.id}
                      onClick={() => openImportModalForGodown(g)}
                      className="border-b border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-4 px-6 text-center font-mono text-xs text-slate-400 border-r border-slate-100 dark:border-slate-800">
                        {i + 1}
                      </td>
                      <td className="py-4 px-6 font-bold text-slate-900 dark:text-white uppercase text-sm">
                        {g.name}
                      </td>
                      <td className="py-4 px-6 font-medium text-slate-600 dark:text-slate-400 text-sm">
                        {g.location || '-'}
                      </td>
                      <td className="py-4 px-6 text-slate-500 dark:text-slate-400 text-sm">
                        {g.contact_person || '-'}
                      </td>
                      <td className="py-4 px-6 text-center font-mono text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                        {godownItemCount}
                      </td>
                      <td
                        className="py-4 px-6 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openViewModalForGodown(g)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-primary hover:text-primary text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                            title="View imported items and groups in this godown"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View Godown</span>
                          </button>

                          <ActionMenu
                            items={[
                              {
                                label: 'View Godown',
                                icon: Eye,
                                onClick: () => openViewModalForGodown(g)
                              },
                              {
                                label: 'Import Items / Groups',
                                icon: Download,
                                disabled: isReadOnly,
                                onClick: () => openImportModalForGodown(g)
                              },
                              {
                                label: 'Edit Godown',
                                icon: Edit,
                                disabled: isReadOnly,
                                onClick: () => openEditModal(g)
                              },
                              {
                                label: 'Delete Godown',
                                icon: Trash2,
                                variant: 'danger',
                                disabled: isReadOnly,
                                onClick: () => setDeleteDialog({ isOpen: true, godown: g })
                              }
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default Godowns;
