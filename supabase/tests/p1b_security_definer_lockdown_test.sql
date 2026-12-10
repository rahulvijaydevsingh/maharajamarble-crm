-- P1-B transactional regression suite.
-- Run only on Preview: BEGIN ... ROLLBACK guarantees all synthetic DML/DDL is reverted.

BEGIN;

-- Test 1: the twelve target functions have the required role privilege matrix.
DO $p1b_test_1$
DECLARE
  r record;
  fn regprocedure;
  cfg text[];
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.get_all_staff_roles()', true),
      ('public.get_current_user_full_name()', true),
      ('public.get_user_role(uuid)', true),
      ('public.handle_new_user()', false),
      ('public.has_role(uuid,public.app_role)', false),
      ('public.invoke_backup_worker(uuid)', false),
      ('public.notify_automation_engine()', false),
      ('public.rls_auto_enable()', false),
      ('public.sync_followup_dates_on_task_change()', false),
      ('public.trigger_backup_worker_on_insert()', false),
      ('public.validate_task_status_override()', false),
      ('public.claim_backup_table(uuid,text)', false)
    ) AS expected(signature, authenticated_expected)
  LOOP
    fn := to_regprocedure(r.signature);
    IF fn IS NULL THEN
      RAISE EXCEPTION 'Test 1 failed: missing function %', r.signature;
    END IF;
    IF has_function_privilege('anon', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Test 1 failed: anon can execute %', r.signature;
    END IF;
    IF has_function_privilege('authenticated', fn, 'EXECUTE')
       IS DISTINCT FROM r.authenticated_expected THEN
      RAISE EXCEPTION 'Test 1 failed: unexpected authenticated privilege for %', r.signature;
    END IF;
    IF NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Test 1 failed: service_role lost EXECUTE on %', r.signature;
    END IF;
  END LOOP;

  SELECT p.proconfig INTO cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.claim_backup_table(uuid,text)'::regprocedure;

  IF cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(cfg) AS setting WHERE setting LIKE 'search_path=%'
  ) THEN
    RAISE EXCEPTION 'Test 1 failed: claim_backup_table search_path is not pinned';
  END IF;
END;
$p1b_test_1$;

-- Test 2: the three public RLS helpers must retain their client EXECUTE grants.
DO $p1b_test_2$
DECLARE
  r record;
  fn regprocedure;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.is_admin()'),
      ('public.is_assigned_to_me(text)'),
      ('public.get_current_user_email()')
    ) AS expected(signature)
  LOOP
    fn := to_regprocedure(r.signature);
    IF fn IS NULL
       OR NOT has_function_privilege('anon', fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Test 2 failed: public RLS helper privileges changed for %', r.signature;
    END IF;
  END LOOP;
END;
$p1b_test_2$;

-- Test 3a: an empty JWT must be rejected with SQLSTATE 28000.
DO $p1b_test_3a$
DECLARE
  rejected boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);

  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Test 3a failed: auth.uid() was not NULL for empty JWT';
  END IF;

  BEGIN
    PERFORM count(*) FROM public.get_all_staff_roles();
  EXCEPTION
    WHEN SQLSTATE '28000' THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'Test 3a failed: get_all_staff_roles() did not raise SQLSTATE 28000';
  END IF;
END;
$p1b_test_3a$;

-- Pick an active non-admin Preview profile and execute the remaining client tests as authenticated.
SET LOCAL ROLE authenticated;

SELECT
  set_config('request.jwt.claim.sub', candidate.id::text, true),
  set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', candidate.id::text,
      'role', 'authenticated',
      'email', candidate.email
    )::text,
    true
  )
FROM (
  SELECT p.id, p.email
  FROM public.profiles AS p
  WHERE p.is_active IS TRUE
    AND NOT EXISTS (
      SELECT 1
      FROM public.user_roles AS ur
      WHERE ur.user_id = p.id
        AND ur.role::text IN ('admin', 'super_admin')
    )
  ORDER BY p.created_at NULLS LAST, p.id
  LIMIT 1
) AS candidate;

