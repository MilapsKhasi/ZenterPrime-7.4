import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import {
  supabase,
  setDeviceVerifiedSession,
  syncUserWorkspaceDataToIndexedDB,
  refreshSessionOnReconnect
} from '../lib/supabase';
import {
  initIndexedDB,
  ensureIDBUserScope,
  recoverInterruptedSyncEntries,
  saveSessionMetadataIDB,
  clearSessionMetadataIDB
} from '../lib/idb';
import { processOfflineSyncQueue } from '../lib/syncEngine';
import {
  checkDeviceAuthorization,
  verifyZPinWithServer,
  enrollZPinWithServer,
  RateLimitInfo,
  clearStoredBrowserVerificationKey
} from '../lib/deviceAuth';

interface DeviceVerificationContextType {
  isCheckingDevice: boolean;
  isDeviceVerified: boolean;
  isPinEnrolled: boolean;
  deviceCheckError: string | null;
  requiresVerification: boolean;
  requiresEnrollment: boolean;
  currentUserId: string | null;
  rateLimit: RateLimitInfo | null;
  lastVerified: number | null;
  verifyPin: (pin: string) => Promise<{ success: boolean; error?: string }>;
  enrollPin: (pin: string, confirmPin: string) => Promise<{ success: boolean; error?: string }>;
  refreshDeviceStatus: (force?: boolean) => Promise<void>;
  resetDeviceSession: () => void;
}

const DeviceVerificationContext = createContext<DeviceVerificationContextType | undefined>(undefined);

