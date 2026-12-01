-- Single-writer Postgres synchronization for task reminders.
-- Apply to Preview after the PR follow-up commits; Production remains untouched.

ALTER TABLE public.reminders
  ADD COLUMN IF NOT EXISTS is_auto_task_reminder boolean NOT NULL DEFAULT false;

-- Adopt exact legacy task-generated reminders without rewriting their audit trail.
UPDATE public.reminders AS r
SET is_auto_task_reminder = true
FROM public.tasks AS t
WHERE LOWER(r.entity_type) IN ('task', 'tasks')
  AND r.entity_id = t.id
  AND r.is_dismissed = false
  AND r.is_auto_task_reminder = false
  AND r.title IN ('Reminder: ' || t.title, 'Snoozed task: ' || t.title);

-- Keep only the newest open auto row before enforcing one row per task.
WITH ranked_open_auto AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY entity_id
      ORDER BY created_at DESC, id DESC
    ) AS row_number
  FROM public.reminders
  WHERE LOWER(entity_type) IN ('task', 'tasks')
    AND is_dismissed = false
    AND is_auto_task_reminder = true
)
UPDATE public.reminders AS r
   SET is_dismissed = true
  FROM ranked_open_auto AS ranked
 WHERE r.id = ranked.id
   AND ranked.row_number > 1;

DROP INDEX IF EXISTS public.idx_reminders_open_task_entity;
CREATE INDEX idx_reminders_open_task_entity
  ON public.reminders (entity_id)
  WHERE LOWER(entity_type) IN ('task', 'tasks')
    AND is_dismissed = false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reminders_one_open_auto_task
  ON public.reminders (entity_id)
  WHERE LOWER(entity_type) IN ('task', 'tasks')
    AND is_dismissed = false
    AND is_auto_task_reminder = true;

-- Interpret task wall-clock values as Asia/Kolkata.
-- Missing or malformed time uses 09:00; valid single-digit hours and seconds
-- are preserved, and invalid dates return NULL without raising.
CREATE OR REPLACE FUNCTION public.parse_ist_task_timestamp(
  p_due_date text,
  p_due_time text
)
RETURNS timestamptz
LANGUAGE plpgsql
IMMUTABLE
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

  IF v_time IS NOT NULL AND v_time ~ '^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$' THEN
    v_clean_time :=
      LPAD(SPLIT_PART(v_time, ':', 1), 2, '0')
      || ':' || SPLIT_PART(v_time, ':', 2)
      || ':' || COALESCE(NULLIF(SPLIT_PART(v_time, ':', 3), ''), '00');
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

      v_snooze_target := GREATEST(NEW.snoozed_until, now());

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

-- The RPC writes task/history/activity data only. The task trigger above owns
-- the reminder row in the same transaction.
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
  v_staff_name text;
BEGIN
  v_staff_name := COALESCE(NULLIF(BTRIM(p_user_name), ''), 'System');
  IF POSITION('@' IN v_staff_name) > 0
     OR v_staff_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_staff_name := 'System';
  END IF;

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
    snoozed_until,
    created_by
  ) VALUES (
    p_task_id,
    v_original_due_date,
    v_original_due_time,
    p_snoozed_until,
    v_staff_name
  );

  UPDATE public.tasks
     SET due_date = p_due_date,
         due_time = p_due_time,
         snoozed_until = p_snoozed_until,
         updated_by = v_staff_name,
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
    v_staff_name,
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
      v_staff_name,
      'Task Snoozed: ' || v_title || ' — until ' ||
        to_char(p_snoozed_until AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY'),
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

  RETURN v_task;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_task_reminders_on_task_change ON public.tasks;
CREATE TRIGGER trg_sync_task_reminders_on_task_change
  AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_task_reminders_on_task_change();

-- Keep the table free of actionable reminders for terminal, soft-deleted, or
-- missing tasks. This cleanup is safe to re-run.
UPDATE public.reminders AS r
   SET is_dismissed = true,
       updated_at = now()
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
