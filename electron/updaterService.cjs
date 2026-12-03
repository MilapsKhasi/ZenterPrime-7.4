const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const MAX_REDIRECTS = 8;
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MB safety cap
const DOWNLOAD_TIMEOUT_MS = 180000;

let activeDownloadController = null;

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^0\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function isAllowedDownloadHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (isPrivateOrLoopbackHost(host)) return false;
  if (host === 'github.com' || host.endsWith('.github.com')) return true;
  if (host === 'githubusercontent.com' || host.endsWith('.githubusercontent.com')) return true;
  if (/^[a-z0-9-]+\.supabase\.co$/i.test(host)) return true;
  return false;
}

function validateReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Missing update download URL.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid update download URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Update download URL must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credentials in download URL are not permitted.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Non-standard ports are not permitted for updates.');
  }
  if (!isAllowedDownloadHost(parsed.hostname)) {
    throw new Error(`Untrusted update download host blocked: ${parsed.hostname}`);
  }
  return parsed.toString();
}

function getUpdatesDirectory(app) {
  const baseTemp = path.resolve(app.getPath('temp'));
  const updatesDir = path.resolve(baseTemp, 'ZenterPrimeUpdates');
  if (!updatesDir.startsWith(baseTemp + path.sep)) {
    throw new Error('Invalid updates directory.');
  }
  if (!fs.existsSync(updatesDir)) {
    fs.mkdirSync(updatesDir, { recursive: true });
  }
  return updatesDir;
}

function buildConfinedInstallerPath(app, suggestedFileName, version) {
  const updatesDir = getUpdatesDirectory(app);
  const safeVersion = String(version || 'latest').replace(/[^A-Za-z0-9._-]/g, '');
  let baseName = path.basename(String(suggestedFileName || `ZenterPrime-Setup-${safeVersion}.exe`));
  baseName = baseName.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!baseName.toLowerCase().endsWith('.exe')) {
    baseName = `${baseName}.exe`;
  }
  if (!baseName || baseName === '.exe') {
    baseName = `ZenterPrime-Setup-${safeVersion || 'update'}.exe`;
  }
  const targetPath = path.resolve(updatesDir, baseName);
  if (!targetPath.startsWith(updatesDir + path.sep)) {
    throw new Error('Invalid installer target path.');
  }
  return { updatesDir, targetPath, baseName };
}

function verifyWindowsExecutableHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(2);
    const bytesRead = fs.readSync(fd, buf, 0, 2, 0);
    if (bytesRead < 2 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
      throw new Error('Downloaded file is not a valid Windows executable (.exe).');
    }
  } finally {
    fs.closeSync(fd);
  }
}

