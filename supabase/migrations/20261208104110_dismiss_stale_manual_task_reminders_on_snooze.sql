-- Forward-only migration: snoozing a task clears the stale manual reminders.
--
-- The body of public.sync_task_reminders_on_task_change() below is an EXACT
-- copy of the deployed function (supabase/migrations/20261201085056_sync_task_reminders_trigger.sql)
-- with ONE behavioural change inside the changed-snooze branch:
--
--   * v_snooze_target is computed BEFORE the "reminder is off" check, and
--   * the Option A UPDATE silences the manual (is_auto_task_reminder = false)
--     task reminders that are already overdue or scheduled no later than the
--     snooze target.
--
-- A genuine future custom reminder — scheduled strictly AFTER the snooze
-- target — is NOT touched, and the auto task reminder upsert below is
-- unchanged.
--
-- This file is committed only. It has to be applied through the Supabase
-- connector (Preview first, then Production) after the PR is reviewed.

CREATE OR REPLACE FUNCTION public.sync_task_reminders_on_task_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
  v_old_status text;
  v_due_ts timestamptz;
  v_new_trigger timestamptz;
  v_snooze_target timestamptz;
  v_offset_minutes integer := 0;
  v_preserve_snooze boolean := false;
  v_should_sync boolean := false;
  v_actor_name text;
  v_assigned_name text;
  v_entity_description text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE LOWER(entity_type) IN ('task', 'tasks')
       AND entity_id = OLD.id
       AND is_dismissed = false;
    RETURN OLD;
  END IF;

  v_status := LOWER(BTRIM(COALESCE(NEW.status, '')));

  -- Terminal and soft-deleted tasks silence every linked open reminder.
  IF NEW.is_deleted IS TRUE
     OR v_status IN ('completed', 'cancelled', 'suspended') THEN
    UPDATE public.reminders
       SET is_dismissed = true,
           updated_at = now()
     WHERE LOWER(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false;
    RETURN NEW;
  END IF;

  -- Reminder attribution columns contain staff full names or System, never IDs/emails.
  IF NULLIF(BTRIM(NEW.updated_by), '') IS NOT NULL
     AND POSITION('@' IN NEW.updated_by) = 0
     AND NEW.updated_by !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_actor_name := BTRIM(NEW.updated_by);
  ELSIF NULLIF(BTRIM(NEW.created_by), '') IS NOT NULL
     AND POSITION('@' IN NEW.created_by) = 0
     AND NEW.created_by !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_actor_name := BTRIM(NEW.created_by);
  ELSIF NULLIF(BTRIM(NEW.assigned_to), '') IS NOT NULL
     AND POSITION('@' IN NEW.assigned_to) = 0
     AND NEW.assigned_to !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_actor_name := BTRIM(NEW.assigned_to);
  ELSE
    v_actor_name := 'System';
  END IF;

  IF NULLIF(BTRIM(NEW.assigned_to), '') IS NOT NULL
     AND POSITION('@' IN NEW.assigned_to) = 0
     AND NEW.assigned_to !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_assigned_name := BTRIM(NEW.assigned_to);
  ELSE
    v_assigned_name := v_actor_name;
  END IF;

  -- Preserve context with Customer → Lead → Professional priority.
  v_entity_description := NULL;
  IF LOWER(BTRIM(COALESCE(NEW.related_entity_type, ''))) = 'customer'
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
     AND LOWER(BTRIM(COALESCE(NEW.related_entity_type, ''))) = 'lead'
     AND NEW.related_entity_id IS NOT NULL THEN
    SELECT 'Lead: ' || l.name
      INTO v_entity_description
      FROM public.leads AS l
     WHERE l.id = NEW.related_entity_id;
  END IF;

  IF v_entity_description IS NULL
     AND LOWER(BTRIM(COALESCE(NEW.related_entity_type, ''))) = 'professional'
     AND NEW.related_entity_id IS NOT NULL THEN
    SELECT 'Professional: ' || p.name
      INTO v_entity_description
      FROM public.professionals AS p
     WHERE p.id = NEW.related_entity_id;
  END IF;

  -- A snooze change is handled atomically here; a shorter replacement snooze
  -- replaces the old target rather than being extended to the prior target.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.snoozed_until IS DISTINCT FROM NEW.snoozed_until
       AND NEW.snoozed_until IS NOT NULL THEN
      v_snooze_target := GREATEST(NEW.snoozed_until, now());

      -- Option A: Silence already-overdue or earlier manual reminders on this task
      -- so snoozing clears the Bell immediately and rings one clean reminder at wake time.
      -- Genuine future custom reminders scheduled strictly AFTER v_snooze_target stay intact.
      UPDATE public.reminders
         SET is_dismissed = true,
             updated_at = now()
       WHERE LOWER(entity_type) IN ('task', 'tasks')
         AND entity_id = NEW.id
         AND is_dismissed = false
         AND is_auto_task_reminder = false
         AND GREATEST(
               reminder_datetime,
               COALESCE(CASE WHEN is_snoozed THEN snooze_until END, reminder_datetime)
             ) <= v_snooze_target;

      IF NEW.reminder IS NOT TRUE THEN
        UPDATE public.reminders
           SET is_dismissed = true,
               updated_at = now()
         WHERE LOWER(entity_type) IN ('task', 'tasks')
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
        WHERE (LOWER(entity_type) IN ('task', 'tasks')
          AND is_dismissed = false
          AND is_auto_task_reminder = true)
      DO UPDATE SET
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        reminder_datetime = EXCLUDED.reminder_datetime,
        is_snoozed = true,
        snooze_until = EXCLUDED.snooze_until,
        created_by = EXCLUDED.created_by,
        assigned_to = EXCLUDED.assigned_to,
        updated_at = now();

      RETURN NEW;
    END IF;
  END IF;

  -- The trigger runs after INSERT and UPDATE. No OLD field is evaluated on INSERT.
  IF TG_OP = 'INSERT' THEN
    v_should_sync := true;
  ELSIF TG_OP = 'UPDATE' THEN
    v_old_status := LOWER(BTRIM(COALESCE(OLD.status, '')));
    v_should_sync :=
      NEW.due_date IS DISTINCT FROM OLD.due_date
      OR NEW.due_time IS DISTINCT FROM OLD.due_time
      OR NEW.reminder IS DISTINCT FROM OLD.reminder
      OR NEW.reminder_time IS DISTINCT FROM OLD.reminder_time
      OR NEW.reminder_offset_hours IS DISTINCT FROM OLD.reminder_offset_hours
      OR NEW.custom_reminder_at IS DISTINCT FROM OLD.custom_reminder_at
      OR NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until
      OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
      OR NEW.title IS DISTINCT FROM OLD.title
      OR (OLD.is_deleted IS TRUE AND NEW.is_deleted IS FALSE)
      OR (
        v_old_status IN ('completed', 'cancelled', 'suspended')
        AND v_status NOT IN ('completed', 'cancelled', 'suspended')
      );
  END IF;

  IF v_should_sync THEN
    IF NEW.reminder IS NOT TRUE THEN
      UPDATE public.reminders
         SET is_dismissed = true,
             updated_at = now()
       WHERE LOWER(entity_type) IN ('task', 'tasks')
         AND entity_id = NEW.id
         AND is_dismissed = false
         AND is_auto_task_reminder = true;
      RETURN NEW;
    END IF;

    IF NEW.custom_reminder_at IS NOT NULL THEN
      v_new_trigger := NEW.custom_reminder_at;
    ELSE
      v_due_ts := public.parse_ist_task_timestamp(NEW.due_date::text, NEW.due_time::text);
      IF v_due_ts IS NOT NULL THEN
        IF NEW.reminder_offset_hours IS NOT NULL AND NEW.reminder_offset_hours >= 0 THEN
          v_offset_minutes := NEW.reminder_offset_hours * 60;
        ELSIF NEW.reminder_time IS NOT NULL
          AND BTRIM(NEW.reminder_time::text) ~ '^\d+$' THEN
          v_offset_minutes := BTRIM(NEW.reminder_time::text)::integer;
        END IF;
        v_new_trigger := v_due_ts - make_interval(mins => v_offset_minutes);
      END IF;
    END IF;

    IF v_new_trigger IS NULL THEN
      RETURN NEW;
    END IF;

    -- Preserve snooze only for the re-arm write that leaves the schedule unchanged.
    v_preserve_snooze := false;
    IF TG_OP = 'UPDATE' THEN
      v_preserve_snooze :=
        NEW.due_date IS NOT DISTINCT FROM OLD.due_date
        AND NEW.due_time IS NOT DISTINCT FROM OLD.due_time
        AND NEW.snoozed_until IS NOT NULL
        AND NEW.snoozed_until > now();
    END IF;

    IF v_preserve_snooze THEN
      v_snooze_target := GREATEST(NEW.snoozed_until, v_new_trigger);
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
      WHERE (LOWER(entity_type) IN ('task', 'tasks')
        AND is_dismissed = false
        AND is_auto_task_reminder = true)
    DO UPDATE SET
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      reminder_datetime = EXCLUDED.reminder_datetime,
      is_snoozed = EXCLUDED.is_snoozed,
      snooze_until = EXCLUDED.snooze_until,
      created_by = EXCLUDED.created_by,
      assigned_to = EXCLUDED.assigned_to,
      updated_at = now();
  END IF;

  RETURN NEW;
END;
$$;

-- Harden trigger function execution privileges.
-- Postgres table triggers execute without granting callers direct EXECUTE on the trigger function.
REVOKE ALL ON FUNCTION public.sync_task_reminders_on_task_change() FROM PUBLIC, anon, authenticated;
