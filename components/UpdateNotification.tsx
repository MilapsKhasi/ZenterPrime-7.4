import React, { useState, useEffect } from 'react';
import {
  X,
  Gift,
  Zap,
  Shield,
  Layout as LayoutIcon,
  Download,
  RefreshCw,
  CheckCircle2,
  ExternalLink,
  AlertCircle,
  ArrowRight,
  Loader2,
  Rocket,
} from 'lucide-react';
import { APP_VERSION } from '../types';
import {
  checkForAppUpdate,
  formatBytesCompact,
  getAutoUpdateEnabled,
  getInstalledAppVersion,
  getSkippedUpdateVersion,
  normalizeVersion,
  sanitizeExternalReleaseUrl,
  setSkippedUpdateVersion,
  type AppReleaseRecord,
} from '../lib/appUpdater';
import { isElectron } from '../utils/electronHelper';

const WELCOME_VERSION = `v${normalizeVersion(APP_VERSION)}`;
const WELCOME_STORAGE_KEY = `version_popup_shown_${WELCOME_VERSION}`;

const UpdateNotification: React.FC = () => {
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [availableRelease, setAvailableRelease] = useState<AppReleaseRecord | null>(null);
  const [installedVersion, setInstalledVersion] = useState<string>(normalizeVersion(APP_VERSION));
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const [downloadState, setDownloadState] = useState<'idle' | 'downloading' | 'ready' | 'error'>('idle');
  const [downloadPercent, setDownloadPercent] = useState<number>(0);
  const [receivedBytes, setReceivedBytes] = useState<number>(0);
  const [totalBytes, setTotalBytes] = useState<number>(0);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const desktopMode = isElectron();

  useEffect(() => {
    let active = true;
    let onlineCheckSucceeded = false;

    const runUpdateCheck = async (allowWelcomeModal: boolean) => {
      const currentVer = await getInstalledAppVersion();
      if (!active) return;
      setInstalledVersion(currentVer);

      if (getAutoUpdateEnabled()) {
        const res = await checkForAppUpdate();
        if (!active) return;

        if (res.status !== 'offline' && res.status !== 'error') {
          onlineCheckSucceeded = true;
        }

        if (res.status === 'update_available' && res.latestRelease) {
          const skippedVer = getSkippedUpdateVersion();
          const remoteVer = normalizeVersion(res.latestRelease.version);
          if (res.latestRelease.is_mandatory || skippedVer !== remoteVer) {
            setAvailableRelease(res.latestRelease);
            setUpdateModalOpen(true);
            return;
          }
        }
      }

      if (allowWelcomeModal) {
        try {
          const hasShown = localStorage.getItem(WELCOME_STORAGE_KEY);
          if (!hasShown && active) {
            setWelcomeOpen(true);
          }
        } catch {}
      }
    };

    const timer = setTimeout(() => {
      runUpdateCheck(true);
    }, 1800);

    const handleOnlineReconnect = () => {
      if (!onlineCheckSucceeded && active) {
        runUpdateCheck(false);
      }
    };
    const handleManualOpenModal = (ev: Event) => {
      const release = (ev as CustomEvent<AppReleaseRecord>).detail;
      if (release && active) {
        setAvailableRelease(release);
        setDownloadError(null);
        setUpdateModalOpen(true);
      }
    };
    window.addEventListener('online', handleOnlineReconnect);
    window.addEventListener('zenterprime:open-update-modal', handleManualOpenModal);

    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('online', handleOnlineReconnect);
      window.removeEventListener('zenterprime:open-update-modal', handleManualOpenModal);
    };
  }, []);

  useEffect(() => {
    if (!desktopMode || !window.electronAPI?.updater?.onProgress) return;
    const unsubscribe = window.electronAPI.updater.onProgress((progress) => {
      if (progress.status === 'downloading') {
        setDownloadState('downloading');
        setReceivedBytes(progress.receivedBytes || 0);
        setTotalBytes(progress.totalBytes || 0);
        if (typeof progress.percent === 'number') {
          setDownloadPercent(progress.percent);
        }
      } else if (progress.status === 'downloaded' && progress.filePath) {
        setDownloadState('ready');
        setDownloadPercent(100);
        setDownloadedPath(progress.filePath);
      }
    });
    return unsubscribe;
  }, [desktopMode]);

  const handleCloseWelcome = () => {
    try {
      localStorage.setItem(WELCOME_STORAGE_KEY, 'true');
    } catch {}
    setWelcomeOpen(false);
  };

  const handleRemindLater = () => {
    if (availableRelease?.is_mandatory) return;
    setUpdateModalOpen(false);
  };

  const handleSkipVersion = () => {
    if (!availableRelease || availableRelease.is_mandatory) return;
    setSkippedUpdateVersion(availableRelease.version);
    setUpdateModalOpen(false);
  };

  const handleDownloadAndInstall = async () => {
    if (!availableRelease) return;
    const safeDownloadUrl =
      sanitizeExternalReleaseUrl(availableRelease.setup_download_url) ||
      sanitizeExternalReleaseUrl(availableRelease.portable_download_url);
    if (!safeDownloadUrl) {
      setDownloadState('error');
      setDownloadError('Release download link is missing or not from a verified source.');
      return;
    }

    if (desktopMode && window.electronAPI?.updater) {
      setDownloadError(null);
      setDownloadState('downloading');
      setDownloadPercent(0);
      setReceivedBytes(0);
      setTotalBytes(availableRelease.setup_size_bytes || 0);

      const res = await window.electronAPI.updater.download({
        downloadUrl: safeDownloadUrl,
        fileName:
          availableRelease.setup_file_name ||
          `ZenterPrime-Setup-${normalizeVersion(availableRelease.version)}.exe`,
        version: normalizeVersion(availableRelease.version),
      });

      if (res.success && res.filePath) {
        setDownloadedPath(res.filePath);
        setDownloadPercent(100);
        setDownloadState('ready');
      } else {
        setDownloadState('error');
        setDownloadError(res.error || 'Could not download update installer.');
      }
    } else {
      window.open(safeDownloadUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleInstallAndRestart = async () => {
    if (!downloadedPath || !window.electronAPI?.updater) return;
    setInstalling(true);
    setDownloadError(null);
    const res = await window.electronAPI.updater.installAndRestart({ filePath: downloadedPath });
    if (!res.success) {
      setInstalling(false);
      setDownloadState('error');
      setDownloadError(res.error || 'Failed to launch the installer.');
    }
  };

  const handleCancelDownload = async () => {
    if (window.electronAPI?.updater?.cancelDownload) {
      await window.electronAPI.updater.cancelDownload();
    }
    setDownloadState('idle');
    setDownloadPercent(0);
  };

  // Priority 1: Remote Update Available Modal
  if (updateModalOpen && availableRelease) {
    const remoteVer = normalizeVersion(availableRelease.version);
    const safeSetupUrl =
      sanitizeExternalReleaseUrl(availableRelease.setup_download_url) ||
      sanitizeExternalReleaseUrl(availableRelease.portable_download_url);
    const safeReleasePage = sanitizeExternalReleaseUrl(availableRelease.release_page_url);
    const sizeLabel = formatBytesCompact(availableRelease.setup_size_bytes);

    return (
      <div className="fixed inset-0 z-[120] flex items-center justify-center px-4">
        <div
          className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm transition-opacity"
          onClick={handleRemindLater}
        />
        <div className="relative bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200 dark:border-slate-800">
          <div className="relative h-28 bg-gradient-to-r from-[#312e81] to-indigo-700 overflow-hidden flex items-center justify-center px-6">
            <div className="absolute inset-0 opacity-20 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-white via-transparent to-transparent" />
            <div className="relative flex items-center gap-3 text-white">
              <div className="p-2.5 rounded-xl bg-white/15 backdrop-blur-sm">
                <Rocket className="w-7 h-7 text-white" />
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-200 block">
                  Software Update Ready
                </span>
                <h2 className="text-lg font-bold text-white leading-tight">
                  {availableRelease.release_name || `ZenterPrime v${remoteVer}`}
                </h2>
              </div>
            </div>
            {!availableRelease.is_mandatory && (
              <button
                type="button"
                onClick={handleRemindLater}
                className="absolute top-4 right-4 p-2 bg-white/10 hover:bg-white/20 rounded-full text-white transition-colors cursor-pointer"
                aria-label="Close update notification"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="p-6 space-y-4">
            <div className="flex items-center justify-between bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-3 text-xs">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Current Version
                </span>
                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                  v{installedVersion}
                </span>
              </div>
              <ArrowRight className="w-4 h-4 text-indigo-500 shrink-0" />
              <div className="text-right">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 block">
                  New Version
                </span>
                <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  v{remoteVer}
                  {sizeLabel ? ` (${sizeLabel})` : ''}
                </span>
              </div>
            </div>

            {availableRelease.release_notes && (
              <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 max-h-48 overflow-y-auto custom-scrollbar">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                  What&apos;s Included in v{remoteVer}
                </h4>
                <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                  {availableRelease.release_notes}
                </p>
              </div>
            )}

            {downloadState === 'downloading' && (
              <div className="space-y-2 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-xl p-3.5">
                <div className="flex items-center justify-between text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Downloading ZenterPrime v{remoteVer}...
                  </span>
                  <span className="font-mono">
                    {downloadPercent > 0 ? `${downloadPercent}%` : formatBytesCompact(receivedBytes) || 'Starting...'}
                  </span>
                </div>
                <div className="w-full h-2 bg-indigo-100 dark:bg-indigo-900/50 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-200"
                    style={{ width: `${Math.max(4, downloadPercent)}%` }}
                  />
                </div>
                {totalBytes > 0 && (
                  <p className="text-[11px] text-indigo-700 dark:text-indigo-300 font-mono">
                    {formatBytesCompact(receivedBytes)} / {formatBytesCompact(totalBytes)}
                  </p>
                )}
              </div>
            )}

            {downloadState === 'ready' && (
              <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl flex items-start gap-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <div>
                  <p className="font-bold">Update v{remoteVer} downloaded and verified!</p>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5">
                    Click below to close ZenterPrime and launch the installer. All your offline IndexedDB and workspace data stays intact.
                  </p>
                </div>
              </div>
            )}

            {downloadError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-xl flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{downloadError}</span>
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              {downloadState === 'ready' ? (
                <button
                  type="button"
                  onClick={handleInstallAndRestart}
                  disabled={installing}
                  className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-lg shadow-emerald-600/20 transition-all active:scale-95 flex items-center justify-center gap-2 text-xs cursor-pointer disabled:opacity-60"
                >
                  {installing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                  <span>{installing ? 'Launching Installer...' : `Install v${remoteVer} & Restart App`}</span>
                </button>
              ) : downloadState === 'downloading' ? (
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="w-full py-2.5 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors text-xs cursor-pointer"
                >
                  Cancel Download
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadAndInstall}
                  disabled={!safeSetupUrl}
                  className="w-full py-3 bg-primary hover:bg-primary-dark text-white font-bold rounded-xl shadow-lg shadow-primary/20 transition-all active:scale-95 flex items-center justify-center gap-2 text-xs cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {desktopMode ? `Download & Install v${remoteVer}` : `Download ZenterPrime v${remoteVer} (.exe)`}
                  </span>
                </button>
              )}

              <div className="flex items-center justify-between pt-1 text-[11px]">
                {!availableRelease.is_mandatory ? (
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleRemindLater}
                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-semibold cursor-pointer"
                    >
                      Remind Me Later
                    </button>
                    <button
                      type="button"
                      onClick={handleSkipVersion}
                      className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                    >
                      Skip v{remoteVer}
                    </button>
                  </div>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400 font-semibold">
                    Recommended release update
                  </span>
                )}

                {safeReleasePage && (
                  <a
                    href={safeReleasePage}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-semibold"
                  >
                    <span>GitHub Release</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Priority 2: One-time release welcome popup for newly installed version
  if (!welcomeOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm transition-opacity" onClick={handleCloseWelcome} />
      <div className="relative bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200 dark:border-slate-800">
        <div className="relative h-28 bg-[#312e81] overflow-hidden flex items-center justify-center">
          <div className="absolute inset-0 opacity-20 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-white via-transparent to-transparent" />
          <Gift className="w-12 h-12 text-white" />
          <button
            type="button"
            onClick={handleCloseWelcome}
            className="absolute top-4 right-4 p-2 bg-white/10 hover:bg-white/20 rounded-full text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          <div className="flex items-center gap-2 mb-1">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              ZenterPrime {WELCOME_VERSION} (Early Access)
            </h2>
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              · Installed
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
            What&apos;s new in {WELCOME_VERSION}: redesigned Workspace Settings, live auto-updates, and persistent offline storage.
          </p>

          <div className="space-y-3 mb-6 max-h-64 overflow-y-auto custom-scrollbar pr-1">
            <div className="flex items-start space-x-2.5">
              <div className="p-1.5 bg-blue-50 dark:bg-blue-900/20 rounded-lg shrink-0">
                <LayoutIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white">Redesigned Workspace Settings Console</h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Grouped navigation, scroll-isolated panels, inline notifications, and streamlined business/tax controls.
                </p>
              </div>
            </div>
            <div className="flex items-start space-x-2.5">
              <div className="p-1.5 bg-emerald-50 dark:bg-emerald-900/20 rounded-lg shrink-0">
                <Download className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white">Built-In Desktop Auto-Updater</h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Checks Supabase release registry and downloads verified Windows installers directly from GitHub Releases.
                </p>
              </div>
            </div>
            <div className="flex items-start space-x-2.5">
              <div className="p-1.5 bg-purple-50 dark:bg-purple-900/20 rounded-lg shrink-0">
                <Shield className="w-4 h-4 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white">Name-Locked Persistent Offline Storage</h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  IndexedDB and desktop userData remain permanently bound to ZenterPrime across every app update.
                </p>
              </div>
            </div>
            <div className="flex items-start space-x-2.5">
              <div className="p-1.5 bg-amber-50 dark:bg-amber-900/20 rounded-lg shrink-0">
                <Zap className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white">Ledger Animations & Stock Group Enhancements</h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Newest-first entries, clean top pop-out animations, and multi-select item assignment in Stock Groups.
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseWelcome}
            className="w-full py-3 bg-primary text-white font-bold rounded-xl shadow-lg shadow-primary/20 hover:bg-primary-dark transition-all active:scale-95 cursor-pointer"
          >
            Explore {WELCOME_VERSION}
          </button>
        </div>
      </div>
    </div>
  );
};

export default UpdateNotification;
