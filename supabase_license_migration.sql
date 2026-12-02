-- ============================================================================
-- ZenterPrime Account-Based Licensing, Entitlements & License Beacon Migration
-- Safe to run idempotently on existing Supabase projects.
-- ============================================================================

-- 0. Safely ensure required columns exist on public.profiles without altering existing customer records
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_developer boolean DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS trial_start timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS trial_end timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS license_type text DEFAULT 'evaluation';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS license_status text DEFAULT 'active';

-- Backfill NULL trial_start / trial_end only for rows missing them, strictly anchored to created_at
UPDATE public.profiles
   SET trial_start = COALESCE(trial_start, created_at, now()),
       trial_end = COALESCE(trial_end, COALESCE(trial_start, created_at, now()) + interval '14 days')
 WHERE trial_start IS NULL OR trial_end IS NULL;

-- Prevent regular authenticated clients from self-escalating is_developer or license_type = 'developer'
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

-- 1. Central Account-Owned Licenses Table (integrated with website-side licensing)
CREATE TABLE IF NOT EXISTS public.licenses (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  license_key text UNIQUE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  email text,
  plan text NOT NULL DEFAULT 'standard' CHECK (plan IN ('standard', 'professional')),
  billing_cycle text NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'yearly', 'lifetime')),
  billing_period text DEFAULT 'monthly',
  price_inr integer,
  status text NOT NULL DEFAULT 'pending_activation' CHECK (
    status IN ('pending_activation', 'active', 'expired', 'cancelled', 'revoked')
  ),
  max_devices integer NOT NULL DEFAULT 1,
  activated_at timestamptz,
  starts_at timestamptz,
  expires_at timestamptz,
  -- Legacy compatibility columns kept in sync automatically
  is_active boolean DEFAULT false,
  license_type text DEFAULT 'standard',
  license_status text DEFAULT 'pending_activation',
  is_developer boolean DEFAULT false,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Safely add any missing columns if public.licenses already existed from an earlier version
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS license_key text;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS plan text DEFAULT 'standard';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS billing_cycle text DEFAULT 'monthly';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS billing_period text DEFAULT 'monthly';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS price_inr integer;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS status text DEFAULT 'pending_activation';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS max_devices integer DEFAULT 1;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS activated_at timestamptz;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS starts_at timestamptz;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT false;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS license_type text DEFAULT 'standard';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS license_status text DEFAULT 'pending_activation';
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS is_developer boolean DEFAULT false;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_licenses_license_key_upper
  ON public.licenses (upper(trim(license_key)))
  WHERE license_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_licenses_user_id ON public.licenses (user_id);
CREATE INDEX IF NOT EXISTS idx_licenses_email_lower ON public.licenses (lower(trim(email)));

