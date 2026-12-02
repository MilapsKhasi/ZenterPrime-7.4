import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { supabase, isNetworkError, isEffectivelyOffline, syncUserWorkspaceDataToIndexedDB } from '../lib/supabase';
import {
  initIndexedDB,
  saveWorkspaceCacheEntries,
  getWorkspaceCacheByUser,
  upsertToIDB,
  WorkspaceCacheEntry
} from '../lib/idb';
import { migrateCustomersToParties } from '../utils/partiesMigration';
import { useDeviceVerification } from './DeviceVerificationContext';

export interface Company {
  id: string;
  name: string;
  gstin?: string;
  address?: string;
  phone?: string;
  partner_company_id?: string;
  created_by?: string;
  user_id?: string;
}

interface CompanyContextType {
  activeCompany: Company | null;
  loading: boolean;
  setCompany: (company: Company) => Promise<void>;
  refresh: () => Promise<void>;
}

const CompanyContext = createContext<CompanyContextType | undefined>(undefined);

const saveCompanyToStorage = (company: Company | null) => {
  if (company) {
    localStorage.setItem('activeCompanyId', company.id);
    localStorage.setItem('activeCompanyName', company.name);
    localStorage.setItem('activeCompanyGstin', company.gstin || '');
    localStorage.setItem('activeCompanyAddress', company.address || '');
    localStorage.setItem(`company_gstin_${company.id}`, company.gstin || '');
    localStorage.setItem(`company_name_${company.id}`, company.name || '');
    localStorage.setItem(`company_address_${company.id}`, company.address || '');
  } else {
    localStorage.removeItem('activeCompanyId');
    localStorage.removeItem('activeCompanyName');
    localStorage.removeItem('activeCompanyGstin');
    localStorage.removeItem('activeCompanyAddress');
  }
};

