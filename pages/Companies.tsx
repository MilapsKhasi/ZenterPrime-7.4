
import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, Plus, Search, Loader2, LogOut, ArrowRight, Edit, Trash2, Save, Sun, Moon } from 'lucide-react';
import Modal from '../components/Modal';
import Logo from '../components/Logo';
import ConfirmDialog from '../components/ConfirmDialog';
import EmptyState from '../components/EmptyState';
import { supabase, getAuthUser } from '../lib/supabase';
import { useCompany } from '../context/CompanyContext';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { validateGstin } from '../utils/helpers';
import { performAppSignOut } from '../lib/deviceAuth';

const Companies = () => {
  const { isWorkspaceLimitReached } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [companies, setCompanies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState<any>(null);
  const [formData, setFormData] = useState({ name: '', gstin: '', address: '' });
  const [creating, setCreating] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; company: any | null }>({
    isOpen: false,
    company: null
  });
  
  const navigate = useNavigate();
  const { activeCompany, setCompany } = useCompany();
  const [isDarkMode, setIsDarkMode] = useState(() => {
    return document.documentElement.classList.contains('dark') || localStorage.getItem('app_theme') === 'dark';
  });

  useEffect(() => {
    const syncTheme = () => {
      const dark = localStorage.getItem('app_theme') === 'dark';
      document.documentElement.classList.toggle('dark', dark);
      setIsDarkMode(dark);
    };
    syncTheme();
    window.addEventListener('appSettingsChanged', syncTheme);
    window.addEventListener('storage', syncTheme);
    return () => {
      window.removeEventListener('appSettingsChanged', syncTheme);
      window.removeEventListener('storage', syncTheme);
    };
  }, []);

  const toggleTheme = () => {
    const nextDark = !isDarkMode;
    setIsDarkMode(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
    localStorage.setItem('app_theme', nextDark ? 'dark' : 'light');
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const handleSignOut = async () => {
    await performAppSignOut();
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const user = await getAuthUser();
      if (!user) {
        setCompanies([]);
        return;
      }
      const isRealUser = user.id !== 'local-user-1';

      let query = supabase.from('companies').select('*').eq('is_deleted', false);
      if (isRealUser) {
        query = query.or(`created_by.eq.${user.id},user_id.eq.${user.id}`);
      }

      const { data, error } = await query.order('name');
      if (error) throw error;

      const filtered = (data || []).filter((c: any) => {
        if (isRealUser && c.id === 'local-company-1') return false;
        if (isRealUser && c.created_by !== user.id && c.user_id !== user.id) return false;
        return true;
      });

      setCompanies(filtered);
    } catch (err: any) {
      console.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    window.addEventListener('workspaceSynced', loadData);
    window.addEventListener('companyUpdated', loadData);
    return () => {
      window.removeEventListener('workspaceSynced', loadData);
      window.removeEventListener('companyUpdated', loadData);
    };
  }, []);

  const handleOpenCreate = () => {
    verifyAction('Create Workspace', () => {
      setEditingCompany(null);
      setFormData({ name: '', gstin: '', address: '' });
      setIsModalOpen(true);
    });
  };

  const handleOpenEdit = (e: React.MouseEvent, company: any) => {
    e.stopPropagation();
    setEditingCompany(company);
    setFormData({ name: company.name, gstin: company.gstin || '', address: company.address || '' });
    setIsModalOpen(true);
  };

  const handleOpenDelete = (e: React.MouseEvent, company: any) => {
    e.stopPropagation();
    setDeleteDialog({ isOpen: true, company });
  };

  const handleCreateOrUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim()) return;
    if (formData.gstin && formData.gstin.trim().length > 0) {
      if (!validateGstin(formData.gstin)) {
        alert("Invalid GSTIN number! The GSTIN entered is not a valid, current, and registered GSTIN checked against gst.gov.in portal records. Please enter a valid 15-digit GSTIN or leave it blank.");
        return;
      }
    }
    setCreating(true);

    try {
      const user = await getAuthUser();
      if (!user) throw new Error("Auth Session Not Found");

      const payload = {
        name: formData.name.trim().toUpperCase(),
        gstin: formData.gstin.trim().toUpperCase(),
        address: formData.address.trim(),
        user_id: user.id,
        created_by: user.id
      };

      let error;
      if (editingCompany) {
        const { error: err } = await supabase.from('companies').update(payload).eq('id', editingCompany.id);
        error = err;
      } else {
        const { error: err } = await supabase.from('companies').insert([{ ...payload, is_deleted: false }]).select();
        error = err;
      }

      if (error) throw error;
      
      setIsModalOpen(false);
      loadData();
    } catch (err: any) {
      alert(`Operation Failed: ${err.message}`);
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteDialog.company) return;
    const targetComp = deleteDialog.company;
    setDeleteDialog({ isOpen: false, company: null });

    verifyAction('Delete Company', async () => {
      try {
        const { error } = await supabase
          .from('companies')
          .update({ is_deleted: true })
          .eq('id', targetComp.id);
        
        if (error) throw error;
        
        if (activeCompany?.id === targetComp.id) {
            localStorage.removeItem('activeCompanyId');
            localStorage.removeItem('activeCompanyName');
        }
        
        loadData();
      } catch (err: any) {
        alert(`Delete Failed: ${err.message}`);
      }
    });
  };

  const selectCompany = async (ws: any) => {
    await setCompany(ws);
    navigate('/', { replace: true });
  };

  const filteredCompanies = companies.filter(c =>
    c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    c.gstin?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="flex flex-col h-screen bg-[#F7F8FC] dark:bg-slate-950 overflow-hidden font-sans text-slate-900 dark:text-slate-100 transition-colors">
      <header className="h-auto min-h-[4rem] border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between px-4 sm:px-6 py-4 sm:py-0 shrink-0 bg-white dark:bg-slate-900 gap-4">
        <div className="flex items-center justify-between w-full sm:w-auto">
          <div className="flex items-center space-x-2">
            <Logo size={32} />
            <div className="flex items-center px-3 py-1.5 border border-slate-200 dark:border-slate-700 rounded-md bg-slate-50 dark:bg-slate-800">
              <span className="text-[10px] font-medium text-slate-400 dark:text-slate-300 capitalize tracking-widest mr-2">Workspaces</span>
            </div>
          </div>
          <div className="sm:hidden flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded transition-colors cursor-pointer"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button onClick={handleSignOut} className="p-2 text-slate-400 hover:text-red-500 rounded transition-colors cursor-pointer">
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="w-full sm:flex-1 sm:max-w-lg sm:mx-8">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-300 dark:text-slate-500 w-4 h-4" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter your accounts..."
              className="w-full pl-10 pr-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded text-xs outline-none focus:border-slate-400 dark:focus:border-slate-500 transition-colors"
            />
          </div>
        </div>
        <div className="hidden sm:flex items-center space-x-2">
          <button
            type="button"
            onClick={toggleTheme}
            className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer"
            title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button onClick={handleSignOut} className="p-2 text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-10 bg-[#F7F8FC] dark:bg-slate-950">
        <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-6 gap-4">
              <div>
                <h1 className="text-[20px] font-medium text-slate-900 dark:text-white capitalize">Select Workspace</h1>
              </div>
              {companies.length > 0 && (
                <button
                  onClick={isWorkspaceLimitReached ? undefined : handleOpenCreate}
                  disabled={isWorkspaceLimitReached}
                  className={`px-8 py-3 rounded-md font-medium text-sm transition-none flex items-center justify-center capitalize w-full sm:w-auto ${
                    isWorkspaceLimitReached
                      ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed'
                      : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
                  }`}
                  title={isWorkspaceLimitReached ? 'Evaluation Edition users are limited to 1 workspace' : 'New Workspace'}
                >
                  <Plus className="w-4 h-4 mr-2" /> New Workspace {isWorkspaceLimitReached ? '(Limit 1)' : ''}
                </button>
              )}
            </div>

            {loading ? (
              <div className="py-40 flex flex-col items-center justify-center">
                <Loader2 className="w-10 h-10 animate-spin text-primary mb-4" />
              </div>
            ) : filteredCompanies.length === 0 ? (
                <EmptyState 
                  title="No Workspace Found" 
                  message="It seems you haven't registered any business workspace yet. Start by creating one!" 
                  actionLabel="Register Workspace" 
                  onAction={handleOpenCreate} 
                />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredCompanies.map((company) => (
                  <div key={company.id} onClick={() => selectCompany(company)}
                    className="group p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:border-slate-400 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer transition-none relative">
                    <div className="flex items-start justify-between mb-4">
                      <div className="w-12 h-12 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg flex items-center justify-center group-hover:bg-primary group-hover:border-primary transition-colors">
                        <Building2 className="w-6 h-6 text-slate-400 group-hover:text-white" />
                      </div>
                      <div className="flex items-center space-x-2">
                        <button onClick={(e) => handleOpenEdit(e, company)} className="p-2 text-slate-300 dark:text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-700 rounded transition-colors">
                          <Edit className="w-4 h-4" />
                        </button>
                        <button onClick={(e) => handleOpenDelete(e, company)} className="p-2 text-slate-300 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-white dark:hover:bg-slate-700 rounded transition-colors">
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <ArrowRight className="w-4 h-4 text-slate-300 dark:text-slate-500 group-hover:text-slate-900 dark:group-hover:text-white group-hover:translate-x-1 transition-all" />
                      </div>
                    </div>
                    <h3 className="font-medium text-lg text-slate-900 dark:text-white capitalize truncate">{company.name}</h3>
                    <p className="text-[11px] font-mono text-slate-400 dark:text-slate-400 mb-4">{company.gstin || 'Unregistered'}</p>
                    <div className="flex items-center text-[10px] font-medium text-slate-400 dark:text-slate-400 capitalize tracking-tighter">
                      <span className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded mr-2">Account Ok</span>
                      <span>Enter Desk</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      </div>
      
      <ConfirmDialog 
        isOpen={deleteDialog.isOpen} 
        onClose={() => setDeleteDialog({ isOpen: false, company: null })} 
        onConfirm={confirmDelete} 
        title="Delete Workspace" 
        message={`Are you sure you want to delete "${deleteDialog.company?.name}" forever? This action cannot be undone.`} 
      />

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingCompany ? "Edit Business Workspace" : "Register Business Workspace"} maxWidth="max-w-2xl">
        <form onSubmit={handleCreateOrUpdate} className="p-4 sm:p-8 space-y-6 bg-white dark:bg-slate-900">
          <div className="space-y-6 border border-slate-200 dark:border-slate-800 rounded-md p-4 sm:p-8 bg-white dark:bg-slate-900">
            <div className="space-y-1.5">
              <label className="text-sm font-medium capitalize text-slate-500 dark:text-slate-400">Legal Business Name</label>
              <input required type="text" value={formData.name} onChange={(e) =>
                setFormData({ ...formData, name: e.target.value })} className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded outline-none text-base font-medium capitalize focus:border-slate-400 dark:focus:border-slate-500" placeholder="e.g. Acme Solutions" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium capitalize text-slate-500 dark:text-slate-400">Gstin Identification</label>
              <input type="text" value={formData.gstin} onChange={(e) =>
                setFormData({ ...formData, gstin: e.target.value.toUpperCase() })} className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded outline-none font-mono text-sm uppercase focus:border-slate-400 dark:focus:border-slate-500" placeholder="27AAAAA0000A1Z5" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium capitalize text-slate-500 dark:text-slate-400">Registered Office Address</label>
              <textarea value={formData.address} onChange={(e) =>
                setFormData({ ...formData, address: e.target.value })} rows={3} className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded outline-none text-sm focus:border-slate-400 dark:focus:border-slate-500 resize-none" placeholder="Enter complete office address..." />
            </div>
          </div>
          <div className="flex items-center justify-end pt-4">
            <button type="submit" disabled={creating} className="bg-primary text-white px-10 py-3 rounded-md font-medium text-sm hover:bg-primary-dark shadow-sm disabled:opacity-50 flex items-center justify-center capitalize w-full sm:w-auto">
              {creating ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : editingCompany ? <Save className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />}
              {creating ? 'Processing...' : editingCompany ? 'Save Changes' : 'Save Workspace'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default Companies;
