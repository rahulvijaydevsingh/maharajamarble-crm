DO $guard$
BEGIN
  IF to_regprocedure('public.get_current_user_full_name()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.get_current_user_full_name()
      RETURNS text
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path TO 'public'
      AS $function$
        SELECT COALESCE(
          (SELECT full_name FROM public.profiles WHERE id = auth.uid()),
          auth.jwt() ->> 'email',
          (SELECT email FROM auth.users WHERE id = auth.uid())
        );
      $function$;
    $fn$;
  END IF;
END;
$guard$;


-- PR #158 post-merge hardening.
-- Preview-first. This migration is forward-only and must be separately reviewed
-- before any Production cutover.

-- The atomic snooze RPC increments this counter. Neither the Production nor
-- Preview baseline contained the column, so add it before replacing the RPC.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS snooze_count integer NOT NULL DEFAULT 0;

-- Keep the existing 11-argument identity signature so already-open clients
-- continue resolving the same RPC. Client-supplied context is retained only
-- for call compatibility and is deliberately ignored.
CREATE OR REPLACE FUNCTION public.snooze_task(
  p_task_id uuid,
  p_snoozed_until timestamp with time zone,
  p_due_date date DEFAULT NULL::date,
  p_due_time text DEFAULT NULL::text,
  p_hours_added numeric DEFAULT NULL::numeric,
  p_user_id uuid DEFAULT NULL::uuid,
  p_user_name text DEFAULT NULL::text,
  p_lead_id uuid DEFAULT NULL::uuid,
  p_related_entity_type text DEFAULT NULL::text,
  p_related_entity_id uuid DEFAULT NULL::uuid,
  p_task_title text DEFAULT NULL::text
)
RETURNS public.tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_task public.tasks%ROWTYPE;
  v_updated_task public.tasks%ROWTYPE;
  v_original_due_date date;
  v_original_due_time text;
  v_staff_name text;
  v_ist_ts timestamp without time zone;
  v_due_date date;
  v_due_time text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  IF p_snoozed_until IS NULL
     OR p_snoozed_until < now() - interval '5 minutes'
     OR p_snoozed_until > now() + interval '5 years'
     OR (
       p_hours_added IS NOT NULL
       AND (p_hours_added < 0 OR p_hours_added > 43800)
     ) THEN
    RAISE EXCEPTION 'invalid snooze parameters' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_task
    FROM public.tasks
   WHERE id = p_task_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_task.is_deleted IS TRUE
     OR lower(btrim(coalesce(v_task.status, ''))) IN ('completed', 'cancelled', 'suspended') THEN
    RAISE EXCEPTION 'task not found or not snoozable' USING ERRCODE = '22023';
  END IF;

  -- Mirror the live tasks UPDATE USING policy exactly: administrators, the
  -- assignee, or the task creator may snooze this task.
  IF NOT (
    public.is_admin()
    OR public.is_assigned_to_me(v_task.assigned_to)
    OR public.is_assigned_to_me(v_task.created_by)
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- Resolve authorship from the authenticated profile only. The helper can
  -- fall back to email on legacy profiles, so reject non-name values here.
  v_staff_name := NULLIF(btrim(public.get_current_user_full_name()), '');
  IF v_staff_name IS NULL
     OR position('@' IN v_staff_name) > 0
     OR v_staff_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(v_staff_name) IN ('system', 'staff') THEN
    RAISE EXCEPTION 'profile name missing' USING ERRCODE = '22023';
  END IF;

  v_original_due_date := v_task.due_date;
  v_original_due_time := v_task.due_time;

  -- The task's new wall-clock schedule is derived from the requested instant
  -- in IST, never from caller-supplied date/time fields or the DB session TZ.
  v_ist_ts := p_snoozed_until AT TIME ZONE 'Asia/Kolkata';
  v_due_date := v_ist_ts::date;
  v_due_time := to_char(v_ist_ts, 'HH24:MI');

  -- One task UPDATE owns the snooze state and reminder re-arm atomically.
  UPDATE public.tasks
     SET due_date = v_due_date,
         due_time = v_due_time,
         snoozed_until = p_snoozed_until,
         snooze_count = coalesce(snooze_count, 0) + 1,
         reminder = true,
         reminder_time = coalesce(nullif(btrim(reminder_time), ''), '0'),
         custom_reminder_at = NULL,
         updated_by = v_staff_name,
         updated_at = now()
   WHERE id = p_task_id
   RETURNING * INTO v_updated_task;

  INSERT INTO public.task_snooze_history (
    task_id,
    original_due_date,
    original_due_time,
    snoozed_until,
    created_by
  ) VALUES (
    v_task.id,
    v_original_due_date,
    v_original_due_time,
    p_snoozed_until,
    v_staff_name
  );

  INSERT INTO public.task_activity_log (
    task_id,
    event_type,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_task.id,
    'snoozed',
    auth.uid(),
    v_staff_name,
    jsonb_build_object(
      'snoozed_until', p_snoozed_until,
      'hours_added', p_hours_added,
      'original_due_date', v_original_due_date,
      'original_due_time', v_original_due_time,
      'due_date', v_due_date,
      'due_time', v_due_time
    )
  );

  IF v_task.lead_id IS NOT NULL THEN
    INSERT INTO public.activity_log (
      lead_id,
      activity_type,
      activity_category,
      user_id,
      user_name,
      title,
      metadata,
      related_entity_type,
      related_entity_id,
      is_manual,
      is_editable
    ) VALUES (
      v_task.lead_id,
      'task_snoozed',
      'task',
      auth.uid()::text,
      v_staff_name,
      'Task Snoozed: ' || v_task.title || ' — until ' ||
        to_char(p_snoozed_until AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI'),
      jsonb_build_object(
        'task_id', v_task.id,
        'snoozed_until', p_snoozed_until,
        'original_due_date', v_original_due_date,
        'original_due_time', v_original_due_time,
        'hours_added', p_hours_added
      ),
      v_task.related_entity_type,
      v_task.related_entity_id,
      false,
      false
    );
  END IF;

  RETURN v_updated_task;
END;
$function$;

REVOKE ALL ON FUNCTION public.snooze_task(
  uuid, timestamp with time zone, date, text, numeric, uuid, text, uuid, text, uuid, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.snooze_task(
  uuid, timestamp with time zone, date, text, numeric, uuid, text, uuid, text, uuid, text
) TO authenticated;

-- This parser is an authenticated helper. Remove the implicit PUBLIC execute
-- privilege and grant only the application role that consumes it.
REVOKE EXECUTE ON FUNCTION public.parse_ist_task_timestamp(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.parse_ist_task_timestamp(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_task_reminders_on_task_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_status text;
  v_old_status text;
  v_due_ts timestamptz;
  v_new_trigger timestamptz;
  v_snooze_target timestamptz;
  v_offset_minutes integer := 0;
  v_preserve_snooze boolean := false;
  v_schedule_or_flag_changed boolean := false;
  v_metadata_only_changed boolean := false;
  v_actor_name text;
  v_is_service_context boolean;
  v_assigned_name text;
  v_entity_description text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = OLD.id
       AND is_dismissed = false;
    RETURN OLD;
  END IF;

  v_status := lower(btrim(coalesce(NEW.status, '')));

  -- Terminal and soft-deleted tasks silence all linked open reminders.
  IF NEW.is_deleted IS TRUE
     OR v_status IN ('completed', 'cancelled', 'suspended') THEN
    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false;
    RETURN NEW;
  END IF;

  -- First decide whether this write can affect reminder scheduling. Entity
  -- lookups and authorship resolution are intentionally below this guard.
  IF TG_OP = 'INSERT' THEN
    v_schedule_or_flag_changed := true;
  ELSIF TG_OP = 'UPDATE' THEN
    v_old_status := lower(btrim(coalesce(OLD.status, '')));
    v_schedule_or_flag_changed :=
      NEW.due_date IS DISTINCT FROM OLD.due_date
      OR NEW.due_time IS DISTINCT FROM OLD.due_time
      OR NEW.reminder IS DISTINCT FROM OLD.reminder
      OR NEW.reminder_time IS DISTINCT FROM OLD.reminder_time
      OR NEW.reminder_offset_hours IS DISTINCT FROM OLD.reminder_offset_hours
      OR NEW.custom_reminder_at IS DISTINCT FROM OLD.custom_reminder_at
      OR NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until
      OR (OLD.is_deleted IS TRUE AND NEW.is_deleted IS FALSE)
      OR (
        v_old_status IN ('completed', 'cancelled', 'suspended')
        AND v_status NOT IN ('completed', 'cancelled', 'suspended')
      );

    v_metadata_only_changed :=
      NOT v_schedule_or_flag_changed
      AND (
        NEW.title IS DISTINCT FROM OLD.title
        OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
      );
  END IF;

  IF NOT v_schedule_or_flag_changed AND NOT v_metadata_only_changed THEN
    RETURN NEW;
  END IF;

  -- Service-role automation has no auth.uid(). Resolve canonical actor
  -- values for staff first; system writers may use the assignee or System sentinel.
  v_is_service_context := (auth.uid() IS NULL);

  v_actor_name := NULLIF(btrim(NEW.updated_by), '');
  IF v_actor_name IS NULL
     OR position('@' IN v_actor_name) > 0
     OR v_actor_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(v_actor_name) IN ('system', 'staff') THEN
    v_actor_name := NULLIF(btrim(NEW.created_by), '');
  END IF;

  IF (v_actor_name IS NULL
      OR position('@' IN v_actor_name) > 0
      OR v_actor_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR lower(v_actor_name) IN ('system', 'staff'))
     AND NOT v_is_service_context THEN
    v_actor_name := NULLIF(btrim(public.get_current_user_full_name()), '');
  END IF;

  IF v_actor_name IS NULL
     OR position('@' IN v_actor_name) > 0
     OR v_actor_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(v_actor_name) IN ('system', 'staff') THEN
    IF v_is_service_context THEN
      v_assigned_name := NULLIF(btrim(NEW.assigned_to), '');
      IF v_assigned_name IS NULL
         OR lower(v_assigned_name) = 'unassigned'
         OR position('@' IN v_assigned_name) > 0
         OR v_assigned_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR lower(v_assigned_name) IN ('system', 'staff') THEN
        v_assigned_name := NULL;
      END IF;
      v_actor_name := COALESCE(v_assigned_name, 'System');
    ELSIF NOT v_metadata_only_changed AND NEW.reminder IS TRUE THEN
      RAISE EXCEPTION 'profile name missing for task reminder' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_actor_name IS NOT NULL THEN
    v_actor_name := btrim(v_actor_name);
  END IF;

  v_assigned_name := NULLIF(btrim(NEW.assigned_to), '');
  IF lower(coalesce(v_assigned_name, '')) = 'unassigned' THEN
    v_assigned_name := 'Unassigned';
  ELSIF v_assigned_name IS NULL
     OR position('@' IN v_assigned_name) > 0
     OR v_assigned_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(v_assigned_name) IN ('system', 'staff') THEN
    v_assigned_name := v_actor_name;
  END IF;

  -- Metadata-only edits refresh an existing open auto row in place. A prior
  -- dismissal is respected: this branch never inserts or resurrects a row.
  IF v_metadata_only_changed THEN
    UPDATE public.reminders
       SET title = CASE WHEN is_snoozed THEN 'Snoozed task: ' ELSE 'Reminder: ' END || NEW.title,
           assigned_to = v_assigned_name,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false
       AND is_auto_task_reminder = true;
    RETURN NEW;
  END IF;

  -- Preserve context with Customer → Lead → Professional priority. These
  -- lookups now happen only after schedule/metadata guards pass.
  v_entity_description := NULL;
  IF lower(btrim(coalesce(NEW.related_entity_type, ''))) = 'customer'
     AND NEW.related_entity_id IS NOT NULL THEN
    SELECT 'Customer: ' || c.name
      INTO v_entity_description
      FROM public.customers AS c
     WHERE c.id = NEW.related_entity_id;
  END IF;

  IF v_entity_description IS NULL AND NEW.lead_id IS NOT NULL THEN
    SELECT 'Lead: ' || l.name
      INTO v_entity_description
      FROM public.leads AS l
     WHERE l.id = NEW.lead_id;
  END IF;

  IF v_entity_description IS NULL
     AND lower(btrim(coalesce(NEW.related_entity_type, ''))) = 'lead'
     AND NEW.related_entity_id IS NOT NULL THEN
    SELECT 'Lead: ' || l.name
      INTO v_entity_description
      FROM public.leads AS l
     WHERE l.id = NEW.related_entity_id;
  END IF;

  IF v_entity_description IS NULL
     AND lower(btrim(coalesce(NEW.related_entity_type, ''))) = 'professional'
     AND NEW.related_entity_id IS NOT NULL THEN
    SELECT 'Professional: ' || p.name
      INTO v_entity_description
      FROM public.professionals AS p
     WHERE p.id = NEW.related_entity_id;
  END IF;

  -- PR #167 Option A: this snooze block stays above the reminder-off check.
  -- Already-overdue / earlier manual reminders are silenced, while genuinely
  -- future custom reminders after the snooze target remain untouched.
  IF TG_OP = 'UPDATE'
     AND OLD.snoozed_until IS DISTINCT FROM NEW.snoozed_until
     AND NEW.snoozed_until IS NOT NULL THEN
    v_snooze_target := greatest(NEW.snoozed_until, now());

    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false
       AND is_auto_task_reminder = false
       AND greatest(
             reminder_datetime,
             coalesce(CASE WHEN is_snoozed THEN snooze_until END, reminder_datetime)
           ) <= v_snooze_target;

    IF NEW.reminder IS NOT TRUE THEN
      UPDATE public.reminders
         SET is_dismissed = true,
             updated_at = now()
       WHERE lower(entity_type) IN ('task', 'tasks')
         AND entity_id = NEW.id
         AND is_dismissed = false
         AND is_auto_task_reminder = true;
      RETURN NEW;
    END IF;

    INSERT INTO public.reminders (
      title,
      description,
      reminder_datetime,
      entity_type,
      entity_id,
      is_dismissed,
      is_snoozed,
      snooze_until,
      is_auto_task_reminder,
      created_by,
      assigned_to
    ) VALUES (
      'Snoozed task: ' || NEW.title,
      v_entity_description,
      v_snooze_target,
      'task',
      NEW.id,
      false,
      true,
      v_snooze_target,
      true,
      v_actor_name,
      v_assigned_name
    )
    ON CONFLICT (entity_id)
      WHERE (lower(entity_type) IN ('task', 'tasks')
        AND is_dismissed = false
        AND is_auto_task_reminder = true)
    DO UPDATE SET
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      reminder_datetime = EXCLUDED.reminder_datetime,
      is_snoozed = true,
      snooze_until = EXCLUDED.snooze_until,
      assigned_to = EXCLUDED.assigned_to,
      updated_at = now();

    RETURN NEW;
  END IF;

  -- Calculate the task's new effective trigger time in IST.
  IF NEW.custom_reminder_at IS NOT NULL THEN
    v_new_trigger := NEW.custom_reminder_at;
  ELSE
    v_due_ts := public.parse_ist_task_timestamp(NEW.due_date::text, NEW.due_time::text);
    IF v_due_ts IS NOT NULL THEN
      IF NEW.reminder_offset_hours IS NOT NULL AND NEW.reminder_offset_hours >= 0 THEN
        v_offset_minutes := NEW.reminder_offset_hours * 60;
      ELSIF NEW.reminder_time IS NOT NULL
        AND btrim(NEW.reminder_time::text) ~ '^\d+$' THEN
        v_offset_minutes := btrim(NEW.reminder_time::text)::integer;
      END IF;
      v_new_trigger := v_due_ts - make_interval(mins => v_offset_minutes);
    END IF;
  END IF;

  -- H2: when a changed due date/time moves the task into the future, defer
  -- only manual reminder rows that are already overdue at this moment. The
  -- effective-trigger predicate deliberately protects future snoozes.
  IF TG_OP = 'UPDATE'
     AND (
       NEW.due_date IS DISTINCT FROM OLD.due_date
       OR NEW.due_time IS DISTINCT FROM OLD.due_time
     )
     AND v_new_trigger IS NOT NULL
     AND v_new_trigger > now() THEN
    UPDATE public.reminders
       SET is_snoozed = true,
           snooze_until = greatest(coalesce(snooze_until, reminder_datetime), v_new_trigger),
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false
       AND is_auto_task_reminder = false
       AND greatest(
             reminder_datetime,
             coalesce(CASE WHEN is_snoozed THEN snooze_until END, reminder_datetime)
           ) <= now();
  END IF;

  IF NEW.reminder IS NOT TRUE THEN
    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false
       AND is_auto_task_reminder = true;
    RETURN NEW;
  END IF;

  IF v_new_trigger IS NULL THEN
    RETURN NEW;
  END IF;

  -- Preserve snooze only for a re-arm write that leaves due date/time intact.
  IF TG_OP = 'UPDATE' THEN
    v_preserve_snooze :=
      NEW.due_date IS NOT DISTINCT FROM OLD.due_date
      AND NEW.due_time IS NOT DISTINCT FROM OLD.due_time
      AND NEW.snoozed_until IS NOT NULL
      AND NEW.snoozed_until > now();
  END IF;

  IF v_preserve_snooze THEN
    v_snooze_target := greatest(NEW.snoozed_until, v_new_trigger);
  END IF;

  INSERT INTO public.reminders (
    title,
    description,
    reminder_datetime,
    entity_type,
    entity_id,
    is_dismissed,
    is_snoozed,
    snooze_until,
    is_auto_task_reminder,
    created_by,
    assigned_to
  ) VALUES (
    CASE
      WHEN v_preserve_snooze THEN 'Snoozed task: ' || NEW.title
      ELSE 'Reminder: ' || NEW.title
    END,
    v_entity_description,
    v_new_trigger,
    'task',
    NEW.id,
    false,
    v_preserve_snooze,
    CASE WHEN v_preserve_snooze THEN v_snooze_target ELSE NULL END,
    true,
    v_actor_name,
    v_assigned_name
  )
  ON CONFLICT (entity_id)
    WHERE (lower(entity_type) IN ('task', 'tasks')
      AND is_dismissed = false
      AND is_auto_task_reminder = true)
  DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    reminder_datetime = EXCLUDED.reminder_datetime,
    is_snoozed = EXCLUDED.is_snoozed,
    snooze_until = EXCLUDED.snooze_until,
    assigned_to = EXCLUDED.assigned_to,
    updated_at = now();

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.sync_task_reminders_on_task_change() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.reminders
  ALTER COLUMN created_by SET DEFAULT public.get_current_user_full_name();

-- Phase 0 confirmed zero active recurring collisions in both Production and
-- Preview, so it is safe to enforce one active child per parent/date here.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_recurring_parent_due_active
  ON public.tasks (parent_task_id, due_date)
 WHERE parent_task_id IS NOT NULL
   AND is_deleted = false
   AND lower(btrim(coalesce(status, ''))) NOT IN ('completed', 'cancelled', 'suspended');

-- Fix only the SELECT policy that compared canonical full-name columns to the
-- current user's email. Keep the other history and task_activity_log policies
-- unchanged as required by the production compatibility audit.
ALTER POLICY "Users can view snooze history via task access"
  ON public.task_snooze_history
  USING (
    EXISTS (
      SELECT 1
        FROM public.tasks AS t
       WHERE t.id = task_snooze_history.task_id
         AND (
           public.is_admin()
           OR public.is_assigned_to_me(t.assigned_to)
           OR public.is_assigned_to_me(t.created_by)
         )
    )
  );
