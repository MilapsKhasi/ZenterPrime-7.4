-- ============================================================================
-- ZenterPrime License Key Hint + SHA-256 Lookup, Account Password Setup
-- (stored as SHA-256 in public.users & public.profiles + bcrypt in auth.users)
-- and Z-PIN Verification RPCs
--
-- Run this in Supabase SQL Editor. Keeps RLS enabled on public.licenses and
-- never returns license_key_hint, license_key_hash, z_pin_hash, or password_hash.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 0. Ensure SHA-256 password_hash columns exist on public.users and public.profiles
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_hash text;

-- Server/RPC-only Z-PIN brute-force protection table (RLS enabled, no client policies)
CREATE TABLE IF NOT EXISTS public.license_pin_attempts (
  license_id uuid PRIMARY KEY REFERENCES public.licenses(id) ON DELETE CASCADE,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.license_pin_attempts ENABLE ROW LEVEL SECURITY;

-- 1. Lookup license in public.licenses ONLY by matching license_key_hint + SHA-256 license_key_hash
-- Never returns license_key_hint, license_key_hash, or z_pin_hash to the frontend.
CREATE OR REPLACE FUNCTION public.verify_license_key_for_login(
  p_first_char text,
  p_last_char text,
  p_key_alnum text,
  p_candidate_hashes text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_first text := upper(left(trim(coalesce(p_first_char, '')), 1));
  v_last text := upper(right(trim(coalesce(p_last_char, '')), 1));
  v_alnum text := upper(regexp_replace(coalesce(p_key_alnum, ''), '[^A-Z0-9]', '', 'g'));
  v_hashes text[];
  v_lic record;
  v_hint text;
  v_hint_alnum text;
  v_hash_clean text;
  v_email text;
BEGIN
  IF length(v_first) <> 1 OR length(v_last) <> 1 OR length(v_alnum) < 4 THEN
    RETURN jsonb_build_object('found', false, 'code', 'INVALID_KEY_FORMAT');
  END IF;

  IF p_candidate_hashes IS NULL OR coalesce(array_length(p_candidate_hashes, 1), 0) = 0 OR array_length(p_candidate_hashes, 1) > 16 THEN
    RETURN jsonb_build_object('found', false, 'code', 'INVALID_HASH_LIST');
  END IF;

  SELECT array_agg(lower(trim(h)))
    INTO v_hashes
    FROM unnest(p_candidate_hashes) AS h
   WHERE length(trim(h)) = 64;

  IF v_hashes IS NULL OR array_length(v_hashes, 1) = 0 THEN
    RETURN jsonb_build_object('found', false, 'code', 'INVALID_HASH_LIST');
  END IF;

  FOR v_lic IN
    SELECT
      l.id,
      l.user_id,
      l.owner_user_id,
      l.owner_email,
      l.business_name,
      l.plan,
      l.edition,
      l.billing_period,
      l.status,
      l.license_status,
      l.license_key_hint,
      l.license_key_hash,
      l.activated_at,
      l.expires_at,
      l.z_pin_hash
    FROM public.licenses l
    WHERE lower(trim(coalesce(l.license_key_hash, ''))) = ANY(v_hashes)
    LIMIT 10
  LOOP
    v_hint := upper(trim(coalesce(v_lic.license_key_hint, '')));
    v_hint_alnum := upper(regexp_replace(v_hint, '[^A-Z0-9]', '', 'g'));
    v_hash_clean := lower(trim(coalesce(v_lic.license_key_hash, '')));

    -- Verify exact first & last character of hint AND SHA-256 hash match
    IF length(v_hint) >= 2
       AND left(v_hint, 1) = v_first
       AND right(v_hint, 1) = v_last
       AND (length(v_hint_alnum) < 2 OR (left(v_hint_alnum, 1) = left(v_alnum, 1) AND right(v_hint_alnum, 1) = right(v_alnum, 1)))
       AND v_hash_clean = ANY(v_hashes) THEN

      v_email := lower(trim(coalesce(v_lic.owner_email, '')));
      IF v_email = '' AND coalesce(v_lic.owner_user_id, v_lic.user_id) IS NOT NULL THEN
        SELECT lower(trim(u.email))
          INTO v_email
          FROM auth.users u
         WHERE u.id = coalesce(v_lic.owner_user_id, v_lic.user_id)
         LIMIT 1;
      END IF;

      RETURN jsonb_build_object(
        'found', true,
        'license', jsonb_build_object(
          'id', v_lic.id,
          'owner_email', nullif(v_email, ''),
          'business_name', v_lic.business_name,
          'plan', coalesce(nullif(trim(v_lic.plan), ''), nullif(trim(v_lic.edition), ''), 'standard'),
          'billing_period', coalesce(nullif(trim(v_lic.billing_period), ''), 'monthly'),
          'status', lower(coalesce(nullif(trim(v_lic.status), ''), nullif(trim(v_lic.license_status), ''), 'pending_activation')),
          'expires_at', v_lic.expires_at,
          'has_z_pin', (v_lic.z_pin_hash IS NOT NULL AND length(trim(v_lic.z_pin_hash)) > 0)
        )
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object('found', false, 'code', 'KEY_NOT_FOUND');
END;
$$;

REVOKE ALL ON FUNCTION public.verify_license_key_for_login(text, text, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_license_key_for_login(text, text, text, text[]) TO anon, authenticated;

-- 2. Verify License Key Hash + Z-PIN Hash, then set up the account password
-- (storing SHA-256 in public.users & public.profiles and updating auth.users),
-- activate/bind the license, and register device verification.
CREATE OR REPLACE FUNCTION public.setup_license_account_with_zpin(
  p_license_id uuid,
  p_license_key_hashes text[],
  p_pin text,
  p_pin_sha256 text,
  p_new_password text,
  p_password_sha256 text,
  p_device_name text DEFAULT 'Desktop Browser',
  p_browser_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_lic record;
  v_prof record;
  v_attempt record;
  v_hashes text[];
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_pin_sha text := lower(trim(coalesce(p_pin_sha256, '')));
  v_clean_pwd_sha text := lower(trim(coalesce(p_password_sha256, '')));
  v_email text;
  v_uid uuid;
  v_user_created timestamptz;
  v_lic_pin_hash text;
  v_prof_pin_hash text;
  v_pin_matched boolean := false;
  v_now timestamptz := now();
  v_new_fails integer := 0;
  v_lock_until timestamptz;
  v_retry_sec integer := 0;
  v_plan text;
  v_billing text;
  v_expires timestamptz;
  v_was_pending boolean := false;
BEGIN
  IF p_license_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'code', 'NOT_FOUND', 'error', 'License record could not be found.');
  END IF;

  IF p_license_key_hashes IS NULL OR coalesce(array_length(p_license_key_hashes, 1), 0) = 0 OR array_length(p_license_key_hashes, 1) > 16 THEN
    RETURN jsonb_build_object('matched', false, 'code', 'INVALID_KEY', 'error', 'License verification failed. Please re-enter your license key.');
  END IF;

  SELECT array_agg(lower(trim(h)))
    INTO v_hashes
    FROM unnest(p_license_key_hashes) AS h
   WHERE length(trim(h)) = 64;

  IF v_hashes IS NULL OR array_length(v_hashes, 1) = 0 THEN
    RETURN jsonb_build_object('matched', false, 'code', 'INVALID_KEY', 'error', 'License verification failed. Please re-enter your license key.');
  END IF;

  IF v_clean_pin !~ '^\d{4}$' THEN
    RETURN jsonb_build_object('matched', false, 'code', 'INVALID_PIN', 'error', 'Please enter a valid 4-digit Z-PIN.');
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 8 OR length(p_new_password) > 128 THEN
    RETURN jsonb_build_object('matched', false, 'code', 'WEAK_PASSWORD', 'error', 'Password must be between 8 and 128 characters.');
  END IF;

  IF v_clean_pwd_sha !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('matched', false, 'code', 'INVALID_PASSWORD_HASH', 'error', 'Invalid password digest.');
  END IF;

  -- Lock candidate license row and verify license_key_hash ownership
  SELECT *
    INTO v_lic
    FROM public.licenses l
   WHERE l.id = p_license_id
   FOR UPDATE;

  IF v_lic.id IS NULL OR NOT (lower(trim(coalesce(v_lic.license_key_hash, ''))) = ANY(v_hashes)) THEN
    RETURN jsonb_build_object('matched', false, 'code', 'KEY_MISMATCH', 'error', 'License key verification failed. Please start again.');
  END IF;

  IF lower(coalesce(v_lic.status, v_lic.license_status, '')) IN ('revoked', 'cancelled') THEN
    RETURN jsonb_build_object('matched', false, 'code', 'LICENSE_INACTIVE', 'error', 'This license is no longer active.');
  END IF;

  -- DB-level Z-PIN rate limit check
  SELECT *
    INTO v_attempt
    FROM public.license_pin_attempts
   WHERE license_id = v_lic.id
   FOR UPDATE;

  IF v_attempt.license_id IS NOT NULL AND v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > v_now THEN
    v_retry_sec := greatest(1, ceil(extract(epoch FROM (v_attempt.locked_until - v_now)))::integer);
    RETURN jsonb_build_object(
      'matched', false,
      'code', 'LOCKED',
      'locked', true,
      'remainingAttempts', 0,
      'retryAfterSeconds', v_retry_sec,
      'error', format('Too many failed Z-PIN attempts. Please wait %s seconds.', v_retry_sec)
    );
  END IF;

  v_email := lower(trim(coalesce(v_lic.owner_email, '')));
  IF v_email = '' AND coalesce(v_lic.owner_user_id, v_lic.user_id) IS NOT NULL THEN
    SELECT lower(trim(u.email))
      INTO v_email
      FROM auth.users u
     WHERE u.id = coalesce(v_lic.owner_user_id, v_lic.user_id)
     LIMIT 1;
  END IF;

  IF v_email IS NULL OR v_email = '' THEN
    RETURN jsonb_build_object('matched', false, 'code', 'EMAIL_MISSING', 'error', 'No account email is linked to this license.');
  END IF;

  -- Find existing auth.users row if already created
  SELECT u.id, u.created_at
    INTO v_uid, v_user_created
    FROM auth.users u
   WHERE (coalesce(v_lic.owner_user_id, v_lic.user_id) IS NOT NULL AND u.id = coalesce(v_lic.owner_user_id, v_lic.user_id))
      OR lower(trim(u.email)) = v_email
   ORDER BY CASE WHEN u.id = coalesce(v_lic.owner_user_id, v_lic.user_id) THEN 0 ELSE 1 END
   LIMIT 1;

  IF v_uid IS NOT NULL THEN
    SELECT id, z_pin, full_name
      INTO v_prof
      FROM public.profiles
     WHERE id = v_uid;
  END IF;

  v_lic_pin_hash := nullif(trim(coalesce(v_lic.z_pin_hash, '')), '');
  v_prof_pin_hash := CASE WHEN v_uid IS NOT NULL THEN nullif(trim(coalesce(v_prof.z_pin, '')), '') ELSE NULL END;

  IF v_lic_pin_hash IS NULL AND v_prof_pin_hash IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'code', 'ZPIN_NOT_FOUND', 'error', 'No Z-PIN hash is configured for this license yet.');
  END IF;

  -- Verify 4-digit Z-PIN against licenses.z_pin_hash (bcrypt or SHA-256)
  IF v_lic_pin_hash IS NOT NULL THEN
    IF v_lic_pin_hash ~ '^\$2[aby]\$' THEN
      v_pin_matched := (extensions.crypt(v_clean_pin, v_lic_pin_hash) = v_lic_pin_hash);
    ELSIF v_lic_pin_hash ~ '^[0-9a-fA-F]{64}$' THEN
      v_pin_matched := (lower(v_lic_pin_hash) = v_clean_pin_sha);
    END IF;
  END IF;

  IF NOT v_pin_matched AND v_prof_pin_hash IS NOT NULL THEN
    IF v_prof_pin_hash ~ '^\$2[aby]\$' THEN
      v_pin_matched := (extensions.crypt(v_clean_pin, v_prof_pin_hash) = v_prof_pin_hash);
    ELSIF v_prof_pin_hash ~ '^[0-9a-fA-F]{64}$' THEN
      v_pin_matched := (lower(v_prof_pin_hash) = v_clean_pin_sha);
    END IF;
  END IF;

  IF NOT v_pin_matched THEN
    v_new_fails := coalesce(v_attempt.failed_attempts, 0) + 1;
    IF v_new_fails >= 5 THEN
      v_lock_until := v_now + interval '15 minutes';
      v_retry_sec := 900;
    ELSE
      v_lock_until := NULL;
      v_retry_sec := 0;
    END IF;

    INSERT INTO public.license_pin_attempts (license_id, failed_attempts, locked_until, updated_at)
    VALUES (v_lic.id, v_new_fails, v_lock_until, v_now)
    ON CONFLICT (license_id) DO UPDATE
      SET failed_attempts = EXCLUDED.failed_attempts,
          locked_until = EXCLUDED.locked_until,
          updated_at = v_now;

    RETURN jsonb_build_object(
      'matched', false,
      'code', 'PIN_MISMATCH',
      'locked', (v_lock_until IS NOT NULL),
      'remainingAttempts', greatest(0, 5 - v_new_fails),
      'retryAfterSeconds', v_retry_sec,
      'error', CASE
        WHEN v_lock_until IS NOT NULL THEN 'Too many failed Z-PIN attempts. Please wait 15 minutes and try again.'
        ELSE 'Incorrect Z-PIN. Please try again.'
      END
    );
  END IF;

  -- Z-PIN verified: clear any lockout counters
  DELETE FROM public.license_pin_attempts WHERE license_id = v_lic.id;

  -- If the auth.users row does not exist yet, tell the backend server to signUp first, then finalize
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'matched', true,
      'user_exists', false,
      'email', v_email
    );
  END IF;

  -- Update auth.users password (bcrypt for Supabase Auth) and confirm email
  UPDATE auth.users
     SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, v_now),
         updated_at = v_now
   WHERE id = v_uid;

  v_plan := CASE
    WHEN lower(coalesce(v_lic.plan, v_lic.edition, '')) IN ('professional', 'advanced', 'pro') THEN 'professional'
    ELSE 'standard'
  END;
  v_billing := lower(coalesce(nullif(trim(v_lic.billing_period), ''), 'monthly'));
  IF v_billing = 'lifetime' THEN
    v_expires := NULL;
  ELSE
    v_expires := coalesce(
      v_lic.expires_at,
      v_now + CASE WHEN v_billing IN ('yearly', 'annual') THEN interval '365 days' ELSE interval '30 days' END
    );
  END IF;

  v_was_pending := lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'pending_activation';

  UPDATE public.licenses
     SET user_id = v_uid,
         owner_user_id = v_uid,
         owner_email = v_email,
         status = 'active',
         license_status = 'active',
         activated_at = coalesce(activated_at, v_now),
         expires_at = v_expires,
         updated_at = v_now
   WHERE id = v_lic.id;

  IF v_was_pending THEN
    INSERT INTO public.license_events (license_id, actor_user_id, actor_email, event_type, event_details, created_at)
    VALUES (
      v_lic.id,
      v_uid,
      v_email,
      'license_claimed',
      jsonb_build_object('plan', v_plan, 'billing_period', v_billing, 'activated_via', 'license_key_password_setup'),
      v_now
    );
  END IF;

  -- Store SHA-256 hashed password in public.users and public.profiles
  INSERT INTO public.users (id, email, password_hash, created_at)
  VALUES (v_uid, v_email, v_clean_pwd_sha, coalesce(v_user_created, v_now))
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        password_hash = EXCLUDED.password_hash;

  INSERT INTO public.profiles (id, full_name, z_pin, password_hash, license_type, license_status, created_at)
  VALUES (
    v_uid,
    coalesce(nullif(trim(v_prof.full_name), ''), split_part(v_email, '@', 1)),
    coalesce(v_prof_pin_hash, v_clean_pin_sha),
    v_clean_pwd_sha,
    CASE WHEN v_plan = 'professional' THEN 'advanced' ELSE 'standard' END,
    'active',
    coalesce(v_user_created, v_now)
  )
  ON CONFLICT (id) DO UPDATE
    SET z_pin = coalesce(nullif(trim(public.profiles.z_pin), ''), EXCLUDED.z_pin),
        password_hash = EXCLUDED.password_hash,
        license_type = EXCLUDED.license_type,
        license_status = 'active';

  IF p_browser_key IS NOT NULL AND length(trim(p_browser_key)) >= 16 THEN
    INSERT INTO public.login_verifications (user_id, browser_verification_key, device_name, created_at, last_verified_at, expires_at)
    VALUES (
      v_uid,
      trim(p_browser_key),
      coalesce(nullif(trim(p_device_name), ''), 'Desktop Browser'),
      v_now,
      v_now,
      v_now + interval '30 days'
    );
  END IF;

  RETURN jsonb_build_object(
    'matched', true,
    'user_exists', true,
    'user_id', v_uid,
    'email', v_email,
    'license', jsonb_build_object(
      'id', v_lic.id,
      'plan', v_plan,
      'billingPeriod', v_billing,
      'status', 'active',
      'expiresAt', v_expires
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.setup_license_account_with_zpin(uuid, text[], text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.setup_license_account_with_zpin(uuid, text[], text, text, text, text, text, text) TO anon, authenticated;

-- 3. Authoritative Supabase timestamptz launch lock status (31 December 2026 00:00 IST)
CREATE OR REPLACE FUNCTION public.get_launch_lock_status()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'server_now', now(),
    'unlock_at', '2026-12-31 00:00:00+05:30'::timestamptz,
    'is_locked', (now() < '2026-12-31 00:00:00+05:30'::timestamptz),
    'remaining_ms', GREATEST(0, floor(extract(epoch FROM ('2026-12-31 00:00:00+05:30'::timestamptz - now())) * 1000))::bigint
  );
$$;

REVOKE ALL ON FUNCTION public.get_launch_lock_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_launch_lock_status() TO anon, authenticated;

-- 4. Owner-only authenticated license & developer-status summary for post-login launch lock
CREATE OR REPLACE FUNCTION public.get_my_launch_license_info()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_lic record;
  v_lic_json jsonb;
  v_prof record;
  v_prof_json jsonb;
  v_usr record;
  v_usr_json jsonb;
  v_is_dev boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('found', false, 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT lower(trim(u.email))
    INTO v_email
    FROM auth.users u
   WHERE u.id = v_uid
   LIMIT 1;

  SELECT *
    INTO v_lic
    FROM public.licenses l
   WHERE l.user_id = v_uid
      OR l.owner_user_id = v_uid
      OR (v_email IS NOT NULL AND v_email <> '' AND lower(trim(coalesce(l.owner_email, ''))) = v_email)
   ORDER BY
     CASE lower(coalesce(l.status, l.license_status, ''))
       WHEN 'active' THEN 0
       WHEN 'pending_activation' THEN 1
       ELSE 2
     END,
     coalesce(l.activated_at, l.created_at) DESC NULLS LAST
   LIMIT 1;

  SELECT *
    INTO v_prof
    FROM public.profiles p
   WHERE p.id = v_uid
   LIMIT 1;

  SELECT *
    INTO v_usr
    FROM public.users usr
   WHERE usr.id = v_uid
   LIMIT 1;

  v_lic_json := CASE WHEN v_lic.id IS NOT NULL THEN to_jsonb(v_lic) ELSE '{}'::jsonb END;
  v_prof_json := CASE WHEN v_prof.id IS NOT NULL THEN to_jsonb(v_prof) ELSE '{}'::jsonb END;
  v_usr_json := CASE WHEN v_usr.id IS NOT NULL THEN to_jsonb(v_usr) ELSE '{}'::jsonb END;

  v_is_dev :=
    coalesce(v_email, '') IN ('khasimilap@gmail.com', 'jagrutikhasi@gmail.com')
    OR lower(trim(coalesce(v_prof_json->>'is_developer', ''))) IN ('true', 'yes', 'y', 't', '1')
    OR lower(trim(coalesce(v_prof_json->>'license_type', ''))) = 'developer'
    OR lower(trim(coalesce(v_prof_json->>'role', ''))) = 'developer'
    OR lower(trim(coalesce(v_lic_json->>'is_developer', ''))) IN ('true', 'yes', 'y', 't', '1')
    OR lower(trim(coalesce(v_lic_json->'metadata'->>'is_developer', ''))) IN ('true', 'yes', 'y', 't', '1')
    OR lower(trim(coalesce(v_lic_json->>'plan', ''))) = 'developer'
    OR lower(trim(coalesce(v_usr_json->>'is_developer', ''))) IN ('true', 'yes', 'y', 't', '1')
    OR lower(trim(coalesce(v_usr_json->>'role', ''))) = 'developer';

  IF v_lic.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'found', true,
      'isDeveloper', v_is_dev,
      'email', coalesce(nullif(trim(v_email), ''), lower(trim(coalesce(v_lic.owner_email, '')))),
      'license', jsonb_build_object(
        'id', v_lic.id,
        'email', coalesce(nullif(lower(trim(coalesce(v_lic.owner_email, ''))), ''), v_email),
        'businessName', nullif(trim(coalesce(v_lic_json->>'business_name', '')), ''),
        'plan', coalesce(nullif(trim(v_lic_json->>'plan'), ''), nullif(trim(v_lic_json->>'edition'), ''), 'standard'),
        'billingPeriod', coalesce(nullif(trim(v_lic_json->>'billing_period'), ''), nullif(trim(v_lic_json->>'billing_cycle'), ''), 'monthly'),
        'status', lower(coalesce(nullif(trim(v_lic_json->>'status'), ''), nullif(trim(v_lic_json->>'license_status'), ''), 'active')),
        'activatedAt', v_lic_json->>'activated_at',
        'expiresAt', v_lic_json->>'expires_at',
        'createdAt', v_lic_json->>'created_at',
        'plainLicenseKey', nullif(trim(coalesce(v_lic_json->>'license_key', '')), '')
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'found', false,
    'isDeveloper', v_is_dev,
    'email', v_email,
    'profile', CASE
      WHEN v_prof.id IS NOT NULL THEN jsonb_build_object(
        'fullName', v_prof_json->>'full_name',
        'trialStart', v_prof_json->>'trial_start',
        'trialEnd', v_prof_json->>'trial_end',
        'licenseType', v_prof_json->>'license_type',
        'licenseStatus', v_prof_json->>'license_status',
        'createdAt', v_prof_json->>'created_at'
      )
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_launch_license_info() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_launch_license_info() TO authenticated;

-- 5. Mark developer accounts in database (khasimilap@gmail.com & jagrutikhasi@gmail.com)
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_developer boolean DEFAULT false;

DO $$
DECLARE
  v_col_type text;
  v_dev_user record;
BEGIN
  SELECT data_type
    INTO v_col_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'profiles'
     AND column_name = 'is_developer';

  FOR v_dev_user IN
    SELECT id, lower(trim(email)) AS email, created_at
      FROM auth.users
     WHERE lower(trim(email)) IN ('khasimilap@gmail.com', 'jagrutikhasi@gmail.com')
  LOOP
    INSERT INTO public.profiles (id, full_name, license_type, license_status, created_at)
    VALUES (
      v_dev_user.id,
      split_part(v_dev_user.email, '@', 1),
      'developer',
      'active',
      coalesce(v_dev_user.created_at, now())
    )
    ON CONFLICT (id) DO UPDATE
      SET license_type = 'developer',
          license_status = 'active';

    IF v_col_type = 'boolean' THEN
      EXECUTE 'UPDATE public.profiles SET is_developer = true WHERE id = $1' USING v_dev_user.id;
    ELSIF v_col_type IS NOT NULL THEN
      EXECUTE 'UPDATE public.profiles SET is_developer = ''YES'' WHERE id = $1' USING v_dev_user.id;
    END IF;
  END LOOP;
END;
$$;


