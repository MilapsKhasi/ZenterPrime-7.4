import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  handleDeviceCheck,
  handleVerifyPin,
  handleEnrollPin,
  handleListDevices,
  handleRevokeDevice
} from './server/deviceApiHandlers.js';
import {
  handleLicenseStatus,
  handleLicenseActivate,
  handleBeaconHeartbeat,
  handleBeaconTransfer,
  handleLicenseKeyLookup,
  handleLicenseVerifyPassword,
  handleLicenseVerifyZPinLogin,
  handleLaunchLockStatus
} from './server/licenseApiHandlers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load local .env file on server startup if present (never overwrites existing process.env)
try {
  const envPath = path.resolve(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const k = line.slice(0, eqIdx).trim();
      let v = line.slice(eqIdx + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k && process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  }
} catch {
  // Ignore unreadable .env file safely
}

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '16kb' }));

/* ========================================================================== */
/* Device Verification API Routes (Shared with Vercel Serverless Functions)   */
/* ========================================================================== */

app.all('/api/auth/device/check', (req: Request, res: Response) => {
  void handleDeviceCheck(req, res);
});

app.all('/api/auth/device/verify-pin', (req: Request, res: Response) => {
  void handleVerifyPin(req, res);
});

app.all('/api/auth/device/enroll-pin', (req: Request, res: Response) => {
  void handleEnrollPin(req, res);
});

app.all('/api/auth/device/list', (req: Request, res: Response) => {
  void handleListDevices(req, res);
});

app.all('/api/auth/device/revoke', (req: Request, res: Response) => {
  void handleRevokeDevice(req, res);
});

/* ========================================================================== */
/* Account-Based Licensing & License Beacon API Routes                        */
/* ========================================================================== */

app.all('/api/license/status', (req: Request, res: Response) => {
  void handleLicenseStatus(req, res);
});

app.all('/api/license/activate', (req: Request, res: Response) => {
  void handleLicenseActivate(req, res);
});

app.all('/api/license/lookup-key', (req: Request, res: Response) => {
  void handleLicenseKeyLookup(req, res);
});

app.all('/api/license/verify-password', (req: Request, res: Response) => {
  void handleLicenseVerifyPassword(req, res);
});

app.all('/api/license/verify-zpin-login', (req: Request, res: Response) => {
  void handleLicenseVerifyZPinLogin(req, res);
});

app.all('/api/license/beacon/heartbeat', (req: Request, res: Response) => {
  void handleBeaconHeartbeat(req, res);
});

app.all('/api/license/beacon/transfer', (req: Request, res: Response) => {
  void handleBeaconTransfer(req, res);
});

app.all('/api/launch-lock/status', (req: Request, res: Response) => {
  void handleLaunchLockStatus(req, res);
});

/* ========================================================================== */
/* API 404 Boundary (Prevent /api/* from ever falling back to SPA HTML 200)   */
/* ========================================================================== */

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

/* ========================================================================== */
/* Vite Dev Server Middleware or Static Production Serve                       */
/* ========================================================================== */

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.use((_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist/index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true'
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[ZenterPrime Server] Full-stack application running on http://localhost:${PORT} and http://127.0.0.1:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[ZenterPrime Server] Startup error:', err);
  process.exit(1);
});