function downloadWithValidatedRedirects(targetUrl, destPartPath, onProgress, signal, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let validatedUrl;
    try {
      validatedUrl = validateReleaseUrl(targetUrl);
    } catch (err) {
      reject(err);
      return;
    }

    if (signal && signal.aborted) {
      reject(new Error('Download cancelled.'));
      return;
    }

    const parsed = new URL(validatedUrl);
    const transport = parsed.protocol === 'https:' ? https : http;

    const req = transport.get(
      parsed,
      {
        headers: {
          'User-Agent': 'ZenterPrime-Desktop-Updater/1.0',
          Accept: 'application/octet-stream',
        },
        timeout: DOWNLOAD_TIMEOUT_MS,
      },
      (res) => {
        const statusCode = res.statusCode || 0;

        if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects while downloading update.'));
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, validatedUrl).toString();
          } catch {
            reject(new Error('Invalid redirect URL during update download.'));
            return;
          }
          downloadWithValidatedRedirects(nextUrl, destPartPath, onProgress, signal, redirectsLeft - 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (statusCode !== 200) {
          res.resume();
          reject(new Error(`Update download failed with HTTP ${statusCode}.`));
          return;
        }

        const totalBytes = Number(res.headers['content-length'] || 0) || 0;
        if (totalBytes > MAX_DOWNLOAD_BYTES) {
          res.resume();
          reject(new Error('Update installer exceeds maximum allowed file size.'));
          return;
        }

        let receivedBytes = 0;
        let finished = false;
        const fileStream = fs.createWriteStream(destPartPath, { flags: 'w', mode: 0o700 });

        const cleanupOnAbort = () => {
          if (finished) return;
          finished = true;
          try { req.destroy(); } catch {}
          try { res.destroy(); } catch {}
          try { fileStream.close(); } catch {}
          try { if (fs.existsSync(destPartPath)) fs.unlinkSync(destPartPath); } catch {}
          reject(new Error('Download cancelled.'));
        };

        if (signal) {
          signal.addEventListener('abort', cleanupOnAbort, { once: true });
        }

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_DOWNLOAD_BYTES) {
            finished = true;
            try { req.destroy(); } catch {}
            try { fileStream.close(); } catch {}
            try { if (fs.existsSync(destPartPath)) fs.unlinkSync(destPartPath); } catch {}
            reject(new Error('Update download exceeded maximum allowed size.'));
            return;
          }
          const percent = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null;
          onProgress({ receivedBytes, totalBytes, percent });
        });

        res.on('error', (err) => {
          if (finished) return;
          finished = true;
          try { fileStream.close(); } catch {}
          try { if (fs.existsSync(destPartPath)) fs.unlinkSync(destPartPath); } catch {}
          reject(err);
        });

        fileStream.on('error', (err) => {
          if (finished) return;
          finished = true;
          try { req.destroy(); } catch {}
          try { if (fs.existsSync(destPartPath)) fs.unlinkSync(destPartPath); } catch {}
          reject(err);
        });

        fileStream.on('finish', () => {
          if (finished) return;
          finished = true;
          if (signal) {
            signal.removeEventListener('abort', cleanupOnAbort);
          }
          fileStream.close((closeErr) => {
            if (closeErr) {
              reject(closeErr);
              return;
            }
            resolve({ receivedBytes, totalBytes });
          });
        });

        res.pipe(fileStream);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Update download timed out. Please check your internet connection.'));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function registerUpdaterHandlers(ipcMain, app, shell, getMainWindow) {
  ipcMain.handle('updater:download', async (event, payload = {}) => {
    const { downloadUrl, fileName, version } = payload || {};
    if (activeDownloadController) {
      return { success: false, error: 'An update download is already in progress.' };
    }

    const controller = new AbortController();
    activeDownloadController = controller;

    let partPath = '';
    try {
      const { targetPath } = buildConfinedInstallerPath(app, fileName, version);
      partPath = `${targetPath}.part`;

      const sendProgress = (progress) => {
        const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
        const payloadOut = {
          status: 'downloading',
          version: version || '',
          receivedBytes: progress.receivedBytes,
          totalBytes: progress.totalBytes,
          percent: progress.percent,
        };
        if (win && !win.isDestroyed()) {
          win.webContents.send('updater:download-progress', payloadOut);
        } else if (event && event.sender && !event.sender.isDestroyed()) {
          event.sender.send('updater:download-progress', payloadOut);
        }
      };

      const { receivedBytes, totalBytes } = await downloadWithValidatedRedirects(
        downloadUrl,
        partPath,
        sendProgress,
        controller.signal
      );

      verifyWindowsExecutableHeader(partPath);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      fs.renameSync(partPath, targetPath);

      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const donePayload = {
        status: 'downloaded',
        version: version || '',
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        percent: 100,
        filePath: targetPath,
      };
      if (win && !win.isDestroyed()) {
        win.webContents.send('updater:download-progress', donePayload);
      }

      return {
        success: true,
        filePath: targetPath,
        receivedBytes,
      };
    } catch (err) {
      try {
        if (partPath && fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {}
      const msg = err && err.message ? err.message : 'Failed to download update.';
      return { success: false, error: msg };
    } finally {
      if (activeDownloadController === controller) {
        activeDownloadController = null;
      }
    }
  });

  ipcMain.handle('updater:cancel-download', async () => {
    if (activeDownloadController) {
      activeDownloadController.abort();
      activeDownloadController = null;
      return { success: true };
    }
    return { success: false };
  });

  ipcMain.handle('updater:install-and-restart', async (_event, payload = {}) => {
    try {
      const { filePath } = payload || {};
      if (typeof filePath !== 'string' || !filePath.trim()) {
        return { success: false, error: 'Missing installer file path.' };
      }

      const updatesDir = getUpdatesDirectory(app);
      const resolvedExe = path.resolve(filePath.trim());
      if (!resolvedExe.startsWith(updatesDir + path.sep)) {
        return { success: false, error: 'Blocked installer outside confined updates directory.' };
      }
      if (!resolvedExe.toLowerCase().endsWith('.exe')) {
        return { success: false, error: 'Invalid installer file type.' };
      }
      if (!fs.existsSync(resolvedExe)) {
        return { success: false, error: 'Downloaded installer file not found.' };
      }

      verifyWindowsExecutableHeader(resolvedExe);

      const child = spawn(resolvedExe, [], {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false,
      });
      child.unref();

      setTimeout(() => {
        app.quit();
      }, 350);

      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err && err.message ? err.message : 'Failed to launch update installer.',
      };
    }
  });

  ipcMain.handle('updater:open-release-url', async (_event, targetUrl) => {
    try {
      const validated = validateReleaseUrl(targetUrl);
      await shell.openExternal(validated);
      return { success: true };
    } catch (err) {
      return { success: false, error: err && err.message ? err.message : 'Invalid release URL.' };
    }
  });
}

module.exports = {
  registerUpdaterHandlers,
};
