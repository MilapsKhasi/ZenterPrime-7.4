import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Plus, Edit, Trash2, FolderPlus, Loader2, Search, Lock } from 'lucide-react';
import { getActiveCompanyId } from '../utils/helpers';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import SectionIcon from '../components/SectionIcon';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { useLicense } from '../context/LicenseContext';

export const StockGroups = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const [groups, setGroups] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isSaveAndNew, setIsSaveAndNew] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [groupName, setGroupName] = useState('');
  const [parentGroup, setParentGroup] = useState('Primary');
  const [description, setDescription] = useState('');

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; group: any | null }>({
    isOpen: false,
    group: null
  });

  const loadData = async () => {
    setLoading(true);
    const cid = getActiveCompanyId();
    if (!cid) {
      setLoading(false);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('stock_groups')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('name');

      if (error) {
        const local = JSON.parse(localStorage.getItem(`stock_groups_${cid}`) || '[]')
          .filter((g: any) => !g.is_deleted);
        setGroups(local);
      } else {
        setGroups(data || []);
      }
    } catch (err) {
      const local = JSON.parse(localStorage.getItem(`stock_groups_${cid}`) || '[]')
        .filter((g: any) => !g.is_deleted);
      setGroups(local);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const handleRefresh = () => loadData();
    window.addEventListener('appSettingsChanged', handleRefresh);
    return () => window.removeEventListener('appSettingsChanged', handleRefresh);
  }, []);

  const resetForm = () => {
    setEditingGroup(null);
    setGroupName('');
    setParentGroup('Primary');
    setDescription('');
  };

  const openCreateModal = () => {
    if (isReadOnly) return;
    resetForm();
    setIsModalOpen(true);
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
    if (isReadOnly) return alert('Evaluation license expired. Read-only mode.');
    const cid = getActiveCompanyId();
    if (!cid) return alert('No active workspace selected.');
    if (!groupName.trim()) return alert('Stock group name is mandatory.');

    setSaving(true);
    const payload = {
      name: groupName.trim().toUpperCase(),
      parent_group: parentGroup,
      description: description.trim(),
      company_id: cid,
      is_deleted: false,
      updated_at: new Date().toISOString()
    };

    try {
      if (editingGroup?.id) {
        const { error } = await supabase.from('stock_groups').update(payload).eq('id', editingGroup.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('stock_groups').insert([payload]);
        if (error) throw error;
      }
    } catch (err: any) {
      const local = JSON.parse(localStorage.getItem(`stock_groups_${cid}`) || '[]');
      if (editingGroup?.id) {
        const updated = local.map((g: any) => (g.id === editingGroup.id ? { ...g, ...payload } : g));
        localStorage.setItem(`stock_groups_${cid}`, JSON.stringify(updated));
      } else {
        local.push({ id: `sg_${Date.now()}`, ...payload });
        localStorage.setItem(`stock_groups_${cid}`, JSON.stringify(local));
      }
    } finally {
      setSaving(false);
      loadData();
      window.dispatchEvent(new Event('appSettingsChanged'));
      if (isSaveAndNew) {
        resetForm();
      } else {
        setIsModalOpen(false);
      }
    }
  };

  const confirmDelete = async () => {
    if (isReadOnly || !deleteDialog.group) return;
    const item = deleteDialog.group;
    const cid = getActiveCompanyId();

    try {
      const { error } = await supabase.from('stock_groups').update({ is_deleted: true }).eq('id', item.id);
      if (error) throw error;
    } catch (e) {
      const local = JSON.parse(localStorage.getItem(`stock_groups_${cid}`) || '[]');
      const updated = local.map((g: any) => (g.id === item.id ? { ...g, is_deleted: true } : g));
      localStorage.setItem(`stock_groups_${cid}`, JSON.stringify(updated));
    }
    loadData();
    setDeleteDialog({ isOpen: false, group: null });
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const filtered = groups.filter((g) =>
    g.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    g.parent_group?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingGroup ? 'Edit Stock Group' : 'Create Stock Group'}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSubmit} className="p-6 space-y-6 bg-white dark:bg-slate-900">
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
              onClick={() => setIsModalOpen(false)}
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
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-2xs">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6 w-12 text-center border-r border-slate-200 dark:border-slate-700 bg-amber-100/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">Sr</th>
                  <th className="py-3.5 px-6">Group Name</th>
                  <th className="py-3.5 px-6">Parent Group</th>
                  <th className="py-3.5 px-6">Description</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((g, i) => (
                  <tr key={g.id} className="border-b border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="py-4 px-6 text-center font-mono text-xs text-slate-400 border-r border-slate-100 dark:border-slate-800">{i + 1}</td>
                    <td className="py-4 px-6 font-bold text-slate-900 dark:text-white uppercase text-sm">{g.name}</td>
                    <td className="py-4 px-6 font-medium text-slate-700 dark:text-slate-300 text-sm">{g.parent_group || 'Primary'}</td>
                    <td className="py-4 px-6 text-slate-600 dark:text-slate-400 text-sm">{g.description || '-'}</td>
                    <td className="py-4 px-6 text-center" onClick={(e) => e.stopPropagation()}>
                      <ActionMenu
                        items={[
                          {
                            label: 'Edit Group',
                            icon: Edit,
                            disabled: isReadOnly,
                            onClick: () => {
                              setEditingGroup(g);
                              setGroupName(g.name);
                              setParentGroup(g.parent_group || 'Primary');
                              setDescription(g.description || '');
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default StockGroups;