-- 2. License Beacon Devices Table (Account-owned device authorization & transfer)
CREATE TABLE IF NOT EXISTS public.license_devices (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  license_id uuid REFERENCES public.licenses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_fingerprint text NOT NULL,
  device_name text NOT NULL DEFAULT 'Windows PC',
  platform text DEFAULT 'windows',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'transferred', 'revoked')),
  last_beacon_at timestamptz DEFAULT now(),
  activated_at timestamptz DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz DEFAULT now(),
  UNIQUE (user_id, device_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_license_devices_user_status
  ON public.license_devices (user_id, status);
CREATE INDEX IF NOT EXISTS idx_license_devices_license_status
  ON public.license_devices (license_id, status);

-- 3. License Audit Log Table
CREATE TABLE IF NOT EXISTS public.license_audit_logs (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  license_id uuid REFERENCES public.licenses(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  device_fingerprint text,
  details jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_license_audit_logs_user ON public.license_audit_logs (user_id, created_at DESC);

-- 4. Strict Row Level Security (prevent cross-account access or client-side tampering)
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own licenses" ON public.licenses;
CREATE POLICY "Users can view own licenses"
  ON public.licenses
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own license devices" ON public.license_devices;
CREATE POLICY "Users can view own license devices"
  ON public.license_devices
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own license audit logs" ON public.license_audit_logs;
CREATE POLICY "Users can view own license audit logs"
  ON public.license_audit_logs
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- 5. Internal Helper: Compute Entitlements JSON from Plan & Effective Lifecycle State
CREATE OR REPLACE FUNCTION public._compute_zenter_entitlements(
  p_lifecycle_state text,
  p_plan text
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_is_paid_active boolean := p_lifecycle_state IN ('active_monthly', 'active_yearly', 'active_lifetime');
  v_is_trial boolean := p_lifecycle_state = 'trial';
  v_is_pro boolean := v_is_paid_active AND lower(coalesce(p_plan, '')) IN ('professional', 'advanced');
  v_is_std boolean := v_is_paid_active AND NOT v_is_pro;
BEGIN
  IF v_is_pro THEN
    RETURN jsonb_build_object(
      'maxDevices', 5,
      'multiPcAccess', true,
      'dualSync', true,
      'hsnSummary', true,
      'gstrReports', true,
      'purchaseOrders', true,
      'stockGroups', true,
      'godowns', true,
      'workspaceExport', true,
      'gstPartnerConnect', true,
      'gstPartnerInvoicing', true,
      'canWrite', true,
      'maxWorkspaces', NULL
    );
  ELSIF v_is_std THEN
    RETURN jsonb_build_object(
      'maxDevices', 1,
      'multiPcAccess', false,
      'dualSync', false,
      'hsnSummary', false,
      'gstrReports', false,
      'purchaseOrders', false,
      'stockGroups', false,
      'godowns', false,
      'workspaceExport', false,
      'gstPartnerConnect', false,
      'gstPartnerInvoicing', false,
      'canWrite', true,
      'maxWorkspaces', NULL
    );
  ELSIF v_is_trial THEN
    RETURN jsonb_build_object(
      'maxDevices', 1,
      'multiPcAccess', false,
      'dualSync', true,
      'hsnSummary', true,
      'gstrReports', true,
      'purchaseOrders', true,
      'stockGroups', true,
      'godowns', true,
      'workspaceExport', true,
      'gstPartnerConnect', true,
      'gstPartnerInvoicing', true,
      'canWrite', true,
      'maxWorkspaces', 1
    );
  ELSE
    -- expired, cancelled, revoked, pending_activation (after trial), no_paid_license
    RETURN jsonb_build_object(
      'maxDevices', 1,
      'multiPcAccess', false,
      'dualSync', false,
      'hsnSummary', false,
      'gstrReports', false,
      'purchaseOrders', false,
      'stockGroups', false,
      'godowns', false,
      'workspaceExport', false,
      'gstPartnerConnect', false,
      'gstPartnerInvoicing', false,
      'canWrite', false,
      'maxWorkspaces', 1
    );
  END IF;
END;
$$;

-- 6. Authoritative RPC: Retrieve Account License, Trial & License Beacon State
CREATE OR REPLACE FUNCTION public.get_account_license_state(
  p_device_fingerprint text DEFAULT NULL,
  p_device_name text DEFAULT 'Windows PC'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_user record;
  v_profile record;
  v_lic record;
  v_now timestamptz := now();
  v_plan text := 'none';
  v_billing text := NULL;
  v_lifecycle text := 'no_paid_license';
  v_price integer := NULL;
  v_max_devices integer := 1;
  v_starts_at timestamptz := NULL;
  v_expires_at timestamptz := NULL;
  v_trial_start timestamptz := NULL;
  v_trial_end timestamptz := NULL;
  v_is_developer boolean := false;
  v_masked_key text := NULL;
  v_beacon_status text := 'not_applicable';
  v_active_devices jsonb := '[]'::jsonb;
  v_active_count integer := 0;
  v_this_device_active boolean := false;
  v_this_device_revoked boolean := false;
  v_workspace_count integer := 0;
  v_entitlements jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT id, email, created_at, email_confirmed_at
    INTO v_user
    FROM auth.users
    WHERE id = v_uid;

  IF v_user.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authenticated user record not found.');
  END IF;

  SELECT *
    INTO v_profile
    FROM public.profiles
    WHERE id = v_uid;

  -- Anchor trial dates strictly to backend account creation / profile trial_start (NEVER reset)
  v_trial_start := COALESCE(v_profile.trial_start, v_profile.created_at, v_user.created_at, v_now);
  v_trial_end := COALESCE(v_profile.trial_end, v_trial_start + interval '14 days');

  -- Count non-deleted workspaces owned by this user
  SELECT count(*)::integer
    INTO v_workspace_count
    FROM public.companies
    WHERE is_deleted = false
      AND (created_by = v_uid OR user_id = v_uid);

  -- Look up most recent authoritative license owned by this user account
  SELECT *
    INTO v_lic
    FROM public.licenses
    WHERE user_id = v_uid
    ORDER BY
      CASE status
        WHEN 'active' THEN 1
        WHEN 'pending_activation' THEN 2
        WHEN 'expired' THEN 3
        WHEN 'cancelled' THEN 4
        WHEN 'revoked' THEN 5
        ELSE 6
      END,
      updated_at DESC NULLS LAST,
      created_at DESC NULLS LAST
    LIMIT 1;

  -- If no user_id-bound license yet, check for an already-active or pending website license
  -- matching this user's verified email (without reassigning any license owned by another user)
  IF v_lic.id IS NULL AND v_user.email IS NOT NULL THEN
    SELECT *
      INTO v_lic
      FROM public.licenses
      WHERE user_id IS NULL
        AND lower(trim(email)) = lower(trim(v_user.email))
      ORDER BY
        CASE status
          WHEN 'active' THEN 1
          WHEN 'pending_activation' THEN 2
          ELSE 3
        END,
        created_at DESC NULLS LAST
      LIMIT 1;

    -- Auto-link an already active email-matched license owned by nobody else
    IF v_lic.id IS NOT NULL AND (v_lic.status = 'active' OR v_lic.is_active = true) THEN
      UPDATE public.licenses
         SET user_id = v_uid,
             updated_at = v_now
       WHERE id = v_lic.id
         AND user_id IS NULL;
      v_lic.user_id := v_uid;
    END IF;
  END IF;

  IF lower(trim(coalesce(v_profile.is_developer::text, ''))) IN ('true', 't', 'yes', 'y', '1')
     OR lower(coalesce(v_profile.license_type, '')) = 'developer'
     OR lower(trim(coalesce(v_lic.is_developer::text, ''))) IN ('true', 't', 'yes', 'y', '1')
     OR lower(trim(coalesce(v_lic.metadata->>'is_developer', ''))) IN ('true', 't', 'yes', 'y', '1') THEN
    v_is_developer := true;
  END IF;

  -- Authoritative developer account exemption: bypass the trial system completely
  IF v_is_developer THEN
    v_entitlements := public._compute_zenter_entitlements('active_lifetime', 'professional');
    IF v_lic.id IS NOT NULL AND v_lic.license_key IS NOT NULL AND length(trim(v_lic.license_key)) >= 4 THEN
      v_masked_key := regexp_replace(trim(v_lic.license_key), '^(.{0,4}).*(.{4})$', '\1-****-\2');
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'serverTime', v_now,
      'userId', v_uid,
      'email', lower(trim(coalesce(v_user.email, ''))),
      'licenseId', v_lic.id,
      'licenseKeyMasked', v_masked_key,
      'lifecycleState', 'active_lifetime',
      'plan', 'professional',
      'billingCycle', 'lifetime',
      'priceInr', NULL,
      'startsAt', COALESCE(v_profile.created_at, v_user.created_at, v_now),
      'expiresAt', NULL,
      'trialStart', NULL,
      'trialEnd', NULL,
      'trialActive', false,
      'isDeveloper', true,
      'workspaceCount', v_workspace_count,
      'entitlements', v_entitlements,
      'beacon', jsonb_build_object(
        'status', 'authorized',
        'maxDevices', 5,
        'activeDevices', '[]'::jsonb
      )
    );
  END IF;

  -- Resolve authoritative lifecycle state
  IF v_lic.id IS NOT NULL THEN
    v_plan := CASE
      WHEN lower(coalesce(v_lic.plan, v_lic.license_type, 'standard')) IN ('professional', 'advanced', 'pro') THEN 'professional'
      ELSE 'standard'
    END;
    v_billing := CASE lower(coalesce(v_lic.billing_cycle, v_lic.billing_period, 'monthly'))
      WHEN 'yearly' THEN 'yearly'
      WHEN 'annual' THEN 'yearly'
      WHEN 'lifetime' THEN 'lifetime'
      ELSE 'monthly'
    END;
    v_price := COALESCE(
      v_lic.price_inr,
      CASE
        WHEN v_plan = 'professional' AND v_billing = 'monthly' THEN 999
        WHEN v_plan = 'professional' AND v_billing = 'yearly' THEN 9999
        WHEN v_plan = 'professional' AND v_billing = 'lifetime' THEN 49999
        WHEN v_plan = 'standard' AND v_billing = 'monthly' THEN 499
        WHEN v_plan = 'standard' AND v_billing = 'yearly' THEN 4999
        WHEN v_plan = 'standard' AND v_billing = 'lifetime' THEN 24999
        ELSE 499
      END
    );
    v_max_devices := CASE
      WHEN v_plan = 'professional' THEN GREATEST(COALESCE(v_lic.max_devices, 5), 5)
      ELSE 1
    END;
    v_starts_at := COALESCE(v_lic.starts_at, v_lic.activated_at, v_lic.created_at);
    v_expires_at := CASE WHEN v_billing = 'lifetime' THEN NULL ELSE v_lic.expires_at END;

    IF v_lic.license_key IS NOT NULL AND length(trim(v_lic.license_key)) >= 4 THEN
      v_masked_key := regexp_replace(trim(v_lic.license_key), '^(.{0,4}).*(.{4})$', '\1-****-\2');
    END IF;

    -- Determine authoritative status (transition expired paid plans automatically on backend)
    IF lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'revoked' THEN
      v_lifecycle := 'revoked';
    ELSIF lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'cancelled' THEN
      v_lifecycle := 'cancelled';
    ELSIF lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'pending_activation' AND COALESCE(v_lic.is_active, false) = false THEN
      v_lifecycle := 'pending_activation';
    ELSIF lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'expired'
       OR (v_billing <> 'lifetime' AND v_expires_at IS NOT NULL AND v_now >= v_expires_at) THEN
      v_lifecycle := 'expired';
      IF v_lic.status <> 'expired' THEN
        UPDATE public.licenses
           SET status = 'expired',
               license_status = 'expired',
               is_active = false,
               updated_at = v_now
         WHERE id = v_lic.id;
      END IF;
    ELSIF lower(coalesce(v_lic.status, v_lic.license_status, '')) = 'active' OR COALESCE(v_lic.is_active, false) = true THEN
      v_lifecycle := CASE v_billing
        WHEN 'lifetime' THEN 'active_lifetime'
        WHEN 'yearly' THEN 'active_yearly'
        ELSE 'active_monthly'
      END;
    ELSE
      v_lifecycle := 'no_paid_license';
    END IF;
  END IF;

  -- If no active paid license (and not explicitly revoked/cancelled/expired paid license), evaluate account trial
  IF v_lifecycle IN ('no_paid_license', 'pending_activation') THEN
    IF v_now < v_trial_end THEN
      v_lifecycle := 'trial';
      v_plan := 'trial';
      v_billing := 'trial';
      v_starts_at := v_trial_start;
      v_expires_at := v_trial_end;
    ELSIF v_lifecycle = 'no_paid_license' THEN
      v_starts_at := v_trial_start;
      v_expires_at := v_trial_end;
    END IF;
  END IF;

  -- License Beacon evaluation for active paid licenses
  IF v_lic.id IS NOT NULL AND v_lifecycle IN ('active_monthly', 'active_yearly', 'active_lifetime') THEN
    SELECT count(*)::integer,
           COALESCE(
             jsonb_agg(
               jsonb_build_object(
                 'id', ld.id,
                 'deviceFingerprint', ld.device_fingerprint,
                 'deviceName', ld.device_name,
                 'platform', ld.platform,
                 'status', ld.status,
                 'lastBeaconAt', ld.last_beacon_at,
                 'activatedAt', ld.activated_at,
                 'isCurrentDevice', (p_device_fingerprint IS NOT NULL AND ld.device_fingerprint = p_device_fingerprint)
               )
               ORDER BY ld.last_beacon_at DESC
             ),
             '[]'::jsonb
           )
      INTO v_active_count, v_active_devices
      FROM public.license_devices ld
      WHERE ld.license_id = v_lic.id
        AND ld.user_id = v_uid
        AND ld.status = 'active';

    IF p_device_fingerprint IS NOT NULL AND length(trim(p_device_fingerprint)) > 0 THEN
      SELECT EXISTS(
        SELECT 1 FROM public.license_devices
         WHERE license_id = v_lic.id
           AND user_id = v_uid
           AND device_fingerprint = trim(p_device_fingerprint)
           AND status = 'active'
      ) INTO v_this_device_active;

      SELECT EXISTS(
        SELECT 1 FROM public.license_devices
         WHERE license_id = v_lic.id
           AND user_id = v_uid
           AND device_fingerprint = trim(p_device_fingerprint)
           AND status IN ('transferred', 'revoked')
      ) INTO v_this_device_revoked;

      IF v_this_device_active THEN
        UPDATE public.license_devices
           SET last_beacon_at = v_now,
               device_name = COALESCE(NULLIF(trim(p_device_name), ''), device_name)
         WHERE license_id = v_lic.id
           AND user_id = v_uid
           AND device_fingerprint = trim(p_device_fingerprint)
           AND status = 'active';
        v_beacon_status := 'authorized';
      ELSIF v_active_count < v_max_devices THEN
        -- Under seat capacity: automatically authorize this PC under the account's license
        INSERT INTO public.license_devices (
          license_id, user_id, device_fingerprint, device_name, status, last_beacon_at, activated_at, revoked_at
        )
        VALUES (
          v_lic.id, v_uid, trim(p_device_fingerprint), COALESCE(NULLIF(trim(p_device_name), ''), 'Windows PC'), 'active', v_now, v_now, NULL
        )
        ON CONFLICT (user_id, device_fingerprint) DO UPDATE
          SET license_id = EXCLUDED.license_id,
              device_name = EXCLUDED.device_name,
              status = 'active',
              last_beacon_at = v_now,
              revoked_at = NULL;

        v_beacon_status := 'authorized';

        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', ld.id,
              'deviceFingerprint', ld.device_fingerprint,
              'deviceName', ld.device_name,
              'platform', ld.platform,
              'status', ld.status,
              'lastBeaconAt', ld.last_beacon_at,
              'activatedAt', ld.activated_at,
              'isCurrentDevice', (ld.device_fingerprint = trim(p_device_fingerprint))
            )
            ORDER BY ld.last_beacon_at DESC
          ),
          '[]'::jsonb
        )
        INTO v_active_devices
        FROM public.license_devices ld
        WHERE ld.license_id = v_lic.id
          AND ld.user_id = v_uid
          AND ld.status = 'active';
      ELSE
        -- Seat limit reached (e.g., Standard 1 PC already occupied by another PC) -> License Beacon transfer required
        v_beacon_status := CASE WHEN v_this_device_revoked THEN 'revoked' ELSE 'transfer_required' END;
      END IF;
    ELSE
      v_beacon_status := 'authorized';
    END IF;
  END IF;

  v_entitlements := public._compute_zenter_entitlements(v_lifecycle, v_plan);

  RETURN jsonb_build_object(
    'success', true,
    'serverTime', v_now,
    'userId', v_uid,
    'email', lower(trim(coalesce(v_user.email, ''))),
    'licenseId', v_lic.id,
    'licenseKeyMasked', v_masked_key,
    'lifecycleState', v_lifecycle,
    'plan', v_plan,
    'billingCycle', v_billing,
    'priceInr', v_price,
    'startsAt', v_starts_at,
    'expiresAt', v_expires_at,
    'trialStart', v_trial_start,
    'trialEnd', v_trial_end,
    'trialActive', (v_now < v_trial_end),
    'isDeveloper', v_is_developer,
    'workspaceCount', v_workspace_count,
    'entitlements', v_entitlements,
    'beacon', jsonb_build_object(
      'status', v_beacon_status,
      'maxDevices', v_max_devices,
      'activeDevices', v_active_devices
    )
  );
END;
$$;

-- 7. Authoritative RPC: First-Time / Upgrade License Key Activation
CREATE OR REPLACE FUNCTION public.activate_account_license(
  p_license_key text,
  p_device_fingerprint text DEFAULT NULL,
  p_device_name text DEFAULT 'Windows PC',
  p_force_transfer boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_user record;
  v_lic record;
  v_clean_key text := upper(trim(coalesce(p_license_key, '')));
  v_now timestamptz := now();
  v_plan text;
  v_billing text;
  v_expires timestamptz;
  v_max_devices integer;
  v_active_other_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'error', 'Please log in to your ZenterPrime account before activating a license key.');
  END IF;

  IF length(v_clean_key) < 6 OR v_clean_key !~ '^[A-Z0-9-]+$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_KEY_FORMAT', 'error', 'Invalid license key format. Please check the key generated on the ZenterPrime website.');
  END IF;

  SELECT id, email, email_confirmed_at
    INTO v_user
    FROM auth.users
    WHERE id = v_uid;

  IF v_user.id IS NULL OR v_user.email IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'USER_NOT_FOUND', 'error', 'Authenticated customer account could not be verified.');
  END IF;

  -- Lock candidate license row to prevent concurrent activation races
  SELECT *
    INTO v_lic
    FROM public.licenses
    WHERE upper(trim(license_key)) = v_clean_key
    FOR UPDATE;

  IF v_lic.id IS NULL THEN
    INSERT INTO public.license_audit_logs (user_id, event_type, device_fingerprint, details)
    VALUES (v_uid, 'activation_key_not_found', p_device_fingerprint, jsonb_build_object('key_prefix', left(v_clean_key, 6)));
    RETURN jsonb_build_object('success', false, 'code', 'KEY_NOT_FOUND', 'error', 'License activation key was not found. Please check for typos or contact support.');
  END IF;

  -- Reject invalid lifecycle states
  IF lower(coalesce(v_lic.status, '')) = 'revoked' THEN
    RETURN jsonb_build_object('success', false, 'code', 'LICENSE_REVOKED', 'error', 'This license key has been revoked and cannot be activated.');
  END IF;

  IF lower(coalesce(v_lic.status, '')) = 'cancelled' THEN
    RETURN jsonb_build_object('success', false, 'code', 'LICENSE_CANCELLED', 'error', 'This license subscription has been cancelled and cannot be activated.');
  END IF;

  IF lower(coalesce(v_lic.status, '')) = 'expired'
     OR (lower(coalesce(v_lic.billing_cycle, 'monthly')) <> 'lifetime' AND v_lic.expires_at IS NOT NULL AND v_now >= v_lic.expires_at) THEN
    RETURN jsonb_build_object('success', false, 'code', 'LICENSE_EXPIRED', 'error', 'This license key has expired. Please renew your ZenterPrime plan.');
  END IF;

  -- Enforce strict account & email ownership consistency (never allow arbitrary reassignment)
  IF v_lic.user_id IS NOT NULL AND v_lic.user_id <> v_uid THEN
    INSERT INTO public.license_audit_logs (user_id, license_id, event_type, device_fingerprint, details)
    VALUES (v_uid, v_lic.id, 'activation_rejected_other_owner', p_device_fingerprint, jsonb_build_object('attempted_email', lower(trim(v_user.email))));
    RETURN jsonb_build_object(
      'success', false,
      'code', 'OWNED_BY_ANOTHER_ACCOUNT',
      'error', 'This license key is already linked to another ZenterPrime account. Sign in with the original account email or complete verified account recovery.'
    );
  END IF;

  IF v_lic.email IS NOT NULL AND length(trim(v_lic.email)) > 0 AND lower(trim(v_lic.email)) <> lower(trim(v_user.email)) THEN
    INSERT INTO public.license_audit_logs (user_id, license_id, event_type, device_fingerprint, details)
    VALUES (v_uid, v_lic.id, 'activation_rejected_email_mismatch', p_device_fingerprint, jsonb_build_object('account_email', lower(trim(v_user.email))));
    RETURN jsonb_build_object(
      'success', false,
      'code', 'EMAIL_MISMATCH',
      'error', 'This license key is issued to a different email address. Please sign in with the exact email used during purchase.'
    );
  END IF;

  v_plan := CASE
    WHEN lower(coalesce(v_lic.plan, v_lic.license_type, 'standard')) IN ('professional', 'advanced', 'pro') THEN 'professional'
    ELSE 'standard'
  END;

  v_billing := CASE lower(coalesce(v_lic.billing_cycle, v_lic.billing_period, 'monthly'))
    WHEN 'yearly' THEN 'yearly'
    WHEN 'annual' THEN 'yearly'
    WHEN 'lifetime' THEN 'lifetime'
    ELSE 'monthly'
  END;

  v_max_devices := CASE
    WHEN v_plan = 'professional' THEN GREATEST(COALESCE(v_lic.max_devices, 5), 5)
    ELSE 1
  END;

  v_expires := v_lic.expires_at;
  IF v_billing = 'lifetime' THEN
    v_expires := NULL;
  ELSIF v_expires IS NULL THEN
    v_expires := CASE v_billing
      WHEN 'yearly' THEN v_now + interval '365 days'
      ELSE v_now + interval '30 days'
    END;
  END IF;

  -- Bind license atomically to this authenticated account
  UPDATE public.licenses
     SET user_id = v_uid,
         email = lower(trim(v_user.email)),
         plan = v_plan,
         billing_cycle = v_billing,
         billing_period = v_billing,
         status = 'active',
         license_type = CASE WHEN v_plan = 'professional' THEN 'advanced' ELSE 'standard' END,
         license_status = 'active',
         is_active = true,
         max_devices = v_max_devices,
         activated_at = COALESCE(activated_at, v_now),
         starts_at = COALESCE(starts_at, v_now),
         expires_at = v_expires,
         updated_at = v_now
   WHERE id = v_lic.id;

  -- Sync summary columns on profiles (without resetting trial_start / trial_end or downgrading developer accounts)
  UPDATE public.profiles
     SET license_type = CASE WHEN v_plan = 'professional' THEN 'advanced' ELSE 'standard' END,
         license_status = 'active'
   WHERE id = v_uid
     AND COALESCE(is_developer, false) = false;

  -- License Beacon seat registration / optional transfer
  IF p_device_fingerprint IS NOT NULL AND length(trim(p_device_fingerprint)) > 0 THEN
    SELECT count(*)::integer
      INTO v_active_other_count
      FROM public.license_devices
      WHERE license_id = v_lic.id
        AND user_id = v_uid
        AND status = 'active'
        AND device_fingerprint <> trim(p_device_fingerprint);

    IF v_active_other_count >= v_max_devices AND p_force_transfer THEN
      UPDATE public.license_devices
         SET status = 'transferred',
             revoked_at = v_now
       WHERE license_id = v_lic.id
         AND user_id = v_uid
         AND status = 'active'
         AND device_fingerprint <> trim(p_device_fingerprint);
      v_active_other_count := 0;
    END IF;

    IF v_active_other_count < v_max_devices THEN
      INSERT INTO public.license_devices (
        license_id, user_id, device_fingerprint, device_name, status, last_beacon_at, activated_at, revoked_at
      )
      VALUES (
        v_lic.id, v_uid, trim(p_device_fingerprint), COALESCE(NULLIF(trim(p_device_name), ''), 'Windows PC'), 'active', v_now, v_now, NULL
      )
      ON CONFLICT (user_id, device_fingerprint) DO UPDATE
        SET license_id = EXCLUDED.license_id,
            device_name = EXCLUDED.device_name,
            status = 'active',
            last_beacon_at = v_now,
            revoked_at = NULL;
    END IF;
  END IF;

  INSERT INTO public.license_audit_logs (user_id, license_id, event_type, device_fingerprint, details)
  VALUES (
    v_uid,
    v_lic.id,
    'license_activated',
    p_device_fingerprint,
    jsonb_build_object('plan', v_plan, 'billing_cycle', v_billing, 'force_transfer', p_force_transfer)
  );

  RETURN public.get_account_license_state(p_device_fingerprint, p_device_name);
