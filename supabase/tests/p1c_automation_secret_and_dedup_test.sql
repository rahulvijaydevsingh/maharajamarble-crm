-- P1-C1 transactional regression suite.
-- Run only on Preview. All synthetic writes and the temporary Vault deletion are rolled back.
BEGIN;

-- Test 1: one dispatcher trigger per target table, with no generic duplicates.
DO $p1c_test_1$
DECLARE
  target_table text;
  trigger_count bigint;
  generic_count bigint;
BEGIN
  FOREACH target_table IN ARRAY ARRAY[
    'customers',
    'leads',
    'professionals',
    'tasks',
    'staff_activity_log',
    'activity_log'
  ]
  LOOP
    SELECT count(*)
      INTO trigger_count
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal
      AND n.nspname = 'public'
      AND c.relname = target_table
      AND t.tgfoid = 'public.notify_automation_engine()'::regprocedure;

    IF trigger_count <> 1 THEN
      RAISE EXCEPTION 'Test 1 failed: expected exactly one notify_automation_engine trigger on %, found %',
        target_table, trigger_count;
    END IF;
  END LOOP;

  SELECT count(*)
    INTO generic_count
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT t.tgisinternal
    AND n.nspname = 'public'
    AND c.relname IN ('customers', 'leads', 'professionals', 'tasks')
    AND t.tgname = 'automation_trigger';

  IF generic_count <> 0 THEN
    RAISE EXCEPTION 'Test 1 failed: expected zero generic automation_trigger rows, found %',
      generic_count;
  END IF;
END;
$p1c_test_1$;

-- Test 2: SECURITY DEFINER, pinned search_path, role ACLs, and no embedded endpoint/key literals.
DO $p1c_test_2$
DECLARE
  function_is_definer boolean;
  function_config text[];
  function_source text;
BEGIN
  SELECT p.prosecdef, p.proconfig, p.prosrc
    INTO function_is_definer, function_config, function_source
  FROM pg_proc p
  WHERE p.oid = 'public.notify_automation_engine()'::regprocedure;

  IF function_is_definer IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Test 2 failed: notify_automation_engine is not SECURITY DEFINER';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM unnest(COALESCE(function_config, ARRAY[]::text[])) AS setting
    WHERE setting LIKE 'search_path=public%pg_temp%'
  ) THEN
    RAISE EXCEPTION 'Test 2 failed: notify_automation_engine search_path is not pinned to public, pg_temp';
  END IF;

  IF has_function_privilege('anon', 'public.notify_automation_engine()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Test 2 failed: anon can execute notify_automation_engine';
  END IF;

  IF has_function_privilege('authenticated', 'public.notify_automation_engine()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Test 2 failed: authenticated can execute notify_automation_engine';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.notify_automation_engine()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Test 2 failed: service_role cannot execute notify_automation_engine';
  END IF;

  IF position('.supabase.co' IN function_source) > 0
     OR position('eyJ' IN function_source) > 0 THEN
    RAISE EXCEPTION 'Test 2 failed: notify_automation_engine contains an embedded endpoint or JWT literal';
  END IF;
END;
$p1c_test_2$;

-- Test 3: one INSERT and one UPDATE each enqueue a request with the internal-secret header.
DO $p1c_test_3$
DECLARE
  baseline_id bigint;
  queue_delta bigint;
  header_count bigint;
  synthetic_task_id uuid;
BEGIN
  SELECT COALESCE(MAX(id), 0) INTO baseline_id
  FROM net.http_request_queue;

  INSERT INTO public.tasks (title, created_by, assigned_to, due_date)
  VALUES (
    'P1C1 Preview transactional dispatch probe',
    'p1c_transactional_test',
    'P1C1 Preview test',
    CURRENT_DATE
  )
  RETURNING id INTO synthetic_task_id;

  IF synthetic_task_id IS NULL THEN
    RAISE EXCEPTION 'Test 3 failed: synthetic task INSERT returned no id';
  END IF;

  UPDATE public.tasks
  SET description = 'P1C1 Preview transactional update probe',
      updated_by = 'p1c_transactional_test'
  WHERE id = synthetic_task_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test 3 failed: synthetic task UPDATE affected no row';
  END IF;

  SELECT count(*) INTO queue_delta
  FROM net.http_request_queue
  WHERE id > baseline_id;

  IF queue_delta <> 2 THEN
    RAISE EXCEPTION 'Test 3 failed: expected exactly two new pg_net queue rows, found %',
      queue_delta;
  END IF;

  SELECT count(*) INTO header_count
  FROM net.http_request_queue
  WHERE id > baseline_id
    AND headers ? 'x-internal-secret';

  IF header_count <> 2 THEN
    RAISE EXCEPTION 'Test 3 failed: expected x-internal-secret header on both queued requests, found %',
      header_count;
  END IF;
END;
$p1c_test_3$;

-- Test 4: a missing internal-secret Vault row skips dispatch without aborting INSERT.
DO $p1c_test_4$
DECLARE
  baseline_id bigint;
  queue_delta bigint;
  synthetic_task_id uuid;
BEGIN
  SELECT COALESCE(MAX(id), 0) INTO baseline_id
  FROM net.http_request_queue;

  DELETE FROM vault.secrets
  WHERE name = 'automation_internal_secret';

  INSERT INTO public.tasks (title, created_by, assigned_to, due_date)
  VALUES (
    'P1C1 Preview missing-secret fail-closed probe',
    'p1c_transactional_test',
    'P1C1 Preview test',
    CURRENT_DATE
  )
  RETURNING id INTO synthetic_task_id;

  IF synthetic_task_id IS NULL THEN
    RAISE EXCEPTION 'Test 4 failed: INSERT did not succeed while internal-secret Vault entry was missing';
  END IF;

  SELECT count(*) INTO queue_delta
  FROM net.http_request_queue
  WHERE id > baseline_id;

  IF queue_delta <> 0 THEN
    RAISE EXCEPTION 'Test 4 failed: expected zero queued dispatches when internal secret is missing, found %',
      queue_delta;
  END IF;
END;
$p1c_test_4$;

ROLLBACK;
