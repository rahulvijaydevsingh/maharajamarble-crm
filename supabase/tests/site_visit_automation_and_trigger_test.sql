-- Preview-only transactional regression coverage for:
-- 20261210101918_harden_lead_trigger_and_site_visit_automation.sql
-- Run on Preview (wgffvhbzhexptvdraczc), never Production.
BEGIN;

DO $test$
DECLARE
  v_function_def text;
  v_trigger_def text;
  v_trigger_type smallint;
  v_oid oid;
  v_secdef boolean;
  v_config text[];
  v_function_name text;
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

  -- Test 3: row-level AFTER INSERT trigger restricted to site_visit only.
  SELECT t.tgtype, pg_get_triggerdef(t.oid)
  INTO v_trigger_type, v_trigger_def
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.activity_log'::regclass
    AND t.tgname = 'trg_automation_activity_site_visit'
    AND NOT t.tgisinternal;

  IF v_trigger_def IS NULL
     OR (v_trigger_type & 1) = 0
     OR (v_trigger_type & 2) <> 0
     OR (v_trigger_type & 4) = 0
     OR position('WHEN ((new.activity_type = ''site_visit''::text))' IN v_trigger_def) = 0 THEN
    RAISE EXCEPTION 'Test 3 failed: trigger definition mismatch: %', v_trigger_def;
  END IF;

  -- Test 4: both trigger functions are SECURITY DEFINER, path-pinned and
  -- non-executable by anon/authenticated/service_role.
  FOREACH v_function_name IN ARRAY ARRAY[
    'public.enforce_active_lead_phone_uniqueness()',
    'public.notify_site_visit_activity_automation()'
  ]
  LOOP
    SELECT p.oid, p.prosecdef, p.proconfig
    INTO v_oid, v_secdef, v_config
    FROM pg_proc p
    WHERE p.oid = v_function_name::regprocedure;

    IF NOT v_secdef OR NOT (v_config @> ARRAY['search_path=public, pg_temp']) THEN
      RAISE EXCEPTION 'Test 4 failed: % SECURITY DEFINER/search_path mismatch (prosecdef %, proconfig %)',
        v_function_name, v_secdef, v_config;
    END IF;

    IF has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Test 4 failed: % is executable by an application role', v_function_name;
    END IF;
  END LOOP;
END
$test$;

ROLLBACK;
