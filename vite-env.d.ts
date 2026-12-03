/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface ElectronDeviceSecurityAPI {
  check: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    browser_verification_key?: string | null;
    offlineHint?: boolean;
  }) => Promise<any>;
  verifyPin: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    pin: string;
    deviceName: string;
  }) => Promise<any>;
  enrollPin: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    pin: string;
    confirmPin: string;
    deviceName: string;
  }) => Promise<any>;
  list: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
  }) => Promise<{ success: boolean; devices?: any[]; error?: string }>;
  revoke: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    deviceId?: string;
    browser_verification_key?: string;
  }) => Promise<{ success: boolean; message?: string; error?: string }>;
}

interface ElectronLicenseAPI {
  status: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    deviceFingerprint?: string;
    deviceName?: string;
    offlineHint?: boolean;
  }) => Promise<any>;
  activate: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    licenseKey: string;
    deviceFingerprint?: string;
    deviceName?: string;
    forceTransfer?: boolean;
  }) => Promise<any>;
  heartbeat: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    deviceFingerprint?: string;
    deviceName?: string;
  }) => Promise<any>;
  transfer: (payload: {
    token: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    deviceFingerprint?: string;
    deviceName?: string;
    releaseDeviceId?: string | null;
  }) => Promise<any>;
  clearCache: (payload?: { userId?: string }) => Promise<{ success: boolean }>;
}

interface ElectronUpdaterProgress {
  status: 'downloading' | 'downloaded' | 'error';
  version?: string;
  receivedBytes: number;
  totalBytes: number;
  percent: number | null;
  filePath?: string;
}

interface ElectronUpdaterAPI {
  download: (payload: {
    downloadUrl: string;
    fileName?: string | null;
    version?: string;
  }) => Promise<{ success: boolean; filePath?: string; receivedBytes?: number; error?: string }>;
  cancelDownload: () => Promise<{ success: boolean }>;
  installAndRestart: (payload: { filePath: string }) => Promise<{ success: boolean; error?: string }>;
  openReleaseUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
  onProgress: (callback: (progress: ElectronUpdaterProgress) => void) => () => void;
}

interface ElectronAPI {
  isElectron: boolean;
  platform: string;
  getVersion: () => Promise<string>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange?: (callback: (isMaximized: boolean) => void) => () => void;
  minimize: () => void;
  maximize: () => void;
  close: () => void;
  deviceSecurity?: ElectronDeviceSecurityAPI;
  license?: ElectronLicenseAPI;
  updater?: ElectronUpdaterAPI;
}

interface Window {
  electronAPI?: ElectronAPI;
}
