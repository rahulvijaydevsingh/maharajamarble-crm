-- Single-writer Postgres synchronization for task reminders.
-- Commit to Git only. Apply to Preview, verify, and obtain approval before Production.

ALTER TABLE public.reminders
  ADD COLUMN IF NOT EXISTS is_auto_task_reminder boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_reminders_open_task_entity
  ON public.reminders (LOWER(entity_type), entity_id)
  WHERE is_dismissed = false;

-- Identify legacy auto rows by their exact application-generated title,
-- task assignee, and creation time. Manual AddReminderDialog rows stay false.
UPDATE public.reminders AS r
SET
  is_auto_task_reminder = true,
  created_by = CASE
    WHEN NULLIF(BTRIM(t.assigned_to), '') IS NOT NULL
      AND POSITION('@' IN t.assigned_to) = 0
      AND t.assigned_to !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN BTRIM(t.assigned_to)
    ELSE 'System'
  END
FROM public.tasks AS t
WHERE LOWER(r.entity_type) IN ('task', 'tasks')
  AND r.entity_id = t.id
  AND r.is_auto_task_reminder = false
  AND r.assigned_to = t.assigned_to
  AND r.created_at >= t.created_at
  AND r.title IN ('Reminder: ' || t.title, 'Snoozed task: ' || t.title);

-- Parse task wall-clock values as Asia/Kolkata. Malformed/missing HH:MM
-- safely falls back to 09:00 IST; invalid dates return NULL, never raise.
CREATE OR REPLACE FUNCTION public.parse_ist_task_timestamp(
  p_due_date text,
  p_due_time text
)
RETURNS timestamptz
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_date text := NULLIF(BTRIM(COALESCE(p_due_date, '')), '');
  v_time text := NULLIF(BTRIM(COALESCE(p_due_time, '')), '');
  v_clean_time text;
BEGIN
  IF v_date IS NULL OR v_date !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN NULL;
  END IF;

  IF v_time IS NOT NULL AND v_time ~ '^(?:[01]\d|2[0-3]):[0-5]\d$' THEN
    v_clean_time := v_time || ':00';
  ELSE
    v_clean_time := '09:00:00';
  END IF;

  RETURN ((v_date || ' ' || v_clean_time)::timestamp AT TIME ZONE 'Asia/Kolkata');