END;
$$;

-- 8. Authoritative RPC: License Beacon Heartbeat (verifies ongoing device seat authorization)
CREATE OR REPLACE FUNCTION public.license_beacon_heartbeat(
  p_device_fingerprint text,
  p_device_name text DEFAULT 'Windows PC'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  RETURN public.get_account_license_state(p_device_fingerprint, p_device_name);
END;
$$;

-- 9. Authoritative RPC: License Beacon Device Transfer (under account-owned license)
CREATE OR REPLACE FUNCTION public.transfer_license_beacon(
  p_device_fingerprint text,
  p_device_name text DEFAULT 'Windows PC',
  p_release_device_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_lic record;
  v_now timestamptz := now();
  v_clean_fp text := trim(coalesce(p_device_fingerprint, ''));
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF length(v_clean_fp) < 8 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid device fingerprint.');
  END IF;

  SELECT *
    INTO v_lic
    FROM public.licenses
    WHERE user_id = v_uid
      AND (status = 'active' OR is_active = true)
    ORDER BY updated_at DESC NULLS LAST
    LIMIT 1
    FOR UPDATE;

  IF v_lic.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active paid license found for this account.');
  END IF;

  -- Check expiry before transferring
  IF lower(coalesce(v_lic.billing_cycle, v_lic.billing_period, 'monthly')) <> 'lifetime'
     AND v_lic.expires_at IS NOT NULL
     AND v_now >= v_lic.expires_at THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot transfer an expired license.');
  END IF;

  -- Release specific device or all other active seats when transferring under Standard 1-PC rule
  IF p_release_device_id IS NOT NULL THEN
    UPDATE public.license_devices
       SET status = 'transferred',
           revoked_at = v_now
     WHERE id = p_release_device_id
       AND user_id = v_uid
       AND license_id = v_lic.id;
  ELSE
    UPDATE public.license_devices
       SET status = 'transferred',
           revoked_at = v_now
     WHERE user_id = v_uid
       AND license_id = v_lic.id
       AND status = 'active'
       AND device_fingerprint <> v_clean_fp;
  END IF;

  INSERT INTO public.license_devices (
    license_id, user_id, device_fingerprint, device_name, status, last_beacon_at, activated_at, revoked_at
  )
  VALUES (
    v_lic.id, v_uid, v_clean_fp, COALESCE(NULLIF(trim(p_device_name), ''), 'Windows PC'), 'active', v_now, v_now, NULL
  )
  ON CONFLICT (user_id, device_fingerprint) DO UPDATE
    SET license_id = EXCLUDED.license_id,
        device_name = EXCLUDED.device_name,
        status = 'active',
        last_beacon_at = v_now,
        revoked_at = NULL;

  INSERT INTO public.license_audit_logs (user_id, license_id, event_type, device_fingerprint, details)
  VALUES (
    v_uid,
    v_lic.id,
    'beacon_device_transfer',
    v_clean_fp,
    jsonb_build_object('device_name', p_device_name, 'released_device_id', p_release_device_id)
  );

  RETURN public.get_account_license_state(v_clean_fp, p_device_name);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_account_license_state(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activate_account_license(text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.license_beacon_heartbeat(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_license_beacon(text, text, uuid) TO authenticated;
