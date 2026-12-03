import { APP_VERSION } from '../types';
import { realSupabase, isEffectivelyOffline, markNetworkOnline } from './supabase';

export interface AppReleaseRecord {
  id: string;
  version: string;
  tag: string;
  release_name?: string | null;
  release_notes?: string | null;
  setup_download_url: string;
  portable_download_url?: string | null;
  setup_file_name?: string | null;
  setup_size_bytes?: number | null;
  release_page_url?: string | null;
  channel?: string | null;
  is_mandatory?: boolean;
  is_active?: boolean;
  published_at: string;
}

export type UpdateCheckStatus =
  | 'update_available'
  | 'up_to_date'
  | 'offline'
  | 'schema_missing'
  | 'no_releases'
  | 'error';

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  latestRelease: AppReleaseRecord | null;
  checkedAt: string;
  message: string;
}

const AUTO_UPDATE_PREF_KEY = 'zenterprime_auto_update_check';
const SKIPPED_VERSION_KEY = 'zenterprime_skipped_update_version';

export function getAutoUpdateEnabled(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_UPDATE_PREF_KEY);
    return raw === null ? true : raw !== 'false';
  } catch {
    return true;
  }
}

export function setAutoUpdateEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_UPDATE_PREF_KEY, enabled ? 'true' : 'false');
    window.dispatchEvent(new Event('appSettingsChanged'));
  } catch {}
}

export function getSkippedUpdateVersion(): string | null {
  try {
    return localStorage.getItem(SKIPPED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function setSkippedUpdateVersion(version: string | null): void {
  try {
    if (!version) localStorage.removeItem(SKIPPED_VERSION_KEY);
    else localStorage.setItem(SKIPPED_VERSION_KEY, normalizeVersion(version));
  } catch {}
}

export function normalizeVersion(raw: string): string {
  return String(raw || '').trim().replace(/^v/i, '').split('-')[0].trim();
}

/**
 * Compares two semantic version strings (e.g. '7.10.0' vs '7.4.0').
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const partsA = normalizeVersion(a)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const partsB = normalizeVersion(b)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length, 3);
  for (let i = 0; i < maxLen; i++) {
    const va = partsA[i] || 0;
    const vb = partsB[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function getInstalledAppVersion(): Promise<string> {
  try {
    if (typeof window !== 'undefined' && window.electronAPI?.getVersion) {
      const electronVer = await window.electronAPI.getVersion();
      if (electronVer && typeof electronVer === 'string') {
        const normalized = normalizeVersion(electronVer);
        if (/^\d+\.\d+/.test(normalized)) {
          return normalized;
        }
      }
    }
  } catch {}
  return normalizeVersion(APP_VERSION);
}

export function formatBytesCompact(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function sanitizeExternalReleaseUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowed =
      host === 'github.com' ||
      host.endsWith('.github.com') ||
      host === 'githubusercontent.com' ||
      host.endsWith('.githubusercontent.com') ||
      /^[a-z0-9-]+\.supabase\.co$/i.test(host);
    return allowed ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(options?: { force?: boolean }): Promise<UpdateCheckResult> {
  const currentVersion = await getInstalledAppVersion();
  const checkedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (options?.force && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    markNetworkOnline();
  }

  if (isEffectivelyOffline()) {
    return {
      status: 'offline',
      currentVersion,
      latestRelease: null,
      checkedAt,
      message: 'Offline mode active. Connect to the internet to check for updates.',
    };
  }

  try {
    const { data, error } = await realSupabase
      .from('app_releases')
      .select('*')
      .eq('is_active', true)
      .order('published_at', { ascending: false })
      .limit(15);

    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        msg.includes('does not exist') ||
        msg.includes('could not find the table')
      ) {
        return {
          status: 'schema_missing',
          currentVersion,
          latestRelease: null,
          checkedAt,
          message: 'Release table not initialized yet. Run app_releases_migration.sql in Supabase.',
        };
      }
      if (error.code === '42501' || msg.includes('permission denied') || msg.includes('rls')) {
        return {
          status: 'schema_missing',
          currentVersion,
          latestRelease: null,
          checkedAt,
          message: 'Permission denied reading app_releases. Run app_releases_migration.sql to grant public SELECT access.',
        };
      }
      if (msg.includes('failed to fetch') || msg.includes('network')) {
        return {
          status: 'offline',
          currentVersion,
          latestRelease: null,
          checkedAt,
          message: 'Unable to reach release server. Please check your internet connection.',
        };
      }
      return {
        status: 'error',
        currentVersion,
        latestRelease: null,
        checkedAt,
        message: error.message || 'Failed to check for updates.',
      };
    }

    const rows = Array.isArray(data) ? (data as AppReleaseRecord[]) : [];
    if (rows.length === 0) {
      return {
        status: 'no_releases',
        currentVersion,
        latestRelease: null,
        checkedAt,
        message: `You are running v${currentVersion}. No remote releases published in app_releases yet.`,
      };
    }

    // Pick highest semantic version regardless of timestamp order
    const sorted = [...rows].sort((a, b) => compareSemver(b.version, a.version));
    const latest = sorted[0];

    if (compareSemver(latest.version, currentVersion) > 0) {
      return {
        status: 'update_available',
        currentVersion,
        latestRelease: latest,
        checkedAt,
        message: `Update available: v${normalizeVersion(latest.version)} is ready (current: v${currentVersion}).`,
      };
    }

    return {
      status: 'up_to_date',
      currentVersion,
      latestRelease: latest,
      checkedAt,
      message: `Your software is up to date with v${currentVersion}.`,
    };
  } catch (err: any) {
    return {
      status: 'error',
      currentVersion,
      latestRelease: null,
      checkedAt,
      message: err?.message || 'Unexpected error checking for updates.',
    };
  }
}
