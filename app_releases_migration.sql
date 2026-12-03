-- ZenterPrime Auto-Update Release Registry Migration
-- Run this SQL once in your Supabase SQL Editor.
-- Stores release metadata & direct GitHub Releases .exe download URLs (uses 0 MB of Supabase Storage).

CREATE TABLE IF NOT EXISTS public.app_releases (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  version text NOT NULL UNIQUE,
  tag text NOT NULL,
  release_name text,
  release_notes text DEFAULT '',
  setup_download_url text NOT NULL,
  portable_download_url text,
  setup_file_name text,
  setup_size_bytes bigint,
  release_page_url text,
  channel text NOT NULL DEFAULT 'stable',
  is_mandatory boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  published_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_releases_active_published
  ON public.app_releases (is_active, published_at DESC);

ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active app releases" ON public.app_releases;
CREATE POLICY "Public can view active app releases"
  ON public.app_releases
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

-- Note: INSERT / UPDATE / DELETE are intentionally restricted to service_role only
-- (executed securely inside GitHub Actions using SUPABASE_SERVICE_ROLE_KEY).
GRANT SELECT ON public.app_releases TO anon, authenticated;
