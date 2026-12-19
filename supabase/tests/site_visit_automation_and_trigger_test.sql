-- Preview-only transactional regression coverage for:
-- 20261210101918_harden_lead_trigger_and_site_visit_automation.sql
-- 20261210111558_site_visit_trigger_use_env_dispatcher.sql
-- Run on Preview (wgffvhbzhexptvdraczc), never Production.
BEGIN;

DO $test$
DECLARE
  v_function_def text;
  v_trigger_def text;
  v_trigger_type smallint;
  v_trigger_function oid;
  v_oid oid;
  v_secdef boolean;
  v_config text[];
BEGIN
  -- Test 1: Supabase migrations / SQL Editor run as postgres with auth.uid() NULL.
  -- A non-duplicate INSERT and UPDATE must succeed; a second active owner must
  -- retain the intended unique-violation behavior (SQLSTATE 23505).
  IF current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Test 1 precondition failed: current_user=%, auth.uid() IS NULL=%',
      current_user, auth.uid() IS NULL;
  END IF;

  INSERT INTO public.leads (name, phone, assigned_to, created_by, designation, status)
  VALUES ('Automation Regression Lead A', '9999000222', 'SQL Regression', 'SQL Regression', 'owner', 'new');

  UPDATE public.leads
  SET phone = '9999000222'
  WHERE phone = '9999000222' AND name = 'Automation Regression Lead A';

  BEGIN
    INSERT INTO public.leads (name, phone, assigned_to, created_by, designation, status)
    VALUES ('Automation Regression Lead B', '9999000222', 'SQL Regression', 'SQL Regression', 'owner', 'new');
    RAISE EXCEPTION 'Test 1 failed: duplicate active owner insert unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- Test 2: trigger guard must be null-safe and have no auth.uid() blocker.
  SELECT pg_get_functiondef('public.enforce_active_lead_phone_uniqueness()'::regprocedure)
  INTO v_function_def;
  IF position('IS DISTINCT FROM' IN upper(v_function_def)) = 0
     OR position('Authentication required' IN v_function_def) > 0 THEN
    RAISE EXCEPTION 'Test 2 failed: function definition mismatch';
  END IF;

  -- Test 3: manual-activity AFTER INSERT trigger delegates to the shared
  -- environment dispatcher, with no table-specific Preview function.
  SELECT t.tgtype, pg_get_triggerdef(t.oid), t.tgfoid
  INTO v_trigger_type, v_trigger_def, v_trigger_function
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.activity_log'::regclass
    AND t.tgname = 'trg_automation_activity_manual'
    AND NOT t.tgisinternal;

  IF v_trigger_def IS NULL
     OR (v_trigger_type & 1) = 0
     OR (v_trigger_type & 2) <> 0
     OR (v_trigger_type & 4) = 0
     OR (position('new.activity_category = ''manual''' IN v_trigger_def) = 0 OR position('new.is_manual IS TRUE' IN v_trigger_def) = 0 OR position('new.activity_type = ''site_visit''' IN v_trigger_def) = 0 OR position('lower(btrim(COALESCE(new.user_name' IN v_trigger_def) = 0)
     OR v_trigger_function <> 'public.notify_automation_engine()'::regprocedure THEN
    RAISE EXCEPTION 'Test 3 failed: trigger definition/function mismatch: %', v_trigger_def;
  END IF;

  -- Test 4: shared dispatcher payload supports this table and preserves the
  -- exact run-automations payload contract for INSERT/UPDATE operations.
  SELECT pg_get_functiondef('public.notify_automation_engine()'::regprocedure)
  INTO v_function_def;

  IF position('''entity_type'', TG_TABLE_NAME' IN v_function_def) = 0
     OR position('''entity_id'', NEW.id::text' IN v_function_def) = 0
     OR position('''operation'', TG_OP' IN v_function_def) = 0
     OR position('''new_row'', to_jsonb(NEW)' IN v_function_def) = 0
     OR position('''old_row'', CASE WHEN TG_OP = ''UPDATE'' THEN to_jsonb(OLD) ELSE NULL END' IN v_function_def) = 0 THEN
    RAISE EXCEPTION 'Test 4 failed: shared dispatcher payload contract mismatch';
  END IF;

  -- Test 5: old hardcoded site-visit dispatcher function must be gone.
  IF to_regprocedure('public.notify_site_visit_activity_automation()') IS NOT NULL THEN
    RAISE EXCEPTION 'Test 5 failed: obsolete site-visit dispatcher still exists';
  END IF;

  -- Test 6: lead-uniqueness trigger remains SECURITY DEFINER, path-pinned,
  -- and non-executable by application roles.
  SELECT p.oid, p.prosecdef, p.proconfig
  INTO v_oid, v_secdef, v_config
  FROM pg_proc p
  WHERE p.oid = 'public.enforce_active_lead_phone_uniqueness()'::regprocedure;

  IF NOT v_secdef OR NOT (v_config @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'Test 6 failed: lead trigger SECURITY DEFINER/search_path mismatch (prosecdef %, proconfig %)',
      v_secdef, v_config;
  END IF;

  IF has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Test 6 failed: lead trigger is executable by an application role';
  END IF;
END
$test$;

ROLLBACK;
