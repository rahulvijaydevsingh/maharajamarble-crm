-- PR #158 hardened snooze / task reminder regression suite.
-- Run only against a disposable Preview database after applying
-- 20261209085428_harden_snooze_and_task_reminders_v2.sql.
-- Every fixture is rolled back at the end of this script.

BEGIN;

DO $test$
DECLARE
  v_user_id uuid;
  v_staff_name text;
  v_other_name text;
  v_lead_id uuid;
  v_lead_task_id uuid;
  v_forged_user_id uuid := gen_random_uuid();
  v_forged_lead_id uuid := gen_random_uuid();
  v_unauthorized_task_id uuid;
  v_completed_task_id uuid;
  v_deleted_task_id uuid;
  v_authorized_task_id uuid;
  v_reschedule_task_id uuid;
  v_overdue_manual_id uuid := gen_random_uuid();
  v_future_manual_id uuid := gen_random_uuid();
  v_future_snoozed_manual_id uuid := gen_random_uuid();
  v_dismissed_task_id uuid;
  v_open_task_id uuid;
  v_root_task_id uuid;
  v_active_child_id uuid;
  v_automation_no_reminder_task_id uuid;
  v_automation_reminder_task_id uuid;
  v_missing_profile_task_id uuid;
  v_auto_reminder_count integer;
  v_default_creator text;
  v_created_by_default text;
  v_expected_trigger timestamptz;
  v_future_snooze timestamptz := now() + interval '6 days';
  v_state text;
  v_snoozed public.tasks%ROWTYPE;
  v_updated public.tasks%ROWTYPE;
  v_snooze_fn regprocedure := to_regprocedure(
    'public.snooze_task(uuid,timestamptz,date,text,numeric,uuid,text,uuid,text,uuid,text)'
  );
  v_sync_fn regprocedure := to_regprocedure(
    'public.sync_task_reminders_on_task_change()'
  );
