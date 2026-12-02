import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Plus, Edit, Trash2, Building, Loader2, Search } from 'lucide-react';
import { getActiveCompanyId } from '../utils/helpers';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { supabase } from '../lib/supabase';
import { ActionMenu } from '../components/ActionMenu';
import { useLicense } from '../context/LicenseContext';

export const Godowns = () => {
  const location = useLocation();
  const { isReadOnly } = useLicense();
  const [godowns, setGodowns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGodown, setEditingGodown] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [godownName, setGodownName] = useState('');
  const [locationName, setLocationName] = useState('');
  const [contactPerson, setContactPerson] = useState('');

  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; godown: any | null }>({
    isOpen: false,
    godown: null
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
        .from('stock_godowns')
        .select('*')
        .eq('company_id', cid)
        .eq('is_deleted', false)
        .order('name');

      if (error) {
        const local = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
        setGodowns(local);
      } else {
        setGodowns(data || []);
      }
    } catch (err) {
      const cid = getActiveCompanyId();
      const local = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
      setGodowns(local);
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

  useEffect(() => {
    if (location.state && (location.state as any).createNew) {
      if (!isReadOnly) {
        setEditingGodown(null);
        setGodownName('');
        setLocationName('');
        setContactPerson('');
        setIsModalOpen(true);
      }
    }
  }, [location.state, isReadOnly]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly) return alert('Evaluation license expired. Read-only mode.');
    const cid = getActiveCompanyId();
    if (!cid) return alert('No active workspace selected.');

    const payload = {
      name: godownName.trim(),
      location: locationName.trim(),
      contact_person: contactPerson.trim(),
      company_id: cid,
      is_deleted: false,
      updated_at: new Date().toISOString()
    };

    try {
      if (editingGodown?.id) {
        const { error } = await supabase.from('stock_godowns').update(payload).eq('id', editingGodown.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('stock_godowns').insert([payload]);
        if (error) throw error;
      }
      setIsModalOpen(false);
      loadData();
      window.dispatchEvent(new Event('appSettingsChanged'));
    } catch (err: any) {
      const local = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
      if (editingGodown?.id) {
        const updated = local.map((g: any) => g.id === editingGodown.id ? { ...g, ...payload } : g);
        localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(updated));
      } else {
        local.push({ id: `gd_${Date.now()}`, ...payload });
        localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(local));
      }
      setIsModalOpen(false);
      loadData();
      window.dispatchEvent(new Event('appSettingsChanged'));
    }
  };

  const confirmDelete = async () => {
    if (isReadOnly || !deleteDialog.godown) return;
    const item = deleteDialog.godown;
    const cid = getActiveCompanyId();

    try {
      const { error } = await supabase.from('stock_godowns').update({ is_deleted: true }).eq('id', item.id);
      if (error) throw error;
    } catch (e) {
      const local = JSON.parse(localStorage.getItem(`stock_godowns_${cid}`) || '[]');
      const updated = local.map((g: any) => g.id === item.id ? { ...g, is_deleted: true } : g);
      localStorage.setItem(`stock_godowns_${cid}`, JSON.stringify(updated));
    }
    loadData();
    setDeleteDialog({ isOpen: false, godown: null });
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const filtered = godowns.filter(g => g.name?.toLowerCase().includes(searchQuery.toLowerCase()) || g.location?.toLowerCase().includes(searchQuery.toLowerCase()));

  return (
    <div className="space-y-6">
      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingGodown ? "Edit Godown / Warehouse" : "New Godown / Warehouse"} maxWidth="max-w-md">
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Godown / Warehouse Name</label>
            <input 
              type="text" 
              required
              placeholder="e.g. Main Warehouse, Store Room A..."
              value={godownName} 
              onChange={e => setGodownName(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg text-sm bg-white dark:bg-slate-800 dark:border-slate-700 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Location / Address</label>
            <input 
              type="text" 
              placeholder="City, Area, Address..."
              value={locationName} 
              onChange={e => setLocationName(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg text-sm bg-white dark:bg-slate-800 dark:border-slate-700 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold uppercase text-slate-500 mb-1">In-charge / Contact Person</label>
            <input 
              type="text" 
              placeholder="Optional contact name..."
              value={contactPerson} 
              onChange={e => setContactPerson(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg text-sm bg-white dark:bg-slate-800 dark:border-slate-700 dark:text-white"
            />
          </div>
          <div className="flex justify-end space-x-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 border rounded-lg text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">Cancel</button>
            <button type="submit" className="px-6 py-2 bg-primary text-white rounded-lg text-sm font-bold shadow-md hover:bg-primary-dark">Save Godown</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog 
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, godown: null })}
        onConfirm={confirmDelete}
        title="Delete Godown"
        message={`Are you sure you want to delete godown "${deleteDialog.godown?.name}"?`}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <Building className="w-5 h-5" />
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">Godowns & Warehouses</h1>
        </div>
        <button
          onClick={() => {
            setEditingGodown(null);
            setGodownName('');
            setLocationName('');
            setContactPerson('');
            setIsModalOpen(true);
          }}
          className="bg-primary text-white px-5 py-2.5 rounded-lg font-bold text-sm shadow-md hover:bg-primary-dark flex items-center cursor-pointer"
        >
          <Plus className="w-4 h-4 mr-2" /> New Godown
        </button>
      </div>

      <div className="space-y-4">
        <div className="relative">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
          <input 
            type="text" 
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search godowns by name or location..."
            className="w-full pl-11 pr-4 py-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-sm outline-none focus:border-primary shadow-xs"
          />
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-xs">
          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-primary mb-2" />
              <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">Loading Godowns...</p>
            </div>
          ) : (
            <table className="w-full text-left text-sm border-collapse min-w-[600px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-6">Godown Name</th>
                  <th className="py-3.5 px-6">Location</th>
                  <th className="py-3.5 px-6">Contact Person</th>
                  <th className="py-3.5 px-6 text-center w-24">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm text-slate-700 dark:text-slate-300">
                {filtered.map((g) => (
                  <tr key={g.id} className="border-b border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="py-4 px-6 font-bold text-slate-900 dark:text-white uppercase">{g.name}</td>
                    <td className="py-4 px-6 font-medium text-slate-600 dark:text-slate-400">{g.location || '-'}</td>
                    <td className="py-4 px-6 text-slate-500 dark:text-slate-400">{g.contact_person || '-'}</td>
                    <td className="py-4 px-6 text-center">
                      <ActionMenu 
                        items={[
                          {
                            label: 'Edit Godown',
                            icon: Edit,
                            onClick: () => {
                              setEditingGodown(g);
                              setGodownName(g.name);
                              setLocationName(g.location || '');
                              setContactPerson(g.contact_person || '');
                              setIsModalOpen(true);
                            }
                          },
                          {
                            label: 'Delete Godown',
                            icon: Trash2,
                            variant: 'danger',
                            onClick: () => setDeleteDialog({ isOpen: true, godown: g })
                          }
                        ]}
                      />
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-24 text-center">
                      <Building className="w-12 h-12 text-slate-300 dark:text-slate-700 mx-auto mb-3" />
                      <p className="text-slate-400 dark:text-slate-500 italic text-sm">No godowns or warehouses found.</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};

export default Godowns;
