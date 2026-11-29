export const DEFAULT_SUPABASE_URL = 'https://blbaolnlzohguwqiyflg.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJsYmFvbG5sem9oZ3V3cWl5ZmxnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjgxMjY2ODgsImV4cCI6MjA4MzcwMjY4OH0.nGCG_M3-m2hNnP8Nu0aftZ1Ug0OheU5GmbGNr-Iwxxg';

const DEFAULT_PROJECT_REF = 'blbaolnlzohguwqiyflg';

function cleanRawString(value?: string | null): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^['"]|['"]$/g, '').trim();
}

function cleanApiKeyString(value?: string | null): string {
  let cleaned = cleanRawString(value);
  if (cleaned.toLowerCase().startsWith('bearer ')) {
    cleaned = cleaned.slice(7).trim();
  }
  // Strip accidental line breaks or whitespace introduced during copy/paste into env dashboards
  cleaned = cleaned.replace(/\s+/g, '');
  return cleaned;
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function extractSupabaseProjectRef(url: string): string | null {
  try {
    const parsed = new URL(url);
    const match = parsed.hostname.match(/^([a-z0-9-]+)\.supabase\.co$/i);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function decodeBase64UrlToJson(segment: string): Record<string, any> | null {
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64.length % 4)) % 4;
    const padded = base64 + '='.repeat(padLen);

    let decoded = '';
    if (typeof atob === 'function') {
      decoded = atob(padded);
    } else if (typeof Buffer !== 'undefined') {
      decoded = Buffer.from(padded, 'base64').toString('utf8');
    } else {
      return null;
    }

    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isValidSupabaseClientKey(key: string, expectedProjectRef: string | null): boolean {
  if (!key || key.length < 24) return false;
  if (isValidHttpUrl(key)) return false;

  // Support modern Supabase publishable keys (sb_publishable_...)
  if (key.startsWith('sb_publishable_')) {
    return key.length >= 28;
  }

  // Reject secret keys accidentally placed in public client env vars
  if (key.startsWith('sb_secret_')) {
    return false;
  }

  // Validate legacy/standard Supabase JWT anon key format and project ref match
  const parts = key.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length < 8)) {
    return false;
  }

  const header = decodeBase64UrlToJson(parts[0]);
  const payload = decodeBase64UrlToJson(parts[1]);
  if (!header || !payload) {
    return false;
  }

  // Standard HS256 JWT signatures are 32 bytes (43 base64url characters); catch truncated/corrupted copies
  if (header.alg === 'HS256' && parts[2].length !== 43) {
    return false;
  }

  // Never accept a service_role key as a public client anon key
  if (payload.role === 'service_role') {
    return false;
  }

  if (typeof payload.iss === 'string' && !payload.iss.toLowerCase().includes('supabase')) {
    return false;
  }

  if (
    expectedProjectRef &&
    typeof payload.ref === 'string' &&
    payload.ref.trim().length > 0 &&
    payload.ref.toLowerCase() !== expectedProjectRef.toLowerCase()
  ) {
    return false;
  }

  return true;
}

export function resolveSupabaseClientConfig(
  rawUrlInput?: string | null,
  rawKeyInput?: string | null
): { url: string; anonKey: string; usedFallbackKey: boolean } {
  let rawUrl = cleanRawString(rawUrlInput);
  let rawKey = cleanApiKeyString(rawKeyInput);

  // Detect accidentally swapped URL and key environment variables
  if (!isValidHttpUrl(rawUrl) && isValidHttpUrl(cleanRawString(rawKeyInput))) {
    console.warn(
      '[Supabase] Detected swapped SUPABASE_URL and SUPABASE_ANON_KEY environment variables; normalizing automatically.'
    );
    const swappedUrl = cleanRawString(rawKeyInput);
    const swappedKey = cleanApiKeyString(rawUrlInput);
    rawUrl = swappedUrl;
    rawKey = swappedKey;
  }

  const resolvedUrl = isValidHttpUrl(rawUrl) ? normalizeUrl(rawUrl) : DEFAULT_SUPABASE_URL;
  const targetProjectRef = extractSupabaseProjectRef(resolvedUrl);

  if (rawKey && isValidSupabaseClientKey(rawKey, targetProjectRef)) {
    return {
      url: resolvedUrl,
      anonKey: rawKey,
      usedFallbackKey: false
    };
  }

  if (rawKey && targetProjectRef === DEFAULT_PROJECT_REF) {
    console.warn(
      '[Supabase] Configured SUPABASE_ANON_KEY is malformed or does not match the project URL; using default project anon key.'
    );
  }

  // Only fall back to DEFAULT_SUPABASE_ANON_KEY when targeting the default project URL
  if (targetProjectRef === DEFAULT_PROJECT_REF) {
    return {
      url: resolvedUrl,
      anonKey: DEFAULT_SUPABASE_ANON_KEY,
      usedFallbackKey: true
    };
  }

  // Custom Supabase project URL with non-JWT/custom key format: preserve user-provided key if non-empty
  return {
    url: resolvedUrl,
    anonKey: rawKey || DEFAULT_SUPABASE_ANON_KEY,
    usedFallbackKey: !rawKey
  };
}