export const CompanyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUserId, isDeviceVerified } = useDeviceVerification();
  const [activeCompany, setActiveCompany] = useState<Company | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!currentUserId || !isDeviceVerified) {
      setActiveCompany(null);
      if (!currentUserId) {
        saveCompanyToStorage(null);
      }
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        if (isNetworkError(error)) {
          console.warn("Context refresh session offline warning:", error.message || error);
          return;
        } else {
          console.error("Context refresh session error:", error);
          localStorage.removeItem('local_session_user');
          localStorage.removeItem('use_offline_mode');
          saveCompanyToStorage(null);
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch (signOutError) {
            console.error("Local sign out error during context recovery:", signOutError);
          }
          setActiveCompany(null);
          return;
        }
      }

      const session = data?.session;
      if (!session || session.user.id !== currentUserId) {
        setActiveCompany(null);
        return;
      }

      const isRealUser = session.user.id !== 'local-user-1';
      await initIndexedDB();

      let hadNetworkError = isEffectivelyOffline();

      const cacheAuthorizedWorkspaces = (list: Company[], fromOffline: boolean) => {
        if (!isRealUser || list.length === 0) return;
        const nowIso = new Date().toISOString();
        const entries: WorkspaceCacheEntry[] = list.map((c) => ({
          id: String(c.id),
          userId: session.user.id,
          name: c.name,
          gstin: c.gstin,
          address: c.address,
          phone: c.phone,
          partner_company_id: c.partner_company_id ?? null,
          created_by: c.created_by,
          user_id: c.user_id,
          is_deleted: false,
          raw: c as any,
          cachedAt: nowIso,
          lastSyncedAt: fromOffline ? null : nowIso,
          tablesCached: []
        }));
        saveWorkspaceCacheEntries(entries).catch(() => {});
        upsertToIDB(
          'companies',
          list.map((c) => ({ ...c, is_deleted: false })),
          'synced',
          { partialSelect: false }
        ).catch(() => {});
      };

      // 1. Check profiles table for active_company_id
      const profileRes: any = await supabase
        .from('profiles')
        .select('active_company_id')
        .eq('id', session.user.id)
        .maybeSingle();
      const profile = profileRes?.data;
      const profileErr = profileRes?.error;

      if ((profileErr && isNetworkError(profileErr)) || profileRes?._fromOfflineCache || isEffectivelyOffline()) {
        hadNetworkError = true;
      }

      const storedId = localStorage.getItem('activeCompanyId');
      let targetId = profile?.active_company_id || storedId;

      if (isRealUser && targetId === 'local-company-1') {
        targetId = null;
        saveCompanyToStorage(null);
      }

      if (targetId) {
        let targetQuery = supabase
          .from('companies')
          .select('*')
          .eq('id', targetId)
          .eq('is_deleted', false);

        if (isRealUser) {
          targetQuery = targetQuery.or(`created_by.eq.${session.user.id},user_id.eq.${session.user.id}`);
        }

        const targetRes: any = await targetQuery.maybeSingle();
        const company = targetRes?.data;
        const targetErr = targetRes?.error;
        if ((targetErr && isNetworkError(targetErr)) || targetRes?._fromOfflineCache || isEffectivelyOffline()) {
          hadNetworkError = true;
        }

        const isOwned =
          !isRealUser ||
          (company &&
            (company.created_by === session.user.id || company.user_id === session.user.id));

        if (company && isOwned && (!isRealUser || company.id !== 'local-company-1')) {
          cacheAuthorizedWorkspaces([company], hadNetworkError);
          setActiveCompany(company);
          saveCompanyToStorage(company);
          return;
        }
      }

      // If no valid active company target found, load actual user workspaces
      let query = supabase.from('companies').select('*').eq('is_deleted', false);
      if (isRealUser) {
        query = query.or(`created_by.eq.${session.user.id},user_id.eq.${session.user.id}`);
      }
      const listRes: any = await query.order('name');
      const userCompanies = listRes?.data;
      const listErr = listRes?.error;
      if ((listErr && isNetworkError(listErr)) || listRes?._fromOfflineCache || isEffectivelyOffline()) {
        hadNetworkError = true;
      }

      const filtered = (userCompanies || []).filter((c: any) => {
        if (isRealUser && c.id === 'local-company-1') return false;
        if (isRealUser && c.created_by !== session.user.id && c.user_id !== session.user.id) return false;
        return true;
      });

      if (filtered.length > 0) {
        cacheAuthorizedWorkspaces(filtered, hadNetworkError);
        const firstComp = filtered[0];
        setActiveCompany(firstComp);
        saveCompanyToStorage(firstComp);
        if (isRealUser && !hadNetworkError) {
          await supabase.from('profiles').upsert({ id: session.user.id, active_company_id: firstComp.id });
        }
      } else if (hadNetworkError) {
        // Offline fallback 1: restore from dedicated IndexedDB `workspace_cache` strictly scoped to this user
        const cachedWorkspaces = isRealUser
          ? (await getWorkspaceCacheByUser(session.user.id)).filter(
              (w) =>
                !w.is_deleted &&
                w.id !== 'local-company-1' &&
                w.userId === session.user.id
            )
          : [];

        const matchedCached =
          (targetId && cachedWorkspaces.find((w) => w.id === targetId)) ||
          (storedId && cachedWorkspaces.find((w) => w.id === storedId)) ||
          cachedWorkspaces[0] ||
          null;

        if (matchedCached) {
          const restored: Company = {
            id: matchedCached.id,
            name: matchedCached.name,
            gstin: matchedCached.gstin,
            address: matchedCached.address,
            phone: matchedCached.phone,
            partner_company_id: matchedCached.partner_company_id || undefined,
            created_by: matchedCached.created_by || session.user.id,
            user_id: matchedCached.user_id || session.user.id
          };
          upsertToIDB('companies', [{ ...restored, is_deleted: false }]).catch(() => {});
          setActiveCompany(restored);
          saveCompanyToStorage(restored);
          return;
        }

        // Offline fallback 2: preserve the previously selected active workspace for this exact user
        // rather than clearing localStorage during a temporary disconnect.
        const scopedUserId = localStorage.getItem('active_idb_user_id');
        const cachedName = localStorage.getItem('activeCompanyName');
        if (storedId && cachedName && (!isRealUser || (storedId !== 'local-company-1' && scopedUserId === session.user.id))) {
          const restoredFromStorage: Company = {
            id: storedId,
            name: cachedName,
            gstin: localStorage.getItem('activeCompanyGstin') || '',
            address: localStorage.getItem('activeCompanyAddress') || '',
            user_id: session.user.id,
            created_by: session.user.id,
          };
          upsertToIDB('companies', [{ ...restoredFromStorage, is_deleted: false }]).catch(() => {});
          setActiveCompany(restoredFromStorage);
        }
      } else {
        setActiveCompany(null);
        saveCompanyToStorage(null);
      }
    } catch (err: any) {
      if (isNetworkError(err)) {
        console.warn("Context refresh offline unexpected warning:", err?.message || err);
      } else {
        console.error("Context refresh error:", err);
      }
    } finally {
      setLoading(false);
    }
  }, [currentUserId, isDeviceVerified]);

  const setCompany = async (company: Company) => {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        console.error("Context setCompany session error:", error);
        return;
      }
      const session = data?.session;
      if (!session) return;

      if (
        session.user.id !== 'local-user-1' &&
        company.created_by &&
        company.created_by !== session.user.id &&
        company.user_id !== session.user.id
      ) {
        console.warn('[CompanyContext] Rejected attempt to select workspace not owned by current user.');
        return;
      }

      try {
        await supabase
          .from('profiles')
          .upsert({ id: session.user.id, active_company_id: company.id });
      } catch (profileUpsertErr) {
        if (!isNetworkError(profileUpsertErr)) {
          console.warn('Context setCompany profile upsert warning:', profileUpsertErr);
        }
      }

      if (session.user.id !== 'local-user-1') {
        const nowIso = new Date().toISOString();
        saveWorkspaceCacheEntries([
          {
            id: String(company.id),
            userId: session.user.id,
            name: company.name,
            gstin: company.gstin,
            address: company.address,
            phone: company.phone,
            partner_company_id: company.partner_company_id ?? null,
            created_by: company.created_by || session.user.id,
            user_id: company.user_id || session.user.id,
            is_deleted: false,
            raw: company as any,
            cachedAt: nowIso,
            lastSyncedAt: isEffectivelyOffline() ? null : nowIso,
            tablesCached: []
          }
        ]).catch(() => {});
        upsertToIDB('companies', [{ ...company, is_deleted: false }]).catch(() => {});
      }

      saveCompanyToStorage(company);
      setActiveCompany(company);

      if (session.user.id !== 'local-user-1' && !isEffectivelyOffline()) {
        syncUserWorkspaceDataToIndexedDB(session.user.id, true).catch(() => {});
      }
    } catch (err) {
      console.error("Context setCompany error:", err);
    }
  };

  useEffect(() => {
    refresh();
    const handleCompanyUpdate = () => refresh();
    window.addEventListener('companyUpdated', handleCompanyUpdate);
    window.addEventListener('online', handleCompanyUpdate);
    return () => {
      window.removeEventListener('companyUpdated', handleCompanyUpdate);
      window.removeEventListener('online', handleCompanyUpdate);
    };
  }, [refresh]);

  useEffect(() => {
    if (!activeCompany?.id || !isDeviceVerified) return;
    if (isEffectivelyOffline()) return;

    const migrationKey = `zenter_migrated_v1_${activeCompany.id}`;
    if (localStorage.getItem(migrationKey) === 'true') {
      return;
    }

    migrateCustomersToParties(activeCompany.id).then(() => {
      try {
        localStorage.setItem(migrationKey, 'true');
      } catch {}
      window.dispatchEvent(new Event('partiesUpdated'));
      window.dispatchEvent(new Event('stockUpdated'));
    });
  }, [activeCompany?.id, isDeviceVerified]);

  return (
    <CompanyContext.Provider value={{ activeCompany, loading, setCompany, refresh }}>
      {children}
    </CompanyContext.Provider>
  );
};

export const useCompany = () => {
  const context = useContext(CompanyContext);
  if (context === undefined) {
    throw new Error('useCompany must be used within a CompanyProvider');
  }
  return context;
};