-- Test 3b: a real active non-admin JWT can call the guarded function.
DO $p1b_test_3b$
DECLARE
  rows_returned bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Test 3b failed: no active non-admin JWT candidate was found';
  END IF;
  IF public.is_admin() THEN
    RAISE EXCEPTION 'Test 3b failed: selected JWT belongs to an administrator';
  END IF;

  SELECT count(*) INTO rows_returned
  FROM public.get_all_staff_roles();

  IF rows_returned = 0 THEN
    RAISE EXCEPTION 'Test 3b failed: authenticated get_all_staff_roles() returned no role rows';
  END IF;
END;
$p1b_test_3b$;

-- Record the in-transaction pg_net queue baseline before exercising task triggers.
SELECT set_config(
  'p1b.http_queue_baseline',
  (SELECT count(*)::text FROM net.http_request_queue),
  true
);

-- Test 4: authenticated non-admin INSERT + UPDATE must exercise the single task automation trigger.
DO $p1b_test_4$
DECLARE
  synthetic_task_id uuid;
BEGIN
  INSERT INTO public.tasks (title, assigned_to, due_date)
  VALUES (
    'P1-B transactional trigger regression ' || gen_random_uuid()::text,
    coalesce(public.get_current_user_full_name(), public.get_current_user_email()),
    current_date
  )
  RETURNING id INTO synthetic_task_id;

  IF synthetic_task_id IS NULL THEN
    RAISE EXCEPTION 'Test 4 failed: synthetic task INSERT returned no id';
  END IF;

  UPDATE public.tasks
  SET description = 'P1-B transactional update probe',
      updated_by = 'p1b_transactional_test'
  WHERE id = synthetic_task_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test 4 failed: synthetic task UPDATE affected no row';
  END IF;
END;
$p1b_test_4$;

RESET ROLE;

-- Trigger function catches and warns on pg_net errors; two queued requests
-- prove the single AFTER trigger dispatched once for INSERT and once for UPDATE.
DO $p1b_test_4_queue$
DECLARE
  baseline bigint;
  current_count bigint;
BEGIN
  baseline := current_setting('p1b.http_queue_baseline')::bigint;
  SELECT count(*) INTO current_count FROM net.http_request_queue;

  IF current_count < baseline + 2 THEN
    RAISE EXCEPTION
      'Test 4 failed: expected two pg_net requests from the single task automation trigger on INSERT and UPDATE; baseline %, current %',
      baseline, current_count;
  END IF;
END;
$p1b_test_4_queue$;

-- Test 5: the ensure_rls event trigger must not break CREATE TEMP TABLE.
CREATE TEMP TABLE _p1b_rls_probe (id int);

DO $p1b_test_5$
BEGIN
  IF to_regclass('pg_temp._p1b_rls_probe') IS NULL THEN
    RAISE EXCEPTION 'Test 5 failed: temporary DDL probe table was not created';
  END IF;
END;
$p1b_test_5$;

-- Test 6: claim_backup_table has a pinned search_path and service_role EXECUTE.
DO $p1b_test_6$
DECLARE
  cfg text[];
BEGIN
  SELECT p.proconfig INTO cfg
  FROM pg_proc AS p
  WHERE p.oid = 'public.claim_backup_table(uuid,text)'::regprocedure;

  IF cfg IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(cfg) AS setting WHERE setting LIKE 'search_path=%'
  ) THEN
    RAISE EXCEPTION 'Test 6 failed: claim_backup_table search_path is not pinned';
  END IF;

  IF NOT has_function_privilege(
    'service_role',
    'public.claim_backup_table(uuid,text)'::regprocedure,
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Test 6 failed: service_role cannot execute claim_backup_table';
  END IF;
END;
$p1b_test_6$;

ROLLBACK;
