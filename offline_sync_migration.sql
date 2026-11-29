-- =============================================================================
-- ZenterPrime Desktop Edition — Offline-First Transactional Sync Migration
-- =============================================================================
-- Run this migration once in your Supabase SQL Editor.
-- It is fully idempotent and preserves all existing tables, columns, and RLS.
--
-- Features:
-- 1. `public.offline_sync_receipts`: Per-user idempotency receipt table with RLS
--    preventing duplicate replay of offline transactions on retries/reconnects.
-- 2. `public.apply_offline_transaction(...)`: SECURITY INVOKER RPC executing
--    multi-table offline mutations inside a single PostgreSQL ACID transaction
--    with workspace ownership validation, table/column allowlisting, optimistic
--    conflict detection, and automatic full rollback on error or conflict.
-- =============================================================================

-- 1. Idempotency Receipts Table
CREATE TABLE IF NOT EXISTS public.offline_sync_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workspace_id uuid NULL,
  idempotency_key text NOT NULL,
  tx_id text NOT NULL,
  operation_type text NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offline_sync_receipts_user_idem_unique UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_offline_sync_receipts_workspace
  ON public.offline_sync_receipts (workspace_id, created_at DESC);

ALTER TABLE public.offline_sync_receipts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'offline_sync_receipts'
      AND policyname = 'Users manage own offline sync receipts'
  ) THEN
    CREATE POLICY "Users manage own offline sync receipts"
      ON public.offline_sync_receipts
      FOR ALL
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- 2. Atomic Transactional Offline Sync RPC (SECURITY INVOKER -> full RLS enforcement)
CREATE OR REPLACE FUNCTION public.apply_offline_transaction(
  p_idempotency_key text,
  p_workspace_id uuid,
  p_tx_id text,
  p_operation_type text,
  p_operations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_existing_receipt public.offline_sync_receipts%ROWTYPE;
  v_op jsonb;
  v_table text;
  v_action text;
  v_record_id uuid;
  v_payload jsonb;
  v_clean_payload jsonb;
  v_base_synced_at timestamptz;
  v_force_overwrite boolean;
  v_existing_row jsonb;
  v_saved_row jsonb;
  v_has_company_id boolean;
  v_cols text[];
  v_insert_cols text;
  v_select_cols text;
  v_update_sets text;
  v_applied_rows jsonb := '[]'::jsonb;
  v_conflict_detail text;
  v_allowed_tables constant text[] := ARRAY[
    'companies',
    'vendors',
    'customers',
    'sales_invoices',
    'purchase_bills',
    'purchase_orders',
    'delivery_challans',
    'stock_items',
    'stock_groups',
    'stock_godowns',
    'cashbooks',
    'duties_taxes',
    'profiles'
  ];
BEGIN
  -- Strict authentication check
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required for offline sync' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'idempotency_key is required' USING ERRCODE = '22023';
  END IF;

  IF p_operations IS NULL OR jsonb_typeof(p_operations) <> 'array' THEN
    RAISE EXCEPTION 'operations must be a JSON array' USING ERRCODE = '22023';
  END IF;

  -- Workspace ownership authorization check (when workspace-scoped)
  IF p_workspace_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.companies c
      WHERE c.id = p_workspace_id
        AND (c.created_by = v_user_id OR c.user_id = v_user_id)
    ) THEN
      -- Allow creating a brand-new company inside this transaction if first op inserts into companies
      IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_operations) elem
        WHERE elem->>'table' = 'companies'
          AND upper(COALESCE(elem->>'op', '')) IN ('INSERT', 'UPSERT')
          AND (elem->>'recordId')::uuid = p_workspace_id
      ) THEN
        RAISE EXCEPTION 'Workspace authorization denied' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- Idempotency replay check: if already applied for this user, return stored result without re-applying
  SELECT *
  INTO v_existing_receipt
  FROM public.offline_sync_receipts
  WHERE user_id = v_user_id
    AND idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'already_applied',
      'tx_id', v_existing_receipt.tx_id,
      'idempotency_key', v_existing_receipt.idempotency_key,
      'applied_at', v_existing_receipt.created_at,
      'result', v_existing_receipt.result
    );
  END IF;

  -- Subtransaction block guarantees 100% atomic rollback if ANY operation raises conflict or error
  BEGIN
    FOR v_op IN SELECT value FROM jsonb_array_elements(p_operations)
    LOOP
      v_table := lower(trim(COALESCE(v_op->>'table', '')));
      v_action := upper(trim(COALESCE(v_op->>'op', '')));
      v_force_overwrite := COALESCE((v_op->>'forceOverwrite')::boolean, false);

      IF NOT (v_table = ANY(v_allowed_tables)) THEN
        RAISE EXCEPTION 'Disallowed table in offline transaction: %', v_table USING ERRCODE = '42501';
      END IF;

      IF v_action NOT IN ('INSERT', 'UPDATE', 'UPSERT', 'DELETE') THEN
        RAISE EXCEPTION 'Unsupported operation: %', v_action USING ERRCODE = '22023';
      END IF;

      BEGIN
        v_record_id := (v_op->>'recordId')::uuid;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Invalid UUID recordId for table %: %', v_table, COALESCE(v_op->>'recordId', '<null>') USING ERRCODE = '22P02';
      END;

      v_base_synced_at := NULL;
      IF NULLIF(trim(COALESCE(v_op->>'baseRemoteSyncedAt', '')), '') IS NOT NULL THEN
        BEGIN
          v_base_synced_at := (v_op->>'baseRemoteSyncedAt')::timestamptz;
        EXCEPTION WHEN OTHERS THEN
          v_base_synced_at := NULL;
        END;
      END IF;

      -- Inspect whether target table has company_id column
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = v_table
          AND column_name = 'company_id'
      ) INTO v_has_company_id;

      -- Fetch existing server row (RLS automatically scopes visibility)
      EXECUTE format('SELECT to_jsonb(t.*) FROM public.%I AS t WHERE t.id = $1', v_table)
        USING v_record_id
        INTO v_existing_row;

      -- Workspace isolation check on existing server row
      IF v_existing_row IS NOT NULL AND v_has_company_id AND p_workspace_id IS NOT NULL THEN
        IF NULLIF(v_existing_row->>'company_id', '')::uuid IS DISTINCT FROM p_workspace_id THEN
          RAISE EXCEPTION 'Cross-workspace mutation blocked on table %', v_table USING ERRCODE = '42501';
        END IF;
      END IF;

      -- DELETE operation
      IF v_action = 'DELETE' THEN
        IF v_existing_row IS NOT NULL THEN
          IF v_has_company_id AND p_workspace_id IS NOT NULL THEN
            EXECUTE format('DELETE FROM public.%I WHERE id = $1 AND company_id = $2', v_table)
              USING v_record_id, p_workspace_id;
          ELSE
            EXECUTE format('DELETE FROM public.%I WHERE id = $1', v_table)
              USING v_record_id;
          END IF;
        END IF;

        v_applied_rows := v_applied_rows || jsonb_build_array(
          jsonb_build_object('table', v_table, 'op', 'DELETE', 'record_id', v_record_id)
        );
        CONTINUE;
      END IF;

      -- INSERT / UPDATE / UPSERT
      v_payload := COALESCE(v_op->'payload', '{}'::jsonb);
      IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'Payload must be a JSON object for table %', v_table USING ERRCODE = '22023';
      END IF;

      -- Optimistic conflict checks (when not explicitly force-overwriting a resolved conflict)
      IF NOT v_force_overwrite THEN
        IF v_action = 'UPDATE' AND v_existing_row IS NULL AND v_base_synced_at IS NOT NULL THEN
          RAISE EXCEPTION 'Offline sync conflict'
            USING ERRCODE = 'P0002',
                  DETAIL = jsonb_build_object(
                    'status', 'conflict',
                    'reason', 'remote_deleted',
                    'table', v_table,
                    'record_id', v_record_id,
                    'remote_data', NULL
                  )::text;
        END IF;

        IF v_existing_row IS NOT NULL AND v_base_synced_at IS NOT NULL THEN
          -- Conflict if remote row was soft-deleted while local edit attempts active update
          IF COALESCE((v_existing_row->>'is_deleted')::boolean, false) IS TRUE
             AND COALESCE((v_payload->>'is_deleted')::boolean, false) IS FALSE THEN
            RAISE EXCEPTION 'Offline sync conflict'
              USING ERRCODE = 'P0002',
                    DETAIL = jsonb_build_object(
                      'status', 'conflict',
                      'reason', 'remote_deleted',
                      'table', v_table,
                      'record_id', v_record_id,
                      'remote_data', v_existing_row
                    )::text;
          END IF;

          -- Conflict if remote row has an updated_at timestamp newer than local base snapshot
          IF NULLIF(v_existing_row->>'updated_at', '') IS NOT NULL THEN
            IF (v_existing_row->>'updated_at')::timestamptz > v_base_synced_at THEN
              RAISE EXCEPTION 'Offline sync conflict'
                USING ERRCODE = 'P0002',
                      DETAIL = jsonb_build_object(
                        'status', 'conflict',
                        'reason', 'remote_modified',
                        'table', v_table,
                        'record_id', v_record_id,
                        'remote_data', v_existing_row
                      )::text;
            END IF;
          END IF;
        END IF;
      END IF;

      -- Enforce record ID and workspace scope on payload
      v_clean_payload := v_payload || jsonb_build_object('id', v_record_id);
      IF v_has_company_id AND p_workspace_id IS NOT NULL THEN
        v_clean_payload := v_clean_payload || jsonb_build_object('company_id', p_workspace_id);
      END IF;

      -- Filter payload keys strictly against real table columns in information_schema
      SELECT array_agg(c.column_name ORDER BY c.ordinal_position)
      INTO v_cols
      FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.table_name = v_table
        AND v_clean_payload ? c.column_name;

      IF v_cols IS NULL OR array_length(v_cols, 1) IS NULL THEN
        RAISE EXCEPTION 'No valid columns provided for table %', v_table USING ERRCODE = '22023';
      END IF;

      -- Rebuild clean payload containing ONLY valid table columns
      SELECT COALESCE(jsonb_object_agg(k, v_clean_payload->k), '{}'::jsonb)
      INTO v_clean_payload
      FROM unnest(v_cols) AS k;

      SELECT string_agg(format('%I', col), ', ')
      INTO v_insert_cols
      FROM unnest(v_cols) AS col;

      SELECT string_agg(format('r.%I', col), ', ')
      INTO v_select_cols
      FROM unnest(v_cols) AS col;

      SELECT string_agg(format('%I = EXCLUDED.%I', col, col), ', ')
      INTO v_update_sets
      FROM unnest(v_cols) AS col
      WHERE col <> 'id';

      IF v_update_sets IS NOT NULL AND length(v_update_sets) > 0 THEN
        EXECUTE format(
          'INSERT INTO public.%I AS target (%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r ON CONFLICT (id) DO UPDATE SET %s RETURNING to_jsonb(target.*)',
          v_table, v_insert_cols, v_select_cols, v_table, v_update_sets
        )
        USING v_clean_payload
        INTO v_saved_row;
      ELSE
        EXECUTE format(
          'INSERT INTO public.%I AS target (%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r ON CONFLICT (id) DO NOTHING RETURNING to_jsonb(target.*)',
          v_table, v_insert_cols, v_select_cols, v_table
        )
        USING v_clean_payload
        INTO v_saved_row;
      END IF;

      v_applied_rows := v_applied_rows || jsonb_build_array(
        jsonb_build_object(
          'table', v_table,
          'op', v_action,
          'record_id', v_record_id,
          'row', v_saved_row
        )
      );
    END LOOP;

    -- Record idempotency receipt inside the same atomic transaction
    INSERT INTO public.offline_sync_receipts (
      user_id,
      workspace_id,
      idempotency_key,
      tx_id,
      operation_type,
      result
    ) VALUES (
      v_user_id,
      p_workspace_id,
      p_idempotency_key,
      COALESCE(p_tx_id, p_idempotency_key),
      COALESCE(p_operation_type, 'transaction'),
      jsonb_build_object('applied', v_applied_rows)
    );

    RETURN jsonb_build_object(
      'status', 'applied',
      'tx_id', COALESCE(p_tx_id, p_idempotency_key),
      'idempotency_key', p_idempotency_key,
      'applied', v_applied_rows
    );
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN
      -- Automatic subtransaction rollback of all preceding writes in this transaction
      GET STACKED DIAGNOSTICS v_conflict_detail = PG_EXCEPTION_DETAIL;
      RETURN v_conflict_detail::jsonb;
  END;
END;
$$;

GRANT EXECUTE ON FUNCTION public.apply_offline_transaction(text, uuid, text, text, jsonb) TO authenticated;
