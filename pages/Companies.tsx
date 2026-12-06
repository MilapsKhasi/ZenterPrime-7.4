import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  Search,
  Loader2,
  LogOut,
  Edit,
  Trash2,
  Save,
  Sun,
  Moon,
  ChevronDown,
  User,
  AlertCircle,
  X,
} from 'lucide-react';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import EmptyState from '../components/EmptyState';
import MyAccountModal from '../components/MyAccountModal';
import { supabase, getAuthUser } from '../lib/supabase';
import { useCompany } from '../context/CompanyContext';
import { useLicense } from '../context/LicenseContext';
import { useSecurityDemo } from '../context/SecurityDemoContext';
import { validateGstin } from '../utils/helpers';
import { performAppSignOut } from '../lib/deviceAuth';
import { isElectron } from '../utils/electronHelper';

const Companies = () => {
  const { isWorkspaceLimitReached, accountEmail } = useLicense();
  const { verifyAction } = useSecurityDemo();
  const [companies, setCompanies] = useState<any[]>([]);
  const [userEmail, setUserEmail] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState<any>(null);
  const [formData, setFormData] = useState({ name: '', gstin: '', address: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; company: any | null }>({
    isOpen: false,
    company: null,
  });

  // Header account dropdown & My Account modal state
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);

  const navigate = useNavigate();
  const { activeCompany, setCompany } = useCompany();
  const desktopMode = isElectron();

  const [isDarkMode, setIsDarkMode] = useState(() => {
    return (
      document.documentElement.classList.contains('dark') ||
      localStorage.getItem('app_theme') === 'dark'
    );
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

  useEffect(() => {
    if (!isAccountMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(event.target as Node)
      ) {
        setIsAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAccountMenuOpen]);

  const toggleTheme = () => {
    const nextDark = !isDarkMode;
    setIsDarkMode(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
    localStorage.setItem('app_theme', nextDark ? 'dark' : 'light');
    window.dispatchEvent(new Event('appSettingsChanged'));
  };

  const handleSignOut = async () => {
    setIsAccountMenuOpen(false);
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
      if (user.email) {
        setUserEmail(user.email);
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

  const displayEmail = userEmail || accountEmail || 'Account';

  const handleOpenCreate = () => {
    verifyAction('Create Workspace', () => {
      setEditingCompany(null);
      setFormData({ name: '', gstin: '', address: '' });
      setFormError(null);
      setIsModalOpen(true);
    });
  };

  const handleOpenEdit = (e: React.MouseEvent, company: any) => {
    e.stopPropagation();
    setEditingCompany(company);
    setFormData({
      name: company.name,
      gstin: company.gstin || '',
      address: company.address || '',
    });
    setFormError(null);
    setIsModalOpen(true);
  };

  const handleOpenDelete = (e: React.MouseEvent, company: any) => {
    e.stopPropagation();
    setDeleteDialog({ isOpen: true, company });
  };

  const handleCreateOrUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!formData.name.trim()) return;
    if (formData.gstin && formData.gstin.trim().length > 0) {
      if (!validateGstin(formData.gstin)) {
        setFormError(
          'Invalid GSTIN number. Please enter a valid 15-digit GSTIN or leave this field blank.'
        );
        return;
      }
    }
    setCreating(true);

    try {
      const user = await getAuthUser();
      if (!user) throw new Error('Authentication session not found.');

      const payload = {
        name: formData.name.trim().toUpperCase(),
        gstin: formData.gstin.trim().toUpperCase(),
        address: formData.address.trim(),
        user_id: user.id,
        created_by: user.id,
      };

      let error;
      if (editingCompany) {
        const { error: err } = await supabase
          .from('companies')
          .update(payload)
          .eq('id', editingCompany.id);
        error = err;
      } else {
        const { error: err } = await supabase
          .from('companies')
          .insert([{ ...payload, is_deleted: false }])
          .select();
        error = err;
      }

      if (error) throw error;

      setIsModalOpen(false);
      loadData();
    } catch (err: any) {
      setFormError(err?.message || 'Unable to save workspace right now.');
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteDialog.company) return;
    const targetComp = deleteDialog.company;
    setDeleteDialog({ isOpen: false, company: null });
    setPageError(null);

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
        setPageError(`Delete failed: ${err?.message || 'Unknown error'}`);
      }
    });
  };

  const selectCompany = async (ws: any) => {
    await setCompany(ws);
    navigate('/', { replace: true });
  };

  const filteredCompanies = companies.filter(
    (c) =>
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.gstin?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.address?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div
      className={`flex flex-col ${
        desktopMode ? 'h-full min-h-full' : 'min-h-screen'
      } bg-[#F7F8FC] dark:bg-slate-950 font-sans text-slate-900 dark:text-slate-100`}
    >
      {/* Unified Header — matches Windows title bar & screen background */}
      <header className="w-full shrink-0 bg-[#F7F8FC] dark:bg-slate-950 border-b border-slate-200/70 dark:border-slate-800/80">
        <div className="max-w-5xl mx-auto px-5 sm:px-8 h-14 flex items-center justify-between gap-4">
          {/* Account Email Dropdown */}
          <div className="relative" ref={accountMenuRef}>
            <button
              type="button"
              onClick={() => setIsAccountMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={isAccountMenuOpen}
              className="flex items-center gap-2 px-2.5 py-1.5 -ml-2.5 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 transition-colors cursor-pointer max-w-[280px] sm:max-w-sm"
            >
              <span className="w-6 h-6 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">
                <User className="w-3.5 h-3.5" />
              </span>
              <span className="truncate font-normal text-slate-800 dark:text-slate-100">
                {displayEmail}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0 ${
                  isAccountMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isAccountMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 mt-1.5 w-52 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-50"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    setIsAccountModalOpen(true);
                  }}
                  className="w-full px-3.5 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <User className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                  <span>My account</span>
                </button>
                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleSignOut}
                  className="w-full px-3.5 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400 cursor-pointer"
                >
                  <LogOut className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                  <span>Logout</span>
                </button>
              </div>
            )}
          </div>

          {/* Right Utility: Theme Toggle */}
          <div className="flex items-center">
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/70 rounded-md transition-colors cursor-pointer"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace Selector Canvas */}
      <main className="flex-1 overflow-y-auto bg-[#F7F8FC] dark:bg-slate-950">
        <div className="max-w-5xl mx-auto px-5 sm:px-8 py-8 sm:py-10 space-y-6">
          {/* Toolbar Row */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-[20px] font-normal text-slate-900 dark:text-white leading-tight">
                Select Workspace
              </h1>
              {!loading && companies.length > 0 && (
                <p className="text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  {companies.length}{' '}
                  {companies.length === 1 ? 'workspace' : 'workspaces'}
                </p>
              )}
            </div>

            {companies.length > 0 && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 w-4 h-4 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search workspaces..."
                    className="w-full pl-9 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-slate-400 dark:focus:border-slate-600"
                  />
                </div>

                <button
                  type="button"
                  onClick={isWorkspaceLimitReached ? undefined : handleOpenCreate}
                  disabled={isWorkspaceLimitReached}
                  className={`px-4 py-2 rounded font-medium flex items-center justify-center gap-1.5 whitespace-nowrap ${
                    isWorkspaceLimitReached
                      ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed'
                      : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
                  }`}
                  title={
                    isWorkspaceLimitReached
                      ? 'Current plan allows 1 workspace'
                      : 'New Workspace'
                  }
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    New Workspace{isWorkspaceLimitReached ? ' (Limit 1)' : ''}
                  </span>
                </button>
              </div>
            )}
          </div>

          {pageError && (
            <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{pageError}</span>
              </div>
              <button
                type="button"
                onClick={() => setPageError(null)}
                className="p-1 text-red-500 hover:text-red-700 dark:hover:text-red-200 cursor-pointer"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Workspace List / States */}
          {loading ? (
            <div className="py-32 flex flex-col items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
            </div>
          ) : companies.length === 0 ? (
            <EmptyState
              title="No Workspace Found"
              message="It seems you haven't registered any business workspace yet. Start by creating one."
              actionLabel="Register Workspace"
              onAction={handleOpenCreate}
            />
          ) : filteredCompanies.length === 0 ? (
            <div className="py-20 text-center space-y-3 border border-slate-200/80 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
              <p className="text-slate-600 dark:text-slate-300">
                No workspaces match "{searchQuery}".
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="px-3.5 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded cursor-pointer"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredCompanies.map((company) => (
                <div
                  key={company.id}
                  onClick={() => selectCompany(company)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectCompany(company);
                    }
                  }}
                  className="group p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:border-slate-400 dark:hover:border-slate-600 cursor-pointer flex flex-col justify-between gap-2.5 focus:outline-none focus:border-primary"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-[15px] font-medium text-slate-900 dark:text-slate-100 truncate leading-snug">
                      {company.name}
                    </h2>
                    <div className="flex items-center gap-0.5 shrink-0 -mt-1 -mr-1.5">
                      <button
                        type="button"
                        onClick={(e) => handleOpenEdit(e, company)}
                        className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                        title="Edit Workspace"
                        aria-label={`Edit ${company.name}`}
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleOpenDelete(e, company)}
                        className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                        title="Delete Workspace"
                        aria-label={`Delete ${company.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1 min-w-0">
                    <p className="font-mono text-slate-500 dark:text-slate-400 truncate">
                      {company.gstin || 'Unregistered'}
                    </p>
                    {company.address && (
                      <p className="text-slate-500 dark:text-slate-400 truncate">
                        {company.address}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        onClose={() => setDeleteDialog({ isOpen: false, company: null })}
        onConfirm={confirmDelete}
        title="Delete Workspace"
        message={`Are you sure you want to delete "${deleteDialog.company?.name}" forever? This action cannot be undone.`}
      />

      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setFormError(null);
        }}
        title={editingCompany ? 'Edit Business Workspace' : 'Register Business Workspace'}
        maxWidth="max-w-xl"
      >
        <form
          onSubmit={handleCreateOrUpdate}
          className="p-5 sm:p-6 space-y-5 bg-white dark:bg-slate-900"
        >
          {formError && (
            <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-slate-600 dark:text-slate-300 block">
                Legal Business Name
              </label>
              <input
                required
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-slate-400 dark:focus:border-slate-500"
                placeholder="e.g. Acme Solutions"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-slate-600 dark:text-slate-300 block">
                GSTIN Identification
              </label>
              <input
                type="text"
                value={formData.gstin}
                onChange={(e) =>
                  setFormData({ ...formData, gstin: e.target.value.toUpperCase() })
                }
                className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none font-mono uppercase focus:border-slate-400 dark:focus:border-slate-500"
                placeholder="27AAAAA0000A1Z5 (optional)"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-slate-600 dark:text-slate-300 block">
                Registered Office Address
              </label>
              <textarea
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                rows={3}
                className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-slate-400 dark:focus:border-slate-500 resize-none"
                placeholder="Enter complete office address..."
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setIsModalOpen(false);
                setFormError(null);
              }}
              className="px-4 py-2 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 rounded cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="bg-primary text-white px-5 py-2 rounded font-medium hover:bg-primary-dark disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {creating ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : editingCompany ? (
                <Save className="w-4 h-4" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>
                {creating
                  ? 'Saving...'
                  : editingCompany
                  ? 'Save Changes'
                  : 'Save Workspace'}
              </span>
            </button>
          </div>
        </form>
      </Modal>

      <MyAccountModal
        isOpen={isAccountModalOpen}
        onClose={() => setIsAccountModalOpen(false)}
        accountEmail={displayEmail}
        workspaces={companies}
        onSelectWorkspace={selectCompany}
      />
    </div>
  );
};

export default Companies;
