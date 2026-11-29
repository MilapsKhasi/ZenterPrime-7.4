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
}

interface Window {
  electronAPI?: ElectronAPI;
}