export const DeviceVerificationProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [isCheckingDevice, setIsCheckingDevice] = useState<boolean>(true);
  const [isDeviceVerified, setIsDeviceVerified] = useState<boolean>(false);
  const [isPinEnrolled, setIsPinEnrolled] = useState<boolean>(false);
  const [deviceCheckError, setDeviceCheckError] = useState<string | null>(null);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [lastVerified, setLastVerified] = useState<number | null>(null);

  const isDeviceVerifiedRef = React.useRef(isDeviceVerified);
  isDeviceVerifiedRef.current = isDeviceVerified;

  const verifiedUserIdRef = React.useRef<string | null>(null);
  const checkedUserIdRef = React.useRef<string | null>(null);
  const currentUserIdRef = React.useRef<string | null>(null);
  currentUserIdRef.current = currentUserId;
  const wasOfflineVerifiedRef = React.useRef<boolean>(false);
  const inFlightCheckRef = React.useRef<Promise<void> | null>(null);

  const checkStatus = useCallback(async (force = true) => {
    if (inFlightCheckRef.current) {
      return inFlightCheckRef.current;
    }

    const checkPromise = (async () => {
      try {
        // Explicit offline demo mode bypass ONLY for the synthetic offline demo account
        if (typeof window !== 'undefined' && localStorage.getItem('use_offline_mode') === 'true') {
          let offlineUserId: string | null = null;
          try {
            const raw = localStorage.getItem('local_session_user');
            if (raw) offlineUserId = JSON.parse(raw)?.id || null;
          } catch {}

          if (offlineUserId === 'local-user-1') {
            setCurrentUserId('local-user-1');
            setDeviceCheckError(null);
            setIsPinEnrolled(true);
            setIsDeviceVerified(true);
            setDeviceVerifiedSession(true);
            verifiedUserIdRef.current = 'local-user-1';
            checkedUserIdRef.current = 'local-user-1';
            setLastVerified(Date.now());
            setIsCheckingDevice(false);
            return;
          }
        }

        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user;

        if (!user) {
          verifiedUserIdRef.current = null;
          checkedUserIdRef.current = null;
          setIsCheckingDevice(false);
          setIsDeviceVerified(false);
          setIsPinEnrolled(false);
          setDeviceCheckError(null);
          setDeviceVerifiedSession(false);
          setCurrentUserId(null);
          setLastVerified(null);
          return;
        }

        // If user switched accounts, reset previous verification state & purge stale IDB scope immediately
        if (currentUserIdRef.current && currentUserIdRef.current !== user.id) {
          verifiedUserIdRef.current = null;
          checkedUserIdRef.current = null;
          setIsDeviceVerified(false);
          setDeviceVerifiedSession(false);
          setIsPinEnrolled(false);
          setDeviceCheckError(null);
          setLastVerified(null);
          setRateLimit(null);
        }

        await initIndexedDB();
        await ensureIDBUserScope(user.id);
        await recoverInterruptedSyncEntries().catch(() => {});

        // Reuse verified state for ordinary tab switches / visibility re-checks within the same verified user
        if (!force && isDeviceVerifiedRef.current && verifiedUserIdRef.current === user.id) {
          setCurrentUserId(user.id);
          setIsCheckingDevice(false);
          return;
        }

        setCurrentUserId(user.id);

        if (checkedUserIdRef.current !== user.id && (!isDeviceVerifiedRef.current || verifiedUserIdRef.current !== user.id)) {
          setIsCheckingDevice(true);
        }

        const result = await checkDeviceAuthorization(user.id);
        checkedUserIdRef.current = user.id;

        if (result.rateLimit) {
          setRateLimit(result.rateLimit);
        }

        if (!result.success) {
          // If this same user was already verified (online or via desktop cryptographic store)
          // and hit a transient retryable network failure, keep the verified session alive.
          if (result.retryable && isDeviceVerifiedRef.current && verifiedUserIdRef.current === user.id) {
            setDeviceCheckError(null);
            return;
          }

          // Fail closed: do NOT guess enrollment state or grant access on server/DB errors
          verifiedUserIdRef.current = null;
          wasOfflineVerifiedRef.current = false;
          setIsDeviceVerified(false);
          setDeviceVerifiedSession(false);
          setLastVerified(null);
          setDeviceCheckError(result.error || 'Unable to verify device security status. Please retry.');
          return;
        }

        setDeviceCheckError(null);
        setIsPinEnrolled(result.pinEnrolled);

        if (result.deviceVerified) {
          verifiedUserIdRef.current = user.id;
          wasOfflineVerifiedRef.current = Boolean(result.offlineVerified);
          setIsDeviceVerified(true);
          setDeviceVerifiedSession(true);
          setLastVerified(Date.now());
          const nowIso = new Date().toISOString();
          saveSessionMetadataIDB({
            userId: user.id,
            email: user.email || '',
            activeWorkspaceId: typeof window !== 'undefined' ? localStorage.getItem('activeCompanyId') : null,
            lastOnlineVerifiedAt: result.offlineVerified ? (localStorage.getItem('device_last_verified') || nowIso) : nowIso,
            updatedAt: nowIso
          }).catch(() => {});
          if (!result.offlineVerified) {
            processOfflineSyncQueue()
              .catch(() => {})
              .finally(() => {
                syncUserWorkspaceDataToIndexedDB(user.id).catch(() => {});
              });
          }
        } else {
          verifiedUserIdRef.current = null;
          wasOfflineVerifiedRef.current = false;
          setIsDeviceVerified(false);
          setDeviceVerifiedSession(false);
          setLastVerified(null);
        }
      } catch (err: any) {
        console.error('[DeviceContext] Check status error:', err);
        verifiedUserIdRef.current = null;
        wasOfflineVerifiedRef.current = false;
        setIsDeviceVerified(false);
        setDeviceVerifiedSession(false);
        setLastVerified(null);
        setDeviceCheckError(err?.message || 'Unable to verify device security status. Please retry.');
      } finally {
        setIsCheckingDevice(false);
        inFlightCheckRef.current = null;
      }
    })();

    inFlightCheckRef.current = checkPromise;
    return checkPromise;
  }, []);

  useEffect(() => {
    checkStatus(true);

    const { data: authListener } = supabase.auth.onAuthStateChange((event: any, session: any) => {
      const sessionUserId = session?.user?.id || null;

      if (event === 'SIGNED_OUT' || !session?.user) {
        const prevUid = verifiedUserIdRef.current || currentUserIdRef.current;
        verifiedUserIdRef.current = null;
        checkedUserIdRef.current = null;
        wasOfflineVerifiedRef.current = false;
        setIsDeviceVerified(false);
        setDeviceVerifiedSession(false);
        setIsPinEnrolled(false);
        setDeviceCheckError(null);
        setLastVerified(null);
        setIsCheckingDevice(false);
        setCurrentUserId(null);
        setRateLimit(null);
        clearSessionMetadataIDB(prevUid || undefined).catch(() => {});
        return;
      }

      if (event === 'SIGNED_IN') {
        const isSameVerifiedUser = Boolean(
          verifiedUserIdRef.current && sessionUserId && verifiedUserIdRef.current === sessionUserId
        );
        const isSameCheckedUser = Boolean(
          checkedUserIdRef.current && sessionUserId && checkedUserIdRef.current === sessionUserId
        );
        if (!isDeviceVerifiedRef.current || !isSameVerifiedUser) {
          if (!isSameCheckedUser) {
            verifiedUserIdRef.current = null;
            checkedUserIdRef.current = null;
            wasOfflineVerifiedRef.current = false;
            setIsDeviceVerified(false);
            setDeviceVerifiedSession(false);
            setIsPinEnrolled(false);
            checkStatus(true);
          } else {
            checkStatus(false);
          }
        }
      } else if (event === 'TOKEN_REFRESHED') {
        const isSameUser = Boolean(
          verifiedUserIdRef.current && sessionUserId && verifiedUserIdRef.current === sessionUserId
        );
        if (!isDeviceVerifiedRef.current || !isSameUser) {
          checkStatus(false);
        }
      }
    });

    const handleOnlineReconnect = async () => {
      const uid = currentUserIdRef.current;
      if (!uid || uid === 'local-user-1') return;

      // Refresh expired Supabase JWT first so online device verification uses a fresh token
      await refreshSessionOnReconnect();

      // Re-verify online if we were offline-verified or stuck on a retryable error
      if (wasOfflineVerifiedRef.current || !isDeviceVerifiedRef.current) {
        await checkStatus(true);
      } else {
        // Flush pending offline transactions BEFORE pulling fresh remote snapshots
        await processOfflineSyncQueue({ forceRetry: true }).catch(() => {});
        syncUserWorkspaceDataToIndexedDB(uid, true).catch(() => {});
      }
    };

    window.addEventListener('online', handleOnlineReconnect);

    return () => {
      authListener?.subscription?.unsubscribe();
      window.removeEventListener('online', handleOnlineReconnect);
    };
  }, [checkStatus]);

  const verifyPin = async (pin: string): Promise<{ success: boolean; error?: string }> => {
    const res = await verifyZPinWithServer(pin, currentUserId);

    if (res.verified) {
      setDeviceCheckError(null);
      setIsPinEnrolled(true);
      setIsDeviceVerified(true);
      setDeviceVerifiedSession(true);
      setLastVerified(Date.now());
      if (currentUserId) {
        verifiedUserIdRef.current = currentUserId;
        syncUserWorkspaceDataToIndexedDB(currentUserId).catch(() => {});
      }
      return { success: true };
    }

    if (res.locked) {
      setRateLimit({
        allowed: false,
        remainingAttempts: 0,
        retryAfterSeconds: res.retryAfterSeconds,
        lockedUntil: res.lockedUntil
      });
    } else if (typeof res.remainingAttempts === 'number') {
      setRateLimit({
        allowed: res.remainingAttempts > 0,
        remainingAttempts: res.remainingAttempts,
        retryAfterSeconds: res.retryAfterSeconds,
        lockedUntil: res.lockedUntil
      });
    }

    return { success: false, error: res.error || 'Verification failed' };
  };

  const enrollPin = async (pin: string, confirmPin: string): Promise<{ success: boolean; error?: string }> => {
    const res = await enrollZPinWithServer(pin, confirmPin, currentUserId);

    if (res.alreadyEnrolled) {
      await checkStatus(true);
      return { success: false, error: res.error || 'Z-PIN is already configured for this account.' };
    }

    if (res.success) {
      setDeviceCheckError(null);
      setIsPinEnrolled(true);
      setIsDeviceVerified(true);
      setDeviceVerifiedSession(true);
      setLastVerified(Date.now());
      if (currentUserId) {
        verifiedUserIdRef.current = currentUserId;
        syncUserWorkspaceDataToIndexedDB(currentUserId).catch(() => {});
      }
      return { success: true };
    }

    return { success: false, error: res.error || 'Failed to enroll Z-PIN' };
  };

  const resetDeviceSession = () => {
    const uid = currentUserIdRef.current;
    verifiedUserIdRef.current = null;
    setIsDeviceVerified(false);
    setDeviceVerifiedSession(false);
    setDeviceCheckError(null);
    setLastVerified(null);
    localStorage.removeItem('device_last_verified');
    clearSessionMetadataIDB(uid || undefined).catch(() => {});
    clearStoredBrowserVerificationKey(uid).catch(() => {});
  };

  const requiresEnrollment = Boolean(currentUserId && !isCheckingDevice && !deviceCheckError && !isPinEnrolled);
  const requiresVerification = Boolean(
    currentUserId && !isCheckingDevice && !deviceCheckError && isPinEnrolled && !isDeviceVerified
  );

  return (
    <DeviceVerificationContext.Provider
      value={{
        isCheckingDevice,
        isDeviceVerified,
        isPinEnrolled,
        deviceCheckError,
        requiresVerification,
        requiresEnrollment,
        currentUserId,
        rateLimit,
        lastVerified,
        verifyPin,
        enrollPin,
        refreshDeviceStatus: checkStatus,
        resetDeviceSession
      }}
    >
      {children}
    </DeviceVerificationContext.Provider>
  );
};

export const useDeviceVerification = () => {
  const context = useContext(DeviceVerificationContext);
  if (!context) {
    throw new Error('useDeviceVerification must be used within a DeviceVerificationProvider');
  }
  return context;
};