BEGIN
  SELECT p.id, btrim(p.full_name)
    INTO v_user_id, v_staff_name
    FROM public.profiles AS p
   WHERE p.is_active IS TRUE
     AND p.full_name IS NOT NULL
     AND btrim(p.full_name) <> ''
     AND position('@' IN p.full_name) = 0
     AND lower(btrim(p.full_name)) NOT IN ('system', 'staff')
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_roles AS ur
        WHERE ur.user_id = p.id
          AND lower(ur.role::text) IN ('admin', 'super_admin')
     )
   ORDER BY p.created_at, p.id
   LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'TEST SETUP FAILED: no active non-admin profile with a canonical full name';
  END IF;

  SELECT btrim(p.full_name)
    INTO v_other_name
    FROM public.profiles AS p
   WHERE p.is_active IS TRUE
     AND p.id <> v_user_id
     AND p.full_name IS NOT NULL
     AND btrim(p.full_name) <> ''
     AND position('@' IN p.full_name) = 0
     AND lower(btrim(p.full_name)) NOT IN ('system', 'staff')
   ORDER BY p.created_at, p.id
   LIMIT 1;

  IF v_other_name IS NULL THEN
    RAISE EXCEPTION 'TEST SETUP FAILED: a second active staff full name is required';
  END IF;

  -- 1. The existing 11-argument identity signature is retained; only the
  -- authenticated role can execute snooze_task; trigger functions are not
  -- directly executable by either application role.
  IF v_snooze_fn IS NULL THEN
    RAISE EXCEPTION 'TEST 1 FAILED: existing 11-argument snooze_task signature missing';
  END IF;

  IF pg_get_function_identity_arguments(v_snooze_fn) <>
     'p_task_id uuid, p_snoozed_until timestamp with time zone, p_due_date date, p_due_time text, p_hours_added numeric, p_user_id uuid, p_user_name text, p_lead_id uuid, p_related_entity_type text, p_related_entity_id uuid, p_task_title text' THEN
    RAISE EXCEPTION 'TEST 1 FAILED: snooze_task identity signature changed';
  END IF;

  IF has_function_privilege('anon', v_snooze_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_snooze_fn, 'EXECUTE')
     OR has_function_privilege('anon', v_sync_fn, 'EXECUTE')
     OR has_function_privilege('authenticated', v_sync_fn, 'EXECUTE')
     OR has_function_privilege('anon', 'public.parse_ist_task_timestamp(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.parse_ist_task_timestamp(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST 1 FAILED: function EXECUTE privileges are incorrect';
  END IF;

  -- 2a. No authenticated UID => SQLSTATE 28000.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}'::text, true);
  BEGIN
    PERFORM public.snooze_task(
      gen_random_uuid(), now() + interval '1 hour',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    );
    RAISE EXCEPTION 'TEST 2a FAILED: anonymous snooze unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state <> '28000' THEN
      RAISE EXCEPTION 'TEST 2a FAILED: expected 28000, received %', v_state;
    END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', v_user_id::text, true);
  PERFORM set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', v_user_id::text, 'role', 'authenticated')::text,
    true
  );

  -- 2b. Authenticated user who is neither admin, assignee nor creator => 42501.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, reminder, updated_by
  ) VALUES (
    'PR158 unauthorized snooze fixture', 'Pending',
    'PR158 unrelated assignee', 'PR158 unrelated creator',
    (now() AT TIME ZONE 'Asia/Kolkata')::date, false, 'PR158 unrelated creator'
  )
  RETURNING id INTO v_unauthorized_task_id;

  BEGIN
    PERFORM public.snooze_task(
      v_unauthorized_task_id, now() + interval '1 hour',
      NULL, NULL, 1, v_forged_user_id, 'Forged Caller',
      NULL, NULL, NULL, 'Forged Title'
    );
    RAISE EXCEPTION 'TEST 2b FAILED: unauthorized snooze unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state <> '42501' THEN
      RAISE EXCEPTION 'TEST 2b FAILED: expected 42501, received %', v_state;
    END IF;
  END;

  -- 2c/2d. Terminal and soft-deleted tasks => SQLSTATE 22023.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, reminder, updated_by
  ) VALUES (
    'PR158 completed snooze fixture', 'Completed',
    v_staff_name, v_staff_name, (now() AT TIME ZONE 'Asia/Kolkata')::date,
    false, v_staff_name
  )
  RETURNING id INTO v_completed_task_id;

  BEGIN
    PERFORM public.snooze_task(
      v_completed_task_id, now() + interval '1 hour',
      NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL
    );
    RAISE EXCEPTION 'TEST 2c FAILED: completed task snooze unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state <> '22023' THEN
      RAISE EXCEPTION 'TEST 2c FAILED: expected 22023, received %', v_state;
    END IF;
  END;

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, reminder, updated_by, is_deleted
  ) VALUES (
    'PR158 deleted snooze fixture', 'Pending',
    v_staff_name, v_staff_name, (now() AT TIME ZONE 'Asia/Kolkata')::date,
    false, v_staff_name, true
  )
  RETURNING id INTO v_deleted_task_id;

  BEGIN
    PERFORM public.snooze_task(
      v_deleted_task_id, now() + interval '1 hour',
      NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL
    );
    RAISE EXCEPTION 'TEST 2d FAILED: deleted task snooze unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state <> '22023' THEN
      RAISE EXCEPTION 'TEST 2d FAILED: expected 22023, received %', v_state;
    END IF;
  END;

  -- 3. Authorized snooze uses the locked task context and server-derived IST
  -- date/time, ignores forged client metadata, clears absolute reminder time,
  -- re-arms reminder, increments snooze_count, and writes canonical authorship.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, due_time,
    reminder, reminder_time, custom_reminder_at, updated_by
  ) VALUES (
    'PR158 authorized snooze fixture', 'Pending',
    v_staff_name, v_staff_name, date '2026-12-09', '09:00',
    false, '15', now() + interval '3 hours', v_staff_name
  )
  RETURNING id INTO v_authorized_task_id;

  v_snoozed := public.snooze_task(
    v_authorized_task_id,
    timestamptz '2026-12-09 20:30:00+00',
    date '1999-01-01',
    '09:09',
    60,
    v_forged_user_id,
    'Forged Caller',
    v_forged_lead_id,
    'customer',
    gen_random_uuid(),
    'Forged Title'
  );

  SELECT * INTO v_updated
    FROM public.tasks
   WHERE id = v_authorized_task_id;

  IF v_updated.due_date <> date '2026-12-10'
     OR v_updated.due_time <> '02:00'
     OR v_updated.reminder IS NOT TRUE
     OR v_updated.custom_reminder_at IS NOT NULL
     OR v_updated.snooze_count <> 1
     OR v_updated.updated_by <> v_staff_name
     OR v_updated.title <> 'PR158 authorized snooze fixture' THEN
    RAISE EXCEPTION 'TEST 3 FAILED: snooze state, IST date/time, or attribution mismatch';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.task_snooze_history
     WHERE task_id = v_authorized_task_id
       AND created_by = v_staff_name
  ) THEN
    RAISE EXCEPTION 'TEST 3 FAILED: task_snooze_history full-name attribution missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.task_activity_log
     WHERE task_id = v_authorized_task_id
       AND event_type = 'snoozed'
       AND user_id = v_user_id
       AND user_name = v_staff_name
  ) THEN
    RAISE EXCEPTION 'TEST 3 FAILED: task_activity_log full-name attribution missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.activity_log
     WHERE related_entity_id = v_forged_lead_id
        OR title = 'Task Snoozed: Forged Title'
  ) THEN
    RAISE EXCEPTION 'TEST 3 FAILED: forged lead/title parameters were used';
  END IF;

  -- 3b. When the locked task has a lead, the lead activity is written from
  -- that row (not the forged p_lead_id / p_task_title client parameters).
  INSERT INTO public.leads (
    name, phone, assigned_to, created_by, updated_by
  ) VALUES (
    'PR158 lead activity fixture',
    '9' || lpad((floor(random() * 999999999))::bigint::text, 9, '0'),
    v_staff_name, v_staff_name, v_staff_name
  )
  RETURNING id INTO v_lead_id;

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, updated_by, due_date,
    due_time, lead_id, related_entity_type, related_entity_id, reminder
  ) VALUES (
    'PR158 lead-linked snooze fixture', 'Pending',
    v_staff_name, v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date, '10:00',
    v_lead_id, 'lead', v_lead_id, false
  )
  RETURNING id INTO v_lead_task_id;

  PERFORM public.snooze_task(
    v_lead_task_id, now() + interval '2 hours',
    NULL, NULL, 2, NULL, 'Forged Caller',
    v_forged_lead_id, 'customer', gen_random_uuid(), 'Forged Title'
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.activity_log
     WHERE lead_id = v_lead_id
       AND activity_type = 'task_snoozed'
       AND activity_category = 'task'
       AND user_id = v_user_id::text
       AND user_name = v_staff_name
       AND title LIKE 'Task Snoozed: PR158 lead-linked snooze fixture — until %'
       AND metadata->>'task_id' = v_lead_task_id::text
       AND related_entity_type = 'lead'
       AND related_entity_id = v_lead_id
  ) THEN
    RAISE EXCEPTION 'TEST 3b FAILED: lead activity did not use locked task context and canonical actor';
  END IF;

  -- 4. A forward reschedule defers an already-overdue manual reminder but
  -- never moves future-dated or future-snoozed manual reminders earlier.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, due_time,
    reminder, reminder_time, updated_by
  ) VALUES (
    'PR158 forward reschedule fixture', 'Pending',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 1, '09:00',
    true, '0', v_staff_name
  )
  RETURNING id INTO v_reschedule_task_id;

  v_expected_trigger := public.parse_ist_task_timestamp(
    ((now() AT TIME ZONE 'Asia/Kolkata')::date + 5)::text,
    '09:00'
  );

  INSERT INTO public.reminders (
    id, title, reminder_datetime, entity_type, entity_id,
    is_dismissed, is_snoozed, is_auto_task_reminder, created_by, assigned_to
  ) VALUES
    (
      v_overdue_manual_id, 'PR158 overdue manual',
      now() - interval '1 hour', 'task', v_reschedule_task_id,
      false, false, false, v_staff_name, v_staff_name
    ),
    (
      v_future_manual_id, 'PR158 future manual',
      now() + interval '4 days', 'task', v_reschedule_task_id,
      false, false, false, v_staff_name, v_staff_name
    ),
    (
      v_future_snoozed_manual_id, 'PR158 future-snoozed manual',
      now() - interval '1 day', 'task', v_reschedule_task_id,
      false, true, false, v_staff_name, v_staff_name
    );

  UPDATE public.reminders
     SET snooze_until = v_future_snooze
   WHERE id = v_future_snoozed_manual_id;

  UPDATE public.tasks
     SET due_date = (now() AT TIME ZONE 'Asia/Kolkata')::date + 5,
         due_time = '09:00',
         snoozed_until = NULL,
         updated_by = v_staff_name
   WHERE id = v_reschedule_task_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.reminders
     WHERE id = v_overdue_manual_id
       AND is_snoozed IS TRUE
       AND snooze_until >= v_expected_trigger
  ) THEN
    RAISE EXCEPTION 'TEST 4 FAILED: overdue manual reminder was not deferred';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.reminders
     WHERE id = v_future_manual_id
       AND is_snoozed IS FALSE
       AND snooze_until IS NULL
  ) THEN
    RAISE EXCEPTION 'TEST 4 FAILED: future-dated manual reminder was changed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.reminders
     WHERE id = v_future_snoozed_manual_id
       AND is_snoozed IS TRUE
       AND snooze_until = v_future_snooze
  ) THEN
    RAISE EXCEPTION 'TEST 4 FAILED: future-snoozed manual reminder was pulled earlier';
  END IF;

  -- 5a. A title-only task edit cannot resurrect an already-dismissed auto row.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, due_time,
    reminder, reminder_time, updated_by
  ) VALUES (
    'PR158 dismissed metadata fixture', 'Pending',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2, '10:00',
    true, '0', v_staff_name
  )
  RETURNING id INTO v_dismissed_task_id;

  UPDATE public.reminders
     SET is_dismissed = true
   WHERE entity_id = v_dismissed_task_id
     AND lower(entity_type) IN ('task', 'tasks')
     AND is_auto_task_reminder IS TRUE
     AND is_dismissed IS FALSE;

  UPDATE public.tasks
     SET title = 'PR158 dismissed metadata fixture renamed'
   WHERE id = v_dismissed_task_id;

  IF EXISTS (
    SELECT 1 FROM public.reminders
     WHERE entity_id = v_dismissed_task_id
       AND lower(entity_type) IN ('task', 'tasks')
       AND is_auto_task_reminder IS TRUE
       AND is_dismissed IS FALSE
  ) THEN
    RAISE EXCEPTION 'TEST 5a FAILED: title-only edit resurrected a dismissed reminder';
  END IF;

  -- 5b. An open auto row is updated in place and its created_by is immutable.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date, due_time,
    reminder, reminder_time, updated_by
  ) VALUES (
    'PR158 open metadata fixture', 'Pending',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2, '11:00',
    true, '0', v_staff_name
  )
  RETURNING id INTO v_open_task_id;

  UPDATE public.reminders
     SET created_by = v_other_name
   WHERE entity_id = v_open_task_id
     AND lower(entity_type) IN ('task', 'tasks')
     AND is_auto_task_reminder IS TRUE
     AND is_dismissed IS FALSE;

  UPDATE public.tasks
     SET title = 'PR158 open metadata fixture renamed'
   WHERE id = v_open_task_id;

  IF (
    SELECT count(*) FROM public.reminders
     WHERE entity_id = v_open_task_id
       AND lower(entity_type) IN ('task', 'tasks')
       AND is_auto_task_reminder IS TRUE
       AND is_dismissed IS FALSE
  ) <> 1 THEN
    RAISE EXCEPTION 'TEST 5b FAILED: metadata-only edit changed the number of open auto rows';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.reminders
     WHERE entity_id = v_open_task_id
       AND lower(entity_type) IN ('task', 'tasks')
       AND is_auto_task_reminder IS TRUE
       AND is_dismissed IS FALSE
       AND title = 'Reminder: PR158 open metadata fixture renamed'
       AND created_by = v_other_name
  ) THEN
    RAISE EXCEPTION 'TEST 5b FAILED: open auto row title/creator was not preserved';
  END IF;

  -- 6. created_by default is sourced from the authenticated profile full name.
  INSERT INTO public.reminders (
    title, reminder_datetime, entity_type, entity_id, assigned_to
  ) VALUES (
    'PR158 created_by default fixture',
    now() + interval '1 day',
    'task',
    v_reschedule_task_id,
    v_staff_name
  )
  RETURNING created_by INTO v_default_creator;

  SELECT pg_get_expr(d.adbin, d.adrelid)
    INTO v_created_by_default
    FROM pg_attribute AS a
    JOIN pg_attrdef AS d
      ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.reminders'::regclass
     AND a.attname = 'created_by';

  IF v_default_creator <> v_staff_name
     OR v_created_by_default NOT LIKE '%get_current_user_full_name%' THEN
    RAISE EXCEPTION 'TEST 6 FAILED: reminders.created_by default is not the profile full name';
  END IF;

  -- 7. The partial unique index rejects duplicate active parent/date pairs
  -- with 23505, while allowing a Completed row beside an active occurrence.
  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date,
    is_recurring, reminder, updated_by
  ) VALUES (
    'PR158 recurring root fixture', 'Pending',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date,
    true, false, v_staff_name
  )
  RETURNING id INTO v_root_task_id;

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date,
    parent_task_id, reminder, updated_by
  ) VALUES (
    'PR158 active recurring child fixture', 'Pending',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 10,
    v_root_task_id, false, v_staff_name
  )
  RETURNING id INTO v_active_child_id;

  BEGIN
    INSERT INTO public.tasks (
      title, status, assigned_to, created_by, due_date,
      parent_task_id, reminder, updated_by
    ) VALUES (
      'PR158 duplicate active recurring child fixture', 'Pending',
      v_staff_name, v_staff_name,
      (now() AT TIME ZONE 'Asia/Kolkata')::date + 10,
      v_root_task_id, false, v_staff_name
    );
    RAISE EXCEPTION 'TEST 7 FAILED: duplicate active recurring child unexpectedly inserted';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state <> '23505' THEN
      RAISE EXCEPTION 'TEST 7 FAILED: expected 23505, received %', v_state;
    END IF;
  END;

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, due_date,
    parent_task_id, reminder, updated_by
  ) VALUES (
    'PR158 completed recurring child fixture', 'Completed',
    v_staff_name, v_staff_name,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 10,
    v_root_task_id, false, v_staff_name
  );

  -- 8a. Background/service execution has no auth.uid(). An automation-style
  -- insert with created_by='system' must succeed with and without reminders.
  -- The reminder row must use the valid assigned staff name as creator.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}'::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, updated_by, due_date, due_time,
    reminder, reminder_time
  ) VALUES (
    'PR158 service-role no-reminder fixture', 'Pending',
    v_staff_name, 'system', NULL,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2, '10:00',
    false, '0'
  )
  RETURNING id INTO v_automation_no_reminder_task_id;

  INSERT INTO public.tasks (
    title, status, assigned_to, created_by, updated_by, due_date, due_time,
    reminder, reminder_time
  ) VALUES (
    'PR158 service-role reminder fixture', 'Pending',
    v_staff_name, 'system', NULL,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2, '11:00',
    true, '0'
  )
  RETURNING id INTO v_automation_reminder_task_id;

  IF EXISTS (
    SELECT 1 FROM public.reminders
     WHERE entity_id = v_automation_no_reminder_task_id
       AND lower(entity_type) IN ('task', 'tasks')
       AND is_auto_task_reminder IS TRUE
       AND is_dismissed IS FALSE
  ) THEN
    RAISE EXCEPTION 'TEST 8a FAILED: reminder=false automation created an auto reminder';
  END IF;

  SELECT count(*) INTO v_auto_reminder_count
    FROM public.reminders
   WHERE entity_id = v_automation_reminder_task_id
     AND lower(entity_type) IN ('task', 'tasks')
     AND is_auto_task_reminder IS TRUE
     AND is_dismissed IS FALSE
     AND created_by = v_staff_name;

  IF v_auto_reminder_count <> 1 THEN
    RAISE EXCEPTION 'TEST 8a FAILED: reminder=true automation did not create one staff-attributed auto reminder';
  END IF;

  -- 8b. An authenticated UID without a matching profile must still fail closed
  -- instead of borrowing NEW.assigned_to as an authenticated actor.
  v_forged_user_id := gen_random_uuid();
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_forged_user_id::text, true);
  PERFORM set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', v_forged_user_id::text, 'role', 'authenticated')::text,
    true
  );
  v_state := NULL;

  BEGIN
    INSERT INTO public.tasks (
      title, status, assigned_to, created_by, updated_by, due_date, due_time,
      reminder, reminder_time
    ) VALUES (
      'PR158 missing-profile authenticated fixture', 'Pending',
      v_staff_name, 'system', NULL,
      (now() AT TIME ZONE 'Asia/Kolkata')::date + 2, '12:00',
      true, '0'
    )
    RETURNING id INTO v_missing_profile_task_id;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
  END;

  IF v_state IS DISTINCT FROM '22023' THEN
    RAISE EXCEPTION 'TEST 8b FAILED: authenticated missing-profile insert did not raise 22023';
  END IF;

  RAISE NOTICE 'PASS 1: legacy signature and function ACLs';
  RAISE NOTICE 'PASS 2: unauthenticated, unauthorized, completed and deleted snooze rejection';
  RAISE NOTICE 'PASS 3: authorized IST snooze, ignored forged parameters, canonical authorship';
  RAISE NOTICE 'PASS 4: forward reschedule protects future manual reminders';
  RAISE NOTICE 'PASS 5: metadata-only edits preserve dismissal and original reminder authorship';
  RAISE NOTICE 'PASS 6: reminders.created_by default is profile full name';
  RAISE NOTICE 'PASS 7: partial recurring unique index is conditional on active status';
  RAISE NOTICE 'PASS 8: service-role automation attribution and authenticated missing-profile rejection';
END;
$test$;

ROLLBACK;
