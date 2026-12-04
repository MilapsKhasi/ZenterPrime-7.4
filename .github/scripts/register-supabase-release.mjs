/**
 * GitHub Actions Release Sync Script
 * Fetches the newly published GitHub Release assets and upserts version + .exe URLs
 * into Supabase `public.app_releases` using SUPABASE_SERVICE_ROLE_KEY.
 */

const ALLOWED_SUPABASE_HOST_REGEX = /^[a-z0-9-]+\.supabase\.co$/i;

function normalizeSupabaseOrigin(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_SUPABASE_HOST_REGEX.test(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

const DEFAULT_SUPABASE_URL = 'https://blbaolnlzohguwqiyflg.supabase.co';

async function main() {
  const ghToken = (process.env.GH_TOKEN || '').trim();
  const repo = (process.env.GITHUB_REPOSITORY || '').trim();
  const releaseTag = (process.env.RELEASE_TAG || '').trim();
  const releaseVersion = (process.env.RELEASE_VERSION || '').trim().replace(/^v/i, '');
  const rawSupabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();
  const supabaseOrigin = normalizeSupabaseOrigin(rawSupabaseUrl);
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseOrigin) {
    throw new Error(`Invalid Supabase URL configured for release sync: "${rawSupabaseUrl}"`);
  }
  if (!serviceRoleKey) {
    throw new Error(
      'Missing SUPABASE_SERVICE_ROLE_KEY in GitHub Environment "Updates Handeler" (or repository secrets). Add your Supabase service_role key as SUPABASE_SERVICE_ROLE_KEY so releases can be written to public.app_releases.'
    );
  }
  if (!ghToken || !repo || !releaseTag || !releaseVersion) {
    throw new Error('Missing GitHub release environment variables for Supabase sync.');
  }

  console.log(`Syncing release ${releaseTag} (${releaseVersion}) to ${supabaseOrigin}/rest/v1/app_releases...`);

  // Brief retry in case GitHub Release assets are still finalizing right after upload
  let releaseData = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const ghRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(releaseTag)}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${ghToken}`,
        'User-Agent': 'ZenterPrime-Release-Sync',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (ghRes.ok) {
      const json = await ghRes.json();
      if (Array.isArray(json.assets) && json.assets.length > 0) {
        releaseData = json;
        break;
      }
      releaseData = json;
    }
    if (attempt < 5) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  if (!releaseData) {
    throw new Error(`Could not fetch GitHub release details for tag ${releaseTag}.`);
  }

  const exeAssets = (releaseData.assets || []).filter(
    (asset) =>
      asset &&
      typeof asset.name === 'string' &&
      asset.name.toLowerCase().endsWith('.exe') &&
      !asset.name.toLowerCase().includes('__uninstaller')
  );

  const setupAsset =
    exeAssets.find((a) => a.name.toLowerCase().includes('setup')) ||
    exeAssets[0] ||
    null;

  const portableAsset =
    exeAssets.find((a) => a !== setupAsset && !a.name.toLowerCase().includes('setup')) ||
    null;

  if (!setupAsset || !setupAsset.browser_download_url) {
    throw new Error(`No installable .exe asset found on GitHub release ${releaseTag}.`);
  }

  const forceFreshTimestamp = process.env.FORCE_FRESH_TIMESTAMP === 'true';

  const payload = {
    version: releaseVersion,
    tag: releaseTag,
    release_name: releaseData.name || `ZenterPrime ${releaseTag}`,
    release_notes: releaseData.body || '',
    setup_download_url: setupAsset.browser_download_url,
    portable_download_url: portableAsset ? portableAsset.browser_download_url : null,
    setup_file_name: setupAsset.name,
    setup_size_bytes: typeof setupAsset.size === 'number' ? setupAsset.size : null,
    release_page_url: releaseData.html_url || null,
    channel: 'stable',
    is_mandatory: false,
    is_active: true,
    published_at: forceFreshTimestamp
      ? new Date().toISOString()
      : (releaseData.published_at || new Date().toISOString()),
    updated_at: new Date().toISOString(),
  };

  const sbRes = await fetch(`${supabaseOrigin}/rest/v1/app_releases?on_conflict=version`, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(payload),
  });

  if (!sbRes.ok) {
    const errText = await sbRes.text();
    throw new Error(`Supabase app_releases upsert failed (${sbRes.status}): ${errText}`);
  }

  console.log(`Registered release ${releaseTag} (${setupAsset.name}) in Supabase app_releases.`);
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
