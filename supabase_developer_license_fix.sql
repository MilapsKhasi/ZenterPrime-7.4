-- ============================================================================
-- ZenterPrime Developer Account Trial-Expiration Fix & Safe Schema Sync
-- Run this script once in Supabase SQL Editor (Dashboard -> SQL Editor).
--
-- SAFETY GUARANTEES:
--  - Does NOT drop, recreate, or truncate any tables.
--  - Does NOT reset or modify existing customer trial periods or paid licenses.
--  - Does NOT touch SK Enterprise or any company accounting data.
--  - Idempotent: safe to run multiple times.
-- ============================================================================

-- 1. Safely ensure required columns exist on public.profiles without resetting existing rows
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_developer boolean DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS trial_start timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS trial_end timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS license_type text DEFAULT 'evaluation';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS license_status text DEFAULT 'active';

-- Backfill NULL trial timestamps strictly from each account's original created_at (never resets trials)
UPDATE public.profiles
   SET trial_start = COALESCE(trial_start, created_at, now()),
       trial_end = COALESCE(trial_end, COALESCE(trial_start, created_at, now()) + interval '14 days')
 WHERE trial_start IS NULL OR trial_end IS NULL;

-- 2. Prevent regular authenticated users from self-escalating is_developer or license_type = 'developer'
CREATE OR REPLACE FUNCTION public._protect_profile_developer_flag()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  -- Allow postgres superuser / SQL Editor / service_role administrative operations
  IF v_jwt_role = '' OR v_jwt_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_developer := false;
    IF lower(coalesce(NEW.license_type, '')) = 'developer' THEN
      NEW.license_type := 'evaluation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.is_developer IS DISTINCT FROM OLD.is_developer THEN
    NEW.is_developer := OLD.is_developer;
  END IF;

  IF lower(coalesce(NEW.license_type, '')) = 'developer' AND lower(coalesce(OLD.license_type, '')) <> 'developer' THEN
    NEW.license_type := OLD.license_type;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_developer_flag ON public.profiles;
CREATE TRIGGER trg_protect_profile_developer_flag
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public._protect_profile_developer_flag();

-- 3. Mark designated ZenterPrime developer account(s) explicitly in public.profiles
--    (Only updates matching developer email rows; existing customer profiles are untouched.)
INSERT INTO public.profiles (id, full_name, is_developer, license_type, license_status, created_at)
SELECT u.id,
       COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
       true,
       'developer',
       'active',
       COALESCE(u.created_at, now())
  FROM auth.users u
 WHERE lower(trim(u.email)) IN ('milapkhasi04@gmail.com', 'khasimilap@gmail.com')
ON CONFLICT (id) DO UPDATE
  SET is_developer = true,
      license_type = 'developer',
      license_status = 'active';

-- Also ensure any profile already flagged is_developer = true has active developer status
UPDATE public.profiles
   SET license_type = 'developer',
       license_status = 'active'
 WHERE is_developer = true;

-- 4. Safely ensure compatibility columns on public.licenses (no destructive changes)
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS billing_cycle text DEFAULT 'monthly';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS billing_period text DEFAULT 'monthly';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS price_inr integer;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS max_devices integer DEFAULT 1;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS starts_at timestamptz;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT false;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS license_type text DEFAULT 'standard';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS is_developer boolean DEFAULT false;

-- Sync billing_cycle from existing billing_period where needed without overwriting valid values
UPDATE public.licenses
   SET billing_cycle = COALESCE(NULLIF(trim(billing_cycle), ''), NULLIF(trim(billing_period), ''), 'monthly')
 WHERE billing_cycle IS NULL OR trim(billing_cycle) = '';

-- 5. Verification query: confirm developer account(s) are properly flagged and active
SELECT u.email,
       p.id,
       p.is_developer,
       p.license_type,
       p.license_status,
       p.created_at
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
 WHERE p.is_developer = true
    OR lower(trim(u.email)) IN ('milapkhasi04@gmail.com', 'khasimilap@gmail.com');