EXCEPTION
  WHEN others THEN
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_task_reminders_on_task_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
  v_due_ts timestamptz;
  v_new_trigger timestamptz;
  v_snooze_target timestamptz;
  v_offset_minutes integer := 0;
  v_rows integer := 0;
  v_preserve_snooze boolean := false;
  v_should_sync boolean := false;
  v_actor_name text;
  v_assigned_name text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.reminders
       SET is_dismissed = true
     WHERE LOWER(entity_type) IN ('task', 'tasks')
       AND entity_id = OLD.id
       AND is_dismissed = false;
    RETURN OLD;
  END IF;

  v_status := LOWER(BTRIM(COALESCE(NEW.status, '')));

  -- Terminal or soft-deleted tasks dismiss every linked open reminder.
  IF NEW.is_deleted IS TRUE
     OR v_status IN ('completed', 'cancelled', 'suspended') THEN
    UPDATE public.reminders
       SET is_dismissed = true
     WHERE LOWER(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false;
    RETURN NEW;
  END IF;

  -- Only full staff names are copied into reminder attribution columns.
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

  -- Snooze takes priority over the due_date/due_time changes from snooze_task.
  -- Only auto-synced reminders are mutated in this branch.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.snoozed_until IS DISTINCT FROM NEW.snoozed_until
       AND NEW.snoozed_until IS NOT NULL THEN
      IF NEW.reminder IS NOT TRUE THEN
      UPDATE public.reminders
         SET is_dismissed = true
       WHERE LOWER(entity_type) IN ('task', 'tasks')
         AND entity_id = NEW.id
         AND is_dismissed = false
         AND is_auto_task_reminder = true;
      RETURN NEW;
    END IF;

      IF NEW.reminder IS TRUE THEN
        UPDATE public.reminders AS r
         SET is_snoozed = true,
             snooze_until = GREATEST(
               COALESCE(r.snooze_until, r.reminder_datetime, now()),
               NEW.snoozed_until
             ),
             assigned_to = v_assigned_name,
             created_by = v_actor_name
       WHERE LOWER(r.entity_type) IN ('task', 'tasks')
         AND r.entity_id = NEW.id
         AND r.is_dismissed = false
         AND r.is_auto_task_reminder = true;

      GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows = 0 THEN
          v_snooze_target := GREATEST(NEW.snoozed_until, now());
          INSERT INTO public.reminders (
            title, reminder_datetime, entity_type, entity_id, is_dismissed,
            is_snoozed, snooze_until, is_auto_task_reminder, created_by, assigned_to
          ) VALUES (
            'Snoozed task: ' || NEW.title, NEW.snoozed_until, 'task', NEW.id,
            false, true, v_snooze_target, true, v_actor_name, v_assigned_name
          );
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  -- New tasks, task restore, schedule/reminder changes, and snooze clearing.
  IF TG_OP = 'INSERT' THEN
    v_should_sync := true;
  ELSIF TG_OP = 'UPDATE' THEN
    v_should_sync :=
      NEW.due_date IS DISTINCT FROM OLD.due_date
      OR NEW.due_time IS DISTINCT FROM OLD.due_time
      OR NEW.reminder IS DISTINCT FROM OLD.reminder
      OR NEW.reminder_time IS DISTINCT FROM OLD.reminder_time
      OR NEW.reminder_offset_hours IS DISTINCT FROM OLD.reminder_offset_hours
      OR NEW.custom_reminder_at IS DISTINCT FROM OLD.custom_reminder_at
      OR NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until
      OR (OLD.is_deleted IS TRUE AND NEW.is_deleted IS FALSE);
  END IF;

  IF v_should_sync THEN
    IF NEW.reminder IS NOT TRUE THEN
      UPDATE public.reminders
         SET is_dismissed = true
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

    -- Preserve a future task snooze when snoozeTask() re-arms reminder=true.
    v_preserve_snooze :=
      NEW.snoozed_until IS NOT NULL
      AND NEW.snoozed_until > now();
    IF v_preserve_snooze THEN
      v_snooze_target := GREATEST(NEW.snoozed_until, v_new_trigger);
    END IF;

    UPDATE public.reminders AS r
       SET reminder_datetime = v_new_trigger,
           is_snoozed = v_preserve_snooze,
           snooze_until = CASE WHEN v_preserve_snooze THEN v_snooze_target ELSE NULL END,
           title = CASE
             WHEN v_preserve_snooze THEN 'Snoozed task: ' || NEW.title
             ELSE 'Reminder: ' || NEW.title
           END,
           assigned_to = v_assigned_name,
           created_by = v_actor_name
     WHERE LOWER(r.entity_type) IN ('task', 'tasks')
       AND r.entity_id = NEW.id
       AND r.is_dismissed = false
       AND r.is_auto_task_reminder = true
       AND (
         r.reminder_datetime IS DISTINCT FROM v_new_trigger
         OR r.is_snoozed IS DISTINCT FROM v_preserve_snooze
         OR r.snooze_until IS DISTINCT FROM CASE WHEN v_preserve_snooze THEN v_snooze_target ELSE NULL END
       );

    IF NOT EXISTS (
      SELECT 1
        FROM public.reminders AS existing
       WHERE LOWER(existing.entity_type) IN ('task', 'tasks')
         AND existing.entity_id = NEW.id
         AND existing.is_dismissed = false
         AND existing.is_auto_task_reminder = true
    ) THEN
      INSERT INTO public.reminders (
        title, reminder_datetime, entity_type, entity_id, is_dismissed,
        is_snoozed, snooze_until, is_auto_task_reminder, created_by, assigned_to
      ) VALUES (
        CASE
          WHEN v_preserve_snooze THEN 'Snoozed task: ' || NEW.title
          ELSE 'Reminder: ' || NEW.title
        END,
        v_new_trigger, 'task', NEW.id, false, v_preserve_snooze,
        CASE WHEN v_preserve_snooze THEN v_snooze_target ELSE NULL END,
        true, v_actor_name, v_assigned_name
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Keep the task snooze RPC responsible for task/history/activity writes only.
-- The task reminder trigger installed by this migration owns the linked reminder.
CREATE OR REPLACE FUNCTION public.snooze_task(
  p_task_id uuid,
  p_snoozed_until timestamp with time zone,
  p_due_date date,
  p_due_time text,
  p_hours_added numeric,
  p_user_id uuid,
  p_user_name text,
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
  v_original_due_date date;
  v_original_due_time text;
  v_title text;
BEGIN
  SELECT *
    INTO v_task
    FROM public.tasks
   WHERE id = p_task_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task % not found', p_task_id;
  END IF;

  v_original_due_date := v_task.due_date;
  v_original_due_time := v_task.due_time;
  v_title := COALESCE(p_task_title, v_task.title);

  INSERT INTO public.task_snooze_history (
    task_id,
    original_due_date,
    original_due_time,
    snoozed_until
  ) VALUES (
    p_task_id,
    v_original_due_date,
    v_original_due_time,
    p_snoozed_until
  );

  UPDATE public.tasks
     SET due_date = p_due_date,
         due_time = p_due_time,
         snoozed_until = p_snoozed_until,
         updated_at = now()
   WHERE id = p_task_id
   RETURNING * INTO v_task;

  INSERT INTO public.task_activity_log (
    task_id,
    event_type,
    user_id,
    user_name,
    metadata
  ) VALUES (
    p_task_id,
    'snoozed',
    p_user_id,
    COALESCE(p_user_name, 'System'),
    jsonb_build_object(
      'snoozed_until', p_snoozed_until,
      'hours_added', p_hours_added,
      'original_due_date', v_original_due_date
    )
  );

  IF p_lead_id IS NOT NULL THEN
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
      p_lead_id,
      'task_snoozed',
      'task',
      p_user_id::text,
      COALESCE(p_user_name, 'System'),
      'Task Snoozed: ' || v_title || ' — until ' || to_char(p_snoozed_until, 'DD Mon YYYY'),
      jsonb_build_object(
        'task_id', p_task_id,
        'snoozed_until', p_snoozed_until,
        'original_due_date', v_original_due_date,
        'hours_added', p_hours_added
      ),
      'task',
      p_task_id,
      false,
      false
    );
  END IF;

  -- Linked reminder synchronization is delegated to trg_sync_task_reminders_on_task_change.
  RETURN v_task;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_task_reminders_on_task_change ON public.tasks;
CREATE TRIGGER trg_sync_task_reminders_on_task_change
  AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_task_reminders_on_task_change();

-- Idempotent cleanup for task reminders whose task is terminal, deleted, or gone.
UPDATE public.reminders AS r
   SET is_dismissed = true
 WHERE LOWER(r.entity_type) IN ('task', 'tasks')
   AND r.is_dismissed = false
   AND (
     NOT EXISTS (SELECT 1 FROM public.tasks AS t WHERE t.id = r.entity_id)
     OR EXISTS (
       SELECT 1
         FROM public.tasks AS t
        WHERE t.id = r.entity_id
          AND (
            t.is_deleted IS TRUE
            OR LOWER(BTRIM(COALESCE(t.status, ''))) IN ('completed', 'cancelled', 'suspended')
          )
     )
   );
