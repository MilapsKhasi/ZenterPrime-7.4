import fs from 'fs';
import os from 'os';
import path from 'path';

export interface UserPinRecord {
  userId: string;
  email: string;
  pinHash: string;
  salt: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisteredDeviceRecord {
  id: string;
  userId: string;
  credentialHash: string;
  deviceName: string;
  createdAt: string;
  lastVerifiedAt: string;
  isRevoked: boolean;
}

export interface RateLimitRecord {
  userId: string;
  failedAttempts: number;
  lockoutCount: number;
  lockedUntil: string | null;
  lastAttemptAt: string;
}

export interface SecurityStoreData {
  pins: Record<string, UserPinRecord>; // keyed by userId
  devices: Record<string, RegisteredDeviceRecord>; // keyed by device id
  rateLimits: Record<string, RateLimitRecord>; // keyed by userId
}

const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.NETLIFY
);

const DATA_DIR = IS_SERVERLESS
  ? path.join(os.tmpdir(), 'zenterprime-security-data')
  : path.resolve(process.cwd(), 'data');
const STORE_FILE = path.join(DATA_DIR, 'security_store.json');

let diskWritable = true;

let inMemoryStore: SecurityStoreData = {
  pins: {},
  devices: {},
  rateLimits: {}
};

function ensureDirExists() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadSecurityStore(): SecurityStoreData {
  if (!diskWritable) return inMemoryStore;
  try {
    ensureDirExists();
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        inMemoryStore = {
          pins: parsed.pins || {},
          devices: parsed.devices || {},
          rateLimits: parsed.rateLimits || {}
        };
      }
    } else if (!IS_SERVERLESS) {
      saveSecurityStore(inMemoryStore);
    }
  } catch (err: any) {
    if (err?.code === 'EROFS' || err?.code === 'EACCES' || err?.code === 'EPERM') {
      diskWritable = false;
    } else {
      console.warn('[SecurityStore] Using in-memory store:', err?.message || err);
    }
  }
  return inMemoryStore;
}

export function saveSecurityStore(data: SecurityStoreData): void {
  inMemoryStore = data;
  if (!diskWritable) return;
  try {
    ensureDirExists();
    // Atomic write via temp file
    const tempFile = `${STORE_FILE}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tempFile, STORE_FILE);
  } catch (err: any) {
    if (err?.code === 'EROFS' || err?.code === 'EACCES' || err?.code === 'EPERM') {
      diskWritable = false;
    } else {
      console.warn('[SecurityStore] Could not persist store to disk, keeping in-memory:', err?.message || err);
    }
  }
}

export function getStore(): SecurityStoreData {
  return inMemoryStore;
}
