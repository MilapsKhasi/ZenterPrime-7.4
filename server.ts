import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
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
  handleBeaconTransfer
} from './server/licenseApiHandlers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

app.all('/api/license/beacon/heartbeat', (req: Request, res: Response) => {
  void handleBeaconHeartbeat(req, res);
});

app.all('/api/license/beacon/transfer', (req: Request, res: Response) => {
  void handleBeaconTransfer(req, res);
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
