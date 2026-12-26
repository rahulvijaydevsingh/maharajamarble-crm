SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.task_mutation_idempotency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  client_mutation_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('complete', 'outcome_reschedule', 'cancel', 'reopen')),
  task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_mutation_idempotency_user_client_key UNIQUE (user_id, client_mutation_id)
);

CREATE INDEX IF NOT EXISTS idx_task_mutation_idempotency_created
  ON public.task_mutation_idempotency (created_at DESC);

ALTER TABLE public.task_mutation_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.task_mutation_idempotency FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.task_mutation_idempotency FROM authenticated;
GRANT SELECT ON TABLE public.task_mutation_idempotency TO authenticated;

DROP POLICY IF EXISTS task_mutation_idempotency_select_own_or_admin
  ON public.task_mutation_idempotency;
CREATE POLICY task_mutation_idempotency_select_own_or_admin
  ON public.task_mutation_idempotency
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.is_admin()));

CREATE OR REPLACE FUNCTION public.execute_task_lifecycle_action(
  p_action text,
  p_task_id uuid,
  p_client_mutation_id text DEFAULT NULL,
  p_completion_status text DEFAULT NULL,
  p_completion_outcome text DEFAULT NULL,
  p_outcome_notes text DEFAULT NULL,
  p_new_due_date date DEFAULT NULL,
  p_new_due_time text DEFAULT NULL,
  p_reschedule_reason text DEFAULT NULL,
  p_follow_up jsonb DEFAULT NULL,
  p_source text DEFAULT 'desktop',
  p_create_next_recurring boolean DEFAULT true,
  p_reschedule_reminder jsonb DEFAULT NULL,
  p_next_action_type text DEFAULT NULL,
  p_next_action_payload jsonb DEFAULT NULL,
  p_deal_ready boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_actor record;
  v_actor_name text;
  v_task public.tasks%ROWTYPE;
  v_updated_task public.tasks%ROWTYPE;
  v_key text;
  v_result jsonb;
  v_event_metadata jsonb;
  v_task_event_type text;
  v_activity_type text;
  v_activity_title text;
  v_staff_action text;
  v_child_task_id uuid;
  v_child_kind text;
  v_child_due_date date;
  v_next_due_date date;
  v_recurrence_base_date date;
  v_ist_today date;
  v_interval integer;
  v_base_weekday integer;
  v_selected_weekday integer;
  v_first_weekday integer;
  v_month_start date;
  v_month_end date;
  v_day_of_month integer;
  v_assignee_request text;
  v_assignee text;
  v_linked_lead_id uuid;
  v_reminder_offset integer;
  v_custom_reminder_raw text;
  v_custom_reminder_at timestamptz;
  v_recurrence_interval integer;
  v_recurrence_day_of_month integer;
  v_recurrence_end_date date;
  v_recurrence_occurrences_limit integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_action IS NULL
     OR p_action NOT IN ('complete', 'outcome_reschedule', 'cancel', 'reopen') THEN
    RAISE EXCEPTION 'Unsupported task lifecycle action' USING ERRCODE = '22023';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('desktop', 'mobile', 'outbox') THEN
    RAISE EXCEPTION 'Unsupported task lifecycle source' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.get_authenticated_active_actor()
   LIMIT 1;

  IF NOT FOUND
     OR NOT public.is_working_staff_role(v_actor.role)
     OR NULLIF(btrim(v_actor.full_name), '') IS NULL
     OR position('@' IN btrim(v_actor.full_name)) > 0
     OR btrim(v_actor.full_name) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(btrim(v_actor.full_name)) IN ('system', 'staff', 'unknown', '__unassigned__', 'automation') THEN
    RAISE EXCEPTION 'An active working-staff profile with a canonical full name is required'
      USING ERRCODE = '42501';
  END IF;

  v_actor_name := btrim(v_actor.full_name);
  v_key := NULLIF(btrim(p_client_mutation_id), '');

  IF v_key IS NOT NULL AND length(v_key) > 255 THEN
    RAISE EXCEPTION 'client_mutation_id exceeds 255 characters' USING ERRCODE = '22023';
  END IF;

  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext(v_uid::text || ':' || v_key));

    SELECT result_payload
      INTO v_result
      FROM public.task_mutation_idempotency
     WHERE user_id = v_uid
       AND client_mutation_id = v_key;

    IF FOUND THEN
      RETURN v_result || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  SELECT *
    INTO v_task
    FROM public.tasks
   WHERE id = p_task_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_task.is_deleted IS TRUE OR v_task.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Deleted tasks cannot be changed' USING ERRCODE = '22023';
  END IF;

  -- Exact live public.tasks UPDATE policy: admin, assigned staff member, or creator.
  IF NOT (
    public.is_admin()
    OR public.is_assigned_to_me(v_task.assigned_to)
    OR public.is_assigned_to_me(v_task.created_by)
  ) THEN
    RAISE EXCEPTION 'Forbidden to change this task' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'complete'
     AND lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Task is already closed' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'outcome_reschedule' AND p_new_due_date IS NULL THEN
    RAISE EXCEPTION 'new_due_date is required for outcome_reschedule' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'complete' AND p_follow_up IS NOT NULL
     AND jsonb_typeof(p_follow_up) <> 'object' THEN
    RAISE EXCEPTION 'follow_up must be a JSON object' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'complete' THEN
    UPDATE public.tasks
       SET status = 'Completed',
           completed_at = COALESCE(v_task.completed_at, now()),
           closed_at = COALESCE(v_task.closed_at, now()),
           closed_by = COALESCE(v_task.closed_by, v_uid),
           snoozed_until = NULL,
           completion_status = COALESCE(p_completion_status, v_task.completion_status),
           completion_outcome = COALESCE(p_completion_outcome, v_task.completion_outcome),
           completion_notes = COALESCE(p_outcome_notes, v_task.completion_notes),
           next_action_type = COALESCE(NULLIF(btrim(p_next_action_type), ''), v_task.next_action_type),
           next_action_payload = COALESCE(p_next_action_payload, v_task.next_action_payload),
           deal_ready = CASE WHEN p_deal_ready IS TRUE THEN true ELSE v_task.deal_ready END,
           deal_ready_at = CASE
             WHEN p_deal_ready IS TRUE THEN COALESCE(v_task.deal_ready_at, now())
             ELSE v_task.deal_ready_at
           END,
           last_attempt_at = now(),
           attempt_count = COALESCE(v_task.attempt_count, 0)
             + CASE
                 WHEN p_completion_outcome IS NOT NULL OR p_completion_status IS NOT NULL
                   THEN 1
                 ELSE 0
               END,
           updated_by = v_actor_name
     WHERE id = v_task.id
     RETURNING * INTO v_updated_task;

    IF p_follow_up IS NOT NULL THEN
      BEGIN
        v_child_due_date := NULLIF(btrim(p_follow_up->>'due_date'), '')::date;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'follow_up.due_date must be a valid date' USING ERRCODE = '22023';
      END;

      IF v_child_due_date IS NULL THEN
        RAISE EXCEPTION 'follow_up.due_date is required' USING ERRCODE = '22023';
      END IF;

      IF NULLIF(btrim(p_follow_up->>'title'), '') IS NULL THEN
        RAISE EXCEPTION 'follow_up.title is required' USING ERRCODE = '22023';
      END IF;

      v_reminder_offset := NULL;
      IF jsonb_typeof(p_follow_up->'reminder_offset_hours') = 'number' THEN
        BEGIN
          v_reminder_offset := (p_follow_up->>'reminder_offset_hours')::integer;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.reminder_offset_hours must be an integer' USING ERRCODE = '22023';
        END;
      END IF;

      v_custom_reminder_at := NULL;
      v_custom_reminder_raw := NULLIF(btrim(p_follow_up->>'custom_reminder_at'), '');
      IF v_custom_reminder_raw IS NOT NULL THEN
        BEGIN
          IF v_custom_reminder_raw ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
            v_custom_reminder_at := v_custom_reminder_raw::timestamptz;
          ELSE
            v_custom_reminder_at := (v_custom_reminder_raw::timestamp AT TIME ZONE 'Asia/Kolkata');
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.custom_reminder_at must be a valid timestamp' USING ERRCODE = '22023';
        END;
      END IF;

      v_recurrence_interval := 1;
      IF jsonb_typeof(p_follow_up->'recurrence_interval') = 'number' THEN
        BEGIN
          v_recurrence_interval := GREATEST((p_follow_up->>'recurrence_interval')::integer, 1);
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.recurrence_interval must be an integer' USING ERRCODE = '22023';
        END;
      END IF;

      v_recurrence_day_of_month := NULL;
      IF jsonb_typeof(p_follow_up->'recurrence_day_of_month') = 'number' THEN
        BEGIN
          v_recurrence_day_of_month := (p_follow_up->>'recurrence_day_of_month')::integer;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.recurrence_day_of_month must be an integer' USING ERRCODE = '22023';
        END;
      END IF;

      v_recurrence_end_date := NULL;
      IF NULLIF(btrim(p_follow_up->>'recurrence_end_date'), '') IS NOT NULL THEN
        BEGIN
          v_recurrence_end_date := btrim(p_follow_up->>'recurrence_end_date')::date;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.recurrence_end_date must be a valid date' USING ERRCODE = '22023';
        END;
      END IF;

      v_recurrence_occurrences_limit := NULL;
      IF jsonb_typeof(p_follow_up->'recurrence_occurrences_limit') = 'number' THEN
        BEGIN
          v_recurrence_occurrences_limit := (p_follow_up->>'recurrence_occurrences_limit')::integer;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'follow_up.recurrence_occurrences_limit must be an integer' USING ERRCODE = '22023';
        END;
      END IF;

      v_assignee_request := COALESCE(
        NULLIF(btrim(p_follow_up->>'assigned_to'), ''),
        NULLIF(btrim(v_task.assigned_to), ''),
        v_actor_name
      );

      SELECT btrim(p.full_name)
        INTO v_assignee
        FROM public.profiles AS p
       WHERE p.is_active IS TRUE
         AND NULLIF(btrim(p.full_name), '') IS NOT NULL
         AND position('@' IN btrim(p.full_name)) = 0
         AND btrim(p.full_name) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         AND lower(btrim(p.full_name)) NOT IN ('system', 'staff', 'unknown', '__unassigned__', 'automation')
         AND (
           lower(btrim(p.full_name)) = lower(v_assignee_request)
           OR lower(COALESCE(btrim(p.email), '')) = lower(v_assignee_request)
         )
       ORDER BY p.id
       LIMIT 1;

      v_assignee := COALESCE(v_assignee, v_actor_name);

      INSERT INTO public.tasks (
        title, description, type, priority, status, assigned_to,
        due_date, due_time, lead_id, related_entity_type, related_entity_id,
        reminder, reminder_time, reminder_offset_hours, custom_reminder_at,
        created_by, updated_by, is_starred, is_recurring, recurrence_frequency,
        recurrence_interval, recurrence_days_of_week, recurrence_day_of_month,
        recurrence_month, recurrence_reset_from_completion, recurrence_end_type,
        recurrence_end_date, recurrence_occurrences_limit, recurrence_occurrences_count,
        parent_task_id, original_due_date
      ) VALUES (
        btrim(p_follow_up->>'title'),
        NULLIF(p_follow_up->>'description', ''),
        COALESCE(NULLIF(btrim(p_follow_up->>'type'), ''), v_task.type, 'Follow-up Call'),
        COALESCE(NULLIF(btrim(p_follow_up->>'priority'), ''), v_task.priority, 'Medium'),
        'Pending',
        v_assignee,
        v_child_due_date,
        NULLIF(btrim(p_follow_up->>'due_time'), ''),
        v_task.lead_id,
        v_task.related_entity_type,
        v_task.related_entity_id,
        CASE
          WHEN jsonb_typeof(p_follow_up->'reminder') = 'boolean'
            THEN (p_follow_up->'reminder')::boolean
          ELSE false
        END,
        NULLIF(btrim(p_follow_up->>'reminder_time'), ''),
        v_reminder_offset,
        v_custom_reminder_at,
        v_actor_name,
        v_actor_name,
        CASE
          WHEN jsonb_typeof(p_follow_up->'is_starred') = 'boolean'
            THEN (p_follow_up->'is_starred')::boolean
          ELSE COALESCE(v_task.is_starred, false)
        END,
        CASE
          WHEN jsonb_typeof(p_follow_up->'is_recurring') = 'boolean'
            THEN (p_follow_up->'is_recurring')::boolean
          ELSE false
        END,
        CASE WHEN jsonb_typeof(p_follow_up->'is_recurring') = 'boolean'
                    AND (p_follow_up->'is_recurring')::boolean
          THEN NULLIF(btrim(p_follow_up->>'recurrence_frequency'), '')
          ELSE NULL
        END,
        v_recurrence_interval,
        CASE WHEN jsonb_typeof(p_follow_up->'recurrence_days_of_week') = 'array'
          THEN ARRAY(SELECT jsonb_array_elements_text(p_follow_up->'recurrence_days_of_week'))
          ELSE NULL
        END,
        v_recurrence_day_of_month,
        NULL,
        CASE WHEN jsonb_typeof(p_follow_up->'recurrence_reset_from_completion') = 'boolean'
          THEN (p_follow_up->'recurrence_reset_from_completion')::boolean
          ELSE false
        END,
        COALESCE(NULLIF(btrim(p_follow_up->>'recurrence_end_type'), ''), 'never'),
        v_recurrence_end_date,
        v_recurrence_occurrences_limit,
        0,
        v_task.id,
        v_child_due_date
      )
      RETURNING id INTO v_child_task_id;

      v_child_kind := 'follow_up';
      -- D1A: an explicit follow-up is the only child; do not create a recurring rollover.
    ELSIF COALESCE(p_create_next_recurring, true)
       AND v_task.is_recurring IS TRUE
       AND NULLIF(btrim(v_task.recurrence_frequency), '') IS NOT NULL THEN
      v_ist_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;
      v_recurrence_base_date := CASE
        WHEN COALESCE(v_task.recurrence_reset_from_completion, false) IS TRUE
          THEN v_ist_today
        ELSE v_task.due_date
      END;
      v_interval := GREATEST(COALESCE(v_task.recurrence_interval, 1), 1);

      IF lower(COALESCE(v_task.recurrence_frequency, 'daily')) = 'weekly' THEN
        v_base_weekday := extract(isodow FROM v_recurrence_base_date)::integer;
        v_selected_weekday := NULL;
        v_first_weekday := NULL;

        IF COALESCE(array_length(v_task.recurrence_days_of_week, 1), 0) > 0 THEN
          SELECT
            min(weekday.day_number) FILTER (WHERE weekday.day_number > v_base_weekday),
            min(weekday.day_number)
          INTO v_selected_weekday, v_first_weekday
          FROM (
            SELECT CASE lower(btrim(day_name))
              WHEN 'monday' THEN 1 WHEN 'mon' THEN 1 WHEN '1' THEN 1
              WHEN 'tuesday' THEN 2 WHEN 'tue' THEN 2 WHEN 'tues' THEN 2 WHEN '2' THEN 2
              WHEN 'wednesday' THEN 3 WHEN 'wed' THEN 3 WHEN '3' THEN 3
              WHEN 'thursday' THEN 4 WHEN 'thu' THEN 4 WHEN 'thur' THEN 4 WHEN 'thurs' THEN 4 WHEN '4' THEN 4
              WHEN 'friday' THEN 5 WHEN 'fri' THEN 5 WHEN '5' THEN 5
              WHEN 'saturday' THEN 6 WHEN 'sat' THEN 6 WHEN '6' THEN 6
              WHEN 'sunday' THEN 7 WHEN 'sun' THEN 7 WHEN '0' THEN 7 WHEN '7' THEN 7
              ELSE NULL
            END AS day_number
            FROM unnest(v_task.recurrence_days_of_week) AS selected(day_name)
          ) AS weekday
          WHERE weekday.day_number IS NOT NULL;
        END IF;

        IF v_selected_weekday IS NOT NULL THEN
          v_next_due_date := v_recurrence_base_date + (v_selected_weekday - v_base_weekday);
        ELSIF v_first_weekday IS NOT NULL THEN
          v_next_due_date := date_trunc('week', v_recurrence_base_date)::date
            + (v_interval * 7) + (v_first_weekday - 1);
        ELSE
          v_next_due_date := v_recurrence_base_date + (v_interval * 7);
        END IF;
      ELSIF lower(COALESCE(v_task.recurrence_frequency, 'daily')) = 'monthly' THEN
        v_month_start := date_trunc(
          'month',
          v_recurrence_base_date + make_interval(months => v_interval)
        )::date;
        v_month_end := (v_month_start + interval '1 month - 1 day')::date;
        v_day_of_month := LEAST(
          GREATEST(COALESCE(
            v_task.recurrence_day_of_month,
            extract(day FROM v_recurrence_base_date)::integer
          ), 1),
          extract(day FROM v_month_end)::integer
        );
        v_next_due_date := v_month_start + (v_day_of_month - 1);
      ELSE
        v_next_due_date := CASE lower(COALESCE(v_task.recurrence_frequency, 'daily'))
          WHEN 'daily' THEN v_recurrence_base_date + v_interval
          WHEN 'yearly' THEN (v_recurrence_base_date + make_interval(years => v_interval))::date
          ELSE v_recurrence_base_date
        END;
      END IF;

      IF v_task.recurrence_end_type = 'after_occurrences'
         AND v_task.recurrence_occurrences_limit IS NOT NULL
         AND COALESCE(v_task.recurrence_occurrences_count, 0) + 1 >= v_task.recurrence_occurrences_limit THEN
        v_next_due_date := NULL;
      END IF;

      IF v_task.recurrence_end_type = 'on_date'
         AND v_task.recurrence_end_date IS NOT NULL
         AND (
           v_ist_today >= v_task.recurrence_end_date
           OR v_next_due_date > v_task.recurrence_end_date
         ) THEN
        v_next_due_date := NULL;
      END IF;

      IF v_next_due_date IS NOT NULL THEN
        v_assignee_request := COALESCE(NULLIF(btrim(v_task.assigned_to), ''), v_actor_name);

        SELECT btrim(p.full_name)
          INTO v_assignee
          FROM public.profiles AS p
         WHERE p.is_active IS TRUE
           AND NULLIF(btrim(p.full_name), '') IS NOT NULL
           AND position('@' IN btrim(p.full_name)) = 0
           AND btrim(p.full_name) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           AND lower(btrim(p.full_name)) NOT IN ('system', 'staff', 'unknown', '__unassigned__', 'automation')
           AND (
             lower(btrim(p.full_name)) = lower(v_assignee_request)
             OR lower(COALESCE(btrim(p.email), '')) = lower(v_assignee_request)
           )
         ORDER BY p.id
         LIMIT 1;

        v_assignee := COALESCE(v_assignee, v_actor_name);

        BEGIN
          INSERT INTO public.tasks (
            title, description, type, priority, status, assigned_to,
            due_date, due_time, lead_id, related_entity_type, related_entity_id,
            reminder, reminder_time, reminder_offset_hours, custom_reminder_at,
            created_by, updated_by, is_starred, is_recurring, recurrence_frequency,
            recurrence_interval, recurrence_days_of_week, recurrence_day_of_month,
            recurrence_month, recurrence_reset_from_completion, recurrence_end_type,
            recurrence_end_date, recurrence_occurrences_limit, recurrence_occurrences_count,
            parent_task_id, original_due_date
          ) VALUES (
            v_task.title,
            v_task.description,
            v_task.type,
            v_task.priority,
            'Pending',
            v_assignee,
            v_next_due_date,
            v_task.due_time,
            v_task.lead_id,
            v_task.related_entity_type,
            v_task.related_entity_id,
            COALESCE(v_task.reminder, false),
            v_task.reminder_time,
            v_task.reminder_offset_hours,
            NULL,
            v_actor_name,
            v_actor_name,
            COALESCE(v_task.is_starred, false),
            true,
            v_task.recurrence_frequency,
            v_interval,
            v_task.recurrence_days_of_week,
            v_task.recurrence_day_of_month,
            v_task.recurrence_month,
            COALESCE(v_task.recurrence_reset_from_completion, false),
            COALESCE(v_task.recurrence_end_type, 'never'),
            v_task.recurrence_end_date,
            v_task.recurrence_occurrences_limit,
            COALESCE(v_task.recurrence_occurrences_count, 0) + 1,
            COALESCE(v_task.parent_task_id, v_task.id),
            COALESCE(v_task.original_due_date, v_task.due_date)
          )
          RETURNING id INTO v_child_task_id;
          v_child_kind := 'recurring';
        EXCEPTION WHEN unique_violation THEN
          SELECT t.id
            INTO v_child_task_id
            FROM public.tasks AS t
           WHERE t.parent_task_id = COALESCE(v_task.parent_task_id, v_task.id)
             AND t.due_date = v_next_due_date
             AND t.is_deleted IS FALSE
             AND lower(btrim(COALESCE(t.status, ''))) NOT IN ('completed', 'cancelled', 'suspended')
           ORDER BY t.created_at DESC
           LIMIT 1;
          v_child_kind := 'recurring_existing';
        END;
      END IF;
    END IF;

  ELSIF p_action = 'outcome_reschedule' THEN
    v_reminder_offset := NULL;
    v_custom_reminder_at := NULL;
    IF p_reschedule_reminder IS NOT NULL THEN
      IF jsonb_typeof(p_reschedule_reminder) <> 'object' THEN
        RAISE EXCEPTION 'reschedule_reminder must be a JSON object' USING ERRCODE = '22023';
      END IF;

      IF jsonb_typeof(p_reschedule_reminder->'reminder_offset_hours') = 'number' THEN
        BEGIN
          v_reminder_offset := (p_reschedule_reminder->>'reminder_offset_hours')::integer;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'reschedule_reminder.reminder_offset_hours must be an integer' USING ERRCODE = '22023';
        END;
      END IF;

      v_custom_reminder_raw := NULLIF(btrim(p_reschedule_reminder->>'custom_reminder_at'), '');
      IF v_custom_reminder_raw IS NOT NULL THEN
        BEGIN
          IF v_custom_reminder_raw ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
            v_custom_reminder_at := v_custom_reminder_raw::timestamptz;
          ELSE
            v_custom_reminder_at := (v_custom_reminder_raw::timestamp AT TIME ZONE 'Asia/Kolkata');
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RAISE EXCEPTION 'reschedule_reminder.custom_reminder_at must be a valid timestamp' USING ERRCODE = '22023';
        END;
      END IF;
    END IF;

    UPDATE public.tasks
       SET due_date = p_new_due_date,
           due_time = COALESCE(NULLIF(btrim(p_new_due_time), ''), v_task.due_time),
           snoozed_until = NULL,
           reminder = CASE
             WHEN p_reschedule_reminder IS NOT NULL
                  AND jsonb_typeof(p_reschedule_reminder->'reminder') = 'boolean'
               THEN (p_reschedule_reminder->'reminder')::boolean
             ELSE v_task.reminder
           END,
           reminder_time = CASE
             WHEN p_reschedule_reminder IS NOT NULL
               THEN COALESCE(NULLIF(btrim(p_reschedule_reminder->>'reminder_time'), ''), v_task.reminder_time)
             ELSE v_task.reminder_time
           END,
           reminder_offset_hours = CASE
             WHEN p_reschedule_reminder IS NOT NULL THEN v_reminder_offset
             ELSE v_task.reminder_offset_hours
           END,
           custom_reminder_at = v_custom_reminder_at,
           next_action_type = COALESCE(NULLIF(btrim(p_next_action_type), ''), v_task.next_action_type),
           next_action_payload = COALESCE(p_next_action_payload, v_task.next_action_payload),
           completion_status = COALESCE(p_completion_status, v_task.completion_status),
           completion_outcome = COALESCE(p_completion_outcome, v_task.completion_outcome),
           completion_notes = COALESCE(p_outcome_notes, v_task.completion_notes),
           last_attempt_at = now(),
           attempt_count = COALESCE(v_task.attempt_count, 0) + 1,
           reschedule_count = COALESCE(v_task.reschedule_count, 0) + 1,
           reschedule_reason = COALESCE(p_reschedule_reason, v_task.reschedule_reason),
           status = CASE
             WHEN lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'overdue', 'cancelled')
               THEN 'Pending'
             ELSE v_task.status
           END,
           completed_at = CASE
             WHEN lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'overdue', 'cancelled')
               THEN NULL
             ELSE v_task.completed_at
           END,
           updated_by = v_actor_name
     WHERE id = v_task.id
     RETURNING * INTO v_updated_task;

  ELSIF p_action = 'cancel' THEN
    UPDATE public.tasks
       SET status = 'Cancelled',
           completed_at = NULL,
           snoozed_until = NULL,
           completion_status = COALESCE(p_completion_status, v_task.completion_status),
           completion_outcome = COALESCE(p_completion_outcome, v_task.completion_outcome),
           completion_notes = COALESCE(p_outcome_notes, v_task.completion_notes),
           last_attempt_at = CASE
             WHEN p_completion_status IS NOT NULL OR p_completion_outcome IS NOT NULL
               THEN now()
             ELSE v_task.last_attempt_at
           END,
           attempt_count = COALESCE(v_task.attempt_count, 0)
             + CASE
                 WHEN p_completion_status IS NOT NULL OR p_completion_outcome IS NOT NULL THEN 1
                 ELSE 0
               END,
           updated_by = v_actor_name
     WHERE id = v_task.id
     RETURNING * INTO v_updated_task;

  ELSIF p_action = 'reopen' THEN
    UPDATE public.tasks
       SET status = 'Pending',
           completed_at = NULL,
           snoozed_until = NULL,
           updated_by = v_actor_name
     WHERE id = v_task.id
     RETURNING * INTO v_updated_task;
  END IF;

  IF p_action IN ('complete', 'outcome_reschedule') THEN
    v_linked_lead_id := COALESCE(
      v_task.lead_id,
      CASE
        WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads')
          THEN v_task.related_entity_id
        ELSE NULL
      END
    );

    IF v_linked_lead_id IS NOT NULL THEN
      UPDATE public.leads
         SET status = 'in-progress'
       WHERE id = v_linked_lead_id
         AND deleted_at IS NULL
         AND lower(btrim(COALESCE(status, ''))) = 'new';
    END IF;
  END IF;

  v_event_metadata := jsonb_build_object(
    'action', p_action,
    'source', p_source,
    'task_id', v_task.id,
    'client_mutation_id', v_key,
    'completion_status', p_completion_status,
    'completion_outcome', p_completion_outcome,
    'outcome_notes', p_outcome_notes,
    'new_due_date', p_new_due_date,
    'new_due_time', p_new_due_time,
    'reschedule_reason', p_reschedule_reason,
    'child_task_id', v_child_task_id,
    'child_task_kind', v_child_kind
  );

  v_task_event_type := CASE p_action
    WHEN 'complete' THEN 'closed'
    WHEN 'outcome_reschedule' THEN 'rescheduled'
    WHEN 'cancel' THEN 'cancelled'
    WHEN 'reopen' THEN 'reopened'
  END;
  v_activity_type := CASE p_action
    WHEN 'complete' THEN 'task_completed'
    WHEN 'outcome_reschedule' THEN 'task_rescheduled'
    WHEN 'cancel' THEN 'task_cancelled'
    WHEN 'reopen' THEN 'task_reopened'
  END;
  v_activity_title := CASE p_action
    WHEN 'complete' THEN 'Task completed: ' || v_task.title
    WHEN 'outcome_reschedule' THEN 'Task rescheduled: ' || v_task.title
    WHEN 'cancel' THEN 'Task cancelled: ' || v_task.title
    WHEN 'reopen' THEN 'Task reopened: ' || v_task.title
  END;
  v_staff_action := CASE p_action
    WHEN 'complete' THEN 'task_completed'
    WHEN 'outcome_reschedule' THEN 'task_rescheduled'
    WHEN 'cancel' THEN 'task_cancelled'
    WHEN 'reopen' THEN 'task_reopened'
  END;

  INSERT INTO public.task_activity_log (
    task_id, event_type, user_id, user_name, metadata, notes
  ) VALUES (
    v_task.id, v_task_event_type, v_uid, v_actor_name,
    v_event_metadata, NULLIF(btrim(p_outcome_notes), '')
  );

  IF p_action IN ('complete', 'outcome_reschedule', 'cancel')
     AND (p_completion_status IS NOT NULL OR p_completion_outcome IS NOT NULL OR p_outcome_notes IS NOT NULL) THEN
    INSERT INTO public.task_activity_log (
      task_id, event_type, user_id, user_name, metadata, notes
    ) VALUES (
      v_task.id, 'outcome_recorded', v_uid, v_actor_name,
      v_event_metadata, NULLIF(btrim(p_outcome_notes), '')
    );
  END IF;

  IF v_child_task_id IS NOT NULL AND v_child_kind = 'follow_up' THEN
    INSERT INTO public.task_activity_log (
      task_id, event_type, user_id, user_name, metadata
    ) VALUES (
      v_task.id, 'follow_up_created', v_uid, v_actor_name, v_event_metadata
    );
  END IF;

  -- activity_log is written in the same transaction as the task and its audit trail.
  IF v_task.lead_id IS NOT NULL
     OR lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads', 'customer', 'customers', 'professional', 'professionals') THEN
    INSERT INTO public.activity_log (
      lead_id, customer_id, activity_type, activity_category, user_id, user_name,
      activity_timestamp, title, description, metadata, is_manual, is_editable,
      related_entity_type, related_entity_id
    ) VALUES (
      COALESCE(v_task.lead_id,
        CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads')
          THEN v_task.related_entity_id ELSE NULL END),
      CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('customer', 'customers')
        THEN v_task.related_entity_id ELSE NULL END,
      v_activity_type, 'task', v_uid::text, v_actor_name, now(), v_activity_title,
      NULLIF(btrim(p_outcome_notes), ''), v_event_metadata, false, false,
      v_task.related_entity_type, v_task.related_entity_id
    );

    IF p_action IN ('complete', 'cancel')
       AND (p_completion_status IS NOT NULL OR p_completion_outcome IS NOT NULL) THEN
      INSERT INTO public.activity_log (
        lead_id, customer_id, activity_type, activity_category, user_id, user_name,
        activity_timestamp, title, description, metadata, is_manual, is_editable,
        related_entity_type, related_entity_id
      ) VALUES (
        COALESCE(v_task.lead_id,
          CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads')
            THEN v_task.related_entity_id ELSE NULL END),
        CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('customer', 'customers')
          THEN v_task.related_entity_id ELSE NULL END,
        'task_outcome_recorded', 'task', v_uid::text, v_actor_name, now(),
        'Task outcome recorded: ' || v_task.title, NULLIF(btrim(p_outcome_notes), ''),
        v_event_metadata, false, false, v_task.related_entity_type, v_task.related_entity_id
      );
    END IF;

    IF v_child_task_id IS NOT NULL AND v_child_kind = 'follow_up' THEN
      INSERT INTO public.activity_log (
        lead_id, customer_id, activity_type, activity_category, user_id, user_name,
        activity_timestamp, title, description, metadata, is_manual, is_editable,
        related_entity_type, related_entity_id
      ) VALUES (
        COALESCE(v_task.lead_id,
          CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads')
            THEN v_task.related_entity_id ELSE NULL END),
        CASE WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('customer', 'customers')
          THEN v_task.related_entity_id ELSE NULL END,
        'task_follow_up_created', 'task', v_uid::text, v_actor_name, now(),
        'Follow-up task created: ' || (p_follow_up->>'title'), NULL,
        v_event_metadata, false, false, v_task.related_entity_type, v_task.related_entity_id
      );
    END IF;
  END IF;

  INSERT INTO public.staff_activity_log (
    user_id, user_email, action_type, action_description, entity_type, entity_id, metadata
  ) VALUES (
    v_uid, COALESCE(NULLIF(btrim(v_actor.email), ''), v_actor_name),
    v_staff_action, v_activity_title, 'task', v_task.id, v_event_metadata
  );

  v_result := jsonb_build_object(
    'ok', true,
    'action', p_action,
    'task', to_jsonb(v_updated_task),
    'child_task_id', v_child_task_id,
    'child_task_kind', v_child_kind,
    'idempotent_replay', false
  );

  IF v_key IS NOT NULL THEN
    INSERT INTO public.task_mutation_idempotency (
      user_id, client_mutation_id, action, task_id, result_payload
    ) VALUES (
      v_uid, v_key, p_action, v_task.id, v_result
    );
  END IF;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.execute_task_lifecycle_action(
  text, uuid, text, text, text, text, date, text, text, jsonb, text, boolean, jsonb, text, jsonb, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_task_lifecycle_action(
  text, uuid, text, text, text, text, date, text, text, jsonb, text, boolean, jsonb, text, jsonb, boolean
) TO authenticated, service_role;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS last_follow_up_type text;

ALTER TABLE public.professionals
  ADD COLUMN IF NOT EXISTS last_follow_up_type text;

DO $entity_constraints$
BEGIN
  ALTER TABLE public.customers
    DROP CONSTRAINT IF EXISTS customers_last_follow_up_type_check;
  ALTER TABLE public.customers
    ADD CONSTRAINT customers_last_follow_up_type_check
    CHECK (last_follow_up_type IS NULL OR last_follow_up_type IN ('activity', 'outcome', 'completed', 'rescheduled', 'snoozed'));

  ALTER TABLE public.professionals
    DROP CONSTRAINT IF EXISTS professionals_last_follow_up_type_check;
  ALTER TABLE public.professionals
    ADD CONSTRAINT professionals_last_follow_up_type_check
    CHECK (last_follow_up_type IS NULL OR last_follow_up_type IN ('activity', 'outcome', 'completed', 'rescheduled', 'snoozed'));
END;
$entity_constraints$;

CREATE OR REPLACE FUNCTION public.recalculate_customer_follow_up(
  p_customer_id uuid,
  p_sync_next boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_latest_ts timestamptz;
  v_latest_type text;
  v_next_ts timestamptz;
  v_previous_setting text;
BEGIN
  IF p_customer_id IS NULL THEN
    RETURN;
  END IF;

  v_previous_setting := current_setting('app.recalculating_entity_follow_up', true);
  PERFORM set_config('app.recalculating_entity_follow_up', 'on', true);

  SELECT event_ts, event_type
    INTO v_latest_ts, v_latest_type
  FROM (
    SELECT al.activity_timestamp AS event_ts, 'activity'::text AS event_type, 3 AS priority
      FROM public.activity_log AS al
     WHERE (al.customer_id = p_customer_id OR
            (lower(COALESCE(al.related_entity_type, '')) IN ('customer', 'customers') AND al.related_entity_id = p_customer_id))
       AND (
         (al.is_manual IS TRUE AND lower(al.activity_type) IN (
           'phone_call', 'meeting', 'site_visit', 'showroom_visit', 'email_sent',
           'whatsapp', 'message', 'call', 'whatsapp_sent', 'follow_up_completed'
         ))
         OR (lower(al.activity_type) IN ('phone_call', 'call') AND (
           (al.metadata ? 'outcome' AND NULLIF(btrim(COALESCE(al.metadata->>'outcome', '')), '') IS NOT NULL)
           OR (al.metadata ? 'client_mutation_id' AND NULLIF(btrim(COALESCE(al.metadata->>'client_mutation_id', '')), '') IS NOT NULL)
         ))
       )
    UNION ALL
    SELECT al.activity_timestamp, 'outcome'::text, 4
      FROM public.activity_log AS al
     WHERE (al.customer_id = p_customer_id OR
            (lower(COALESCE(al.related_entity_type, '')) IN ('customer', 'customers') AND al.related_entity_id = p_customer_id))
       AND lower(al.activity_type) IN ('task_outcome_recorded', 'task_completed', 'task_rescheduled')
    UNION ALL
    SELECT al.activity_timestamp, 'snoozed'::text, 2
      FROM public.activity_log AS al
     WHERE (al.customer_id = p_customer_id OR
            (lower(COALESCE(al.related_entity_type, '')) IN ('customer', 'customers') AND al.related_entity_id = p_customer_id))
       AND lower(al.activity_type) = 'task_snoozed'
    UNION ALL
    SELECT t.completed_at, 'outcome'::text, 5
      FROM public.tasks AS t
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND lower(COALESCE(t.status, '')) = 'completed'
       AND t.completed_at IS NOT NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('customer', 'customers')
       AND t.related_entity_id = p_customer_id
    UNION ALL
    SELECT t.last_attempt_at, 'outcome'::text, 4
      FROM public.tasks AS t
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND t.last_attempt_at IS NOT NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('customer', 'customers')
       AND t.related_entity_id = p_customer_id
    UNION ALL
    SELECT tsh.created_at, 'snoozed'::text, 2
      FROM public.task_snooze_history AS tsh
      JOIN public.tasks AS t ON t.id = tsh.task_id
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('customer', 'customers')
       AND t.related_entity_id = p_customer_id
  ) AS follow_up_events
  WHERE event_ts IS NOT NULL
  ORDER BY event_ts DESC, priority DESC
  LIMIT 1;

  IF p_sync_next IS TRUE THEN
    SELECT min(t.due_date)::timestamp AT TIME ZONE 'UTC'
      INTO v_next_ts
      FROM public.tasks AS t
     WHERE lower(COALESCE(t.related_entity_type, '')) IN ('customer', 'customers')
       AND t.related_entity_id = p_customer_id
       AND t.is_deleted IS FALSE
       AND t.deleted_at IS NULL
       AND lower(COALESCE(t.status, '')) NOT IN ('completed', 'cancelled', 'suspended')
       AND t.due_date IS NOT NULL;
  END IF;

  UPDATE public.customers AS c
     SET last_follow_up = CASE
           WHEN v_latest_ts IS NULL AND c.last_follow_up_type IS NULL THEN c.last_follow_up
           ELSE v_latest_ts
         END,
         last_follow_up_type = CASE WHEN v_latest_ts IS NULL THEN NULL ELSE v_latest_type END,
         next_follow_up = CASE WHEN p_sync_next IS TRUE THEN v_next_ts ELSE c.next_follow_up END
   WHERE c.id = p_customer_id
     AND (
       (CASE WHEN v_latest_ts IS NULL AND c.last_follow_up_type IS NULL THEN c.last_follow_up ELSE v_latest_ts END)
         IS DISTINCT FROM c.last_follow_up
       OR (CASE WHEN v_latest_ts IS NULL THEN NULL ELSE v_latest_type END) IS DISTINCT FROM c.last_follow_up_type
       OR (p_sync_next IS TRUE AND c.next_follow_up IS DISTINCT FROM v_next_ts)
     );

  PERFORM set_config('app.recalculating_entity_follow_up', COALESCE(v_previous_setting, 'off'), true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.recalculate_professional_follow_up(
  p_professional_id uuid,
  p_sync_next boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_latest_ts timestamptz;
  v_latest_type text;
  v_next_ts timestamptz;
  v_previous_setting text;
BEGIN
  IF p_professional_id IS NULL THEN
    RETURN;
  END IF;

  v_previous_setting := current_setting('app.recalculating_entity_follow_up', true);
  PERFORM set_config('app.recalculating_entity_follow_up', 'on', true);

  SELECT event_ts, event_type
    INTO v_latest_ts, v_latest_type
  FROM (
    SELECT al.activity_timestamp AS event_ts, 'activity'::text AS event_type, 3 AS priority
      FROM public.activity_log AS al
     WHERE lower(COALESCE(al.related_entity_type, '')) IN ('professional', 'professionals')
       AND al.related_entity_id = p_professional_id
       AND (
         (al.is_manual IS TRUE AND lower(al.activity_type) IN (
           'phone_call', 'meeting', 'site_visit', 'showroom_visit', 'email_sent',
           'whatsapp', 'message', 'call', 'whatsapp_sent', 'follow_up_completed'
         ))
         OR (lower(al.activity_type) IN ('phone_call', 'call') AND (
           (al.metadata ? 'outcome' AND NULLIF(btrim(COALESCE(al.metadata->>'outcome', '')), '') IS NOT NULL)
           OR (al.metadata ? 'client_mutation_id' AND NULLIF(btrim(COALESCE(al.metadata->>'client_mutation_id', '')), '') IS NOT NULL)
         ))
       )
    UNION ALL
    SELECT al.activity_timestamp, 'outcome'::text, 4
      FROM public.activity_log AS al
     WHERE lower(COALESCE(al.related_entity_type, '')) IN ('professional', 'professionals')
       AND al.related_entity_id = p_professional_id
       AND lower(al.activity_type) IN ('task_outcome_recorded', 'task_completed', 'task_rescheduled')
    UNION ALL
    SELECT al.activity_timestamp, 'snoozed'::text, 2
      FROM public.activity_log AS al
     WHERE lower(COALESCE(al.related_entity_type, '')) IN ('professional', 'professionals')
       AND al.related_entity_id = p_professional_id
       AND lower(al.activity_type) = 'task_snoozed'
    UNION ALL
    SELECT t.completed_at, 'outcome'::text, 5
      FROM public.tasks AS t
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND lower(COALESCE(t.status, '')) = 'completed'
       AND t.completed_at IS NOT NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('professional', 'professionals')
       AND t.related_entity_id = p_professional_id
    UNION ALL
    SELECT t.last_attempt_at, 'outcome'::text, 4
      FROM public.tasks AS t
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND t.last_attempt_at IS NOT NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('professional', 'professionals')
       AND t.related_entity_id = p_professional_id
    UNION ALL
    SELECT tsh.created_at, 'snoozed'::text, 2
      FROM public.task_snooze_history AS tsh
      JOIN public.tasks AS t ON t.id = tsh.task_id
     WHERE t.is_deleted IS FALSE AND t.deleted_at IS NULL
       AND lower(COALESCE(t.related_entity_type, '')) IN ('professional', 'professionals')
       AND t.related_entity_id = p_professional_id
  ) AS follow_up_events
  WHERE event_ts IS NOT NULL
  ORDER BY event_ts DESC, priority DESC
  LIMIT 1;

  IF p_sync_next IS TRUE THEN
    SELECT min(t.due_date)::timestamp AT TIME ZONE 'UTC'
      INTO v_next_ts
      FROM public.tasks AS t
     WHERE lower(COALESCE(t.related_entity_type, '')) IN ('professional', 'professionals')
       AND t.related_entity_id = p_professional_id
       AND t.is_deleted IS FALSE
       AND t.deleted_at IS NULL
       AND lower(COALESCE(t.status, '')) NOT IN ('completed', 'cancelled', 'suspended')
       AND t.due_date IS NOT NULL;
  END IF;

  UPDATE public.professionals AS p
     SET last_follow_up = CASE
           WHEN v_latest_ts IS NULL AND p.last_follow_up_type IS NULL THEN p.last_follow_up
           ELSE v_latest_ts
         END,
         last_follow_up_type = CASE WHEN v_latest_ts IS NULL THEN NULL ELSE v_latest_type END,
         next_follow_up = CASE WHEN p_sync_next IS TRUE THEN v_next_ts ELSE p.next_follow_up END
   WHERE p.id = p_professional_id
     AND (
       (CASE WHEN v_latest_ts IS NULL AND p.last_follow_up_type IS NULL THEN p.last_follow_up ELSE v_latest_ts END)
         IS DISTINCT FROM p.last_follow_up
       OR (CASE WHEN v_latest_ts IS NULL THEN NULL ELSE v_latest_type END) IS DISTINCT FROM p.last_follow_up_type
       OR (p_sync_next IS TRUE AND p.next_follow_up IS DISTINCT FROM v_next_ts)
     );

  PERFORM set_config('app.recalculating_entity_follow_up', COALESCE(v_previous_setting, 'off'), true);
END;
$function$;

REVOKE ALL ON FUNCTION public.recalculate_customer_follow_up(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_customer_follow_up(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.recalculate_professional_follow_up(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_professional_follow_up(uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.recalculate_entity_follow_up_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_customer_ids uuid[] := ARRAY[]::uuid[];
  v_professional_ids uuid[] := ARRAY[]::uuid[];
  v_task_ids uuid[] := ARRAY[]::uuid[];
  v_customer_id uuid;
  v_professional_id uuid;
  v_task_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'activity_log' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF OLD.customer_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, OLD.customer_id);
      END IF;
      IF lower(COALESCE(OLD.related_entity_type, '')) IN ('customer', 'customers') AND OLD.related_entity_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, OLD.related_entity_id);
      ELSIF lower(COALESCE(OLD.related_entity_type, '')) IN ('professional', 'professionals') AND OLD.related_entity_id IS NOT NULL THEN
        v_professional_ids := array_append(v_professional_ids, OLD.related_entity_id);
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF NEW.customer_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, NEW.customer_id);
      END IF;
      IF lower(COALESCE(NEW.related_entity_type, '')) IN ('customer', 'customers') AND NEW.related_entity_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, NEW.related_entity_id);
      ELSIF lower(COALESCE(NEW.related_entity_type, '')) IN ('professional', 'professionals') AND NEW.related_entity_id IS NOT NULL THEN
        v_professional_ids := array_append(v_professional_ids, NEW.related_entity_id);
      END IF;
    END IF;

    FOR v_customer_id IN
      SELECT DISTINCT candidate.customer_id
        FROM unnest(v_customer_ids) AS candidate(customer_id)
       WHERE candidate.customer_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_customer_follow_up(v_customer_id, false);
    END LOOP;

    FOR v_professional_id IN
      SELECT DISTINCT candidate.professional_id
        FROM unnest(v_professional_ids) AS candidate(professional_id)
       WHERE candidate.professional_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_professional_follow_up(v_professional_id, false);
    END LOOP;

  ELSIF TG_TABLE_NAME = 'tasks' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF lower(COALESCE(OLD.related_entity_type, '')) IN ('customer', 'customers') AND OLD.related_entity_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, OLD.related_entity_id);
      ELSIF lower(COALESCE(OLD.related_entity_type, '')) IN ('professional', 'professionals') AND OLD.related_entity_id IS NOT NULL THEN
        v_professional_ids := array_append(v_professional_ids, OLD.related_entity_id);
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF lower(COALESCE(NEW.related_entity_type, '')) IN ('customer', 'customers') AND NEW.related_entity_id IS NOT NULL THEN
        v_customer_ids := array_append(v_customer_ids, NEW.related_entity_id);
      ELSIF lower(COALESCE(NEW.related_entity_type, '')) IN ('professional', 'professionals') AND NEW.related_entity_id IS NOT NULL THEN
        v_professional_ids := array_append(v_professional_ids, NEW.related_entity_id);
      END IF;
    END IF;

    FOR v_customer_id IN
      SELECT DISTINCT candidate.customer_id
        FROM unnest(v_customer_ids) AS candidate(customer_id)
       WHERE candidate.customer_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_customer_follow_up(v_customer_id, true);
    END LOOP;

    FOR v_professional_id IN
      SELECT DISTINCT candidate.professional_id
        FROM unnest(v_professional_ids) AS candidate(professional_id)
       WHERE candidate.professional_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_professional_follow_up(v_professional_id, true);
    END LOOP;

  ELSIF TG_TABLE_NAME = 'task_snooze_history' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_task_ids := array_append(v_task_ids, OLD.task_id);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_task_ids := array_append(v_task_ids, NEW.task_id);
    END IF;

    FOR v_task_id IN
      SELECT DISTINCT candidate.task_id
        FROM unnest(v_task_ids) AS candidate(task_id)
       WHERE candidate.task_id IS NOT NULL
    LOOP
      SELECT CASE WHEN lower(COALESCE(t.related_entity_type, '')) IN ('customer', 'customers')
                    THEN t.related_entity_id ELSE NULL::uuid END,
             CASE WHEN lower(COALESCE(t.related_entity_type, '')) IN ('professional', 'professionals')
                    THEN t.related_entity_id ELSE NULL::uuid END
        INTO v_customer_id, v_professional_id
        FROM public.tasks AS t
       WHERE t.id = v_task_id;

      IF v_customer_id IS NOT NULL THEN
        PERFORM public.recalculate_customer_follow_up(v_customer_id, true);
      END IF;
      IF v_professional_id IS NOT NULL THEN
        PERFORM public.recalculate_professional_follow_up(v_professional_id, true);
      END IF;
    END LOOP;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public.recalculate_entity_follow_up_trigger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_recalculate_entity_follow_up_activity ON public.activity_log;
CREATE TRIGGER trg_recalculate_entity_follow_up_activity
AFTER INSERT OR UPDATE OR DELETE ON public.activity_log
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_entity_follow_up_trigger();

DROP TRIGGER IF EXISTS trg_recalculate_entity_follow_up_tasks ON public.tasks;
CREATE TRIGGER trg_recalculate_entity_follow_up_tasks
AFTER INSERT OR UPDATE OR DELETE ON public.tasks
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_entity_follow_up_trigger();

DROP TRIGGER IF EXISTS trg_recalculate_entity_follow_up_snooze_history ON public.task_snooze_history;
CREATE TRIGGER trg_recalculate_entity_follow_up_snooze_history
AFTER INSERT OR UPDATE OR DELETE ON public.task_snooze_history
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_entity_follow_up_trigger();

CREATE OR REPLACE FUNCTION public.guard_entity_follow_up_direct_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND current_setting('app.recalculating_entity_follow_up', true) IS DISTINCT FROM 'on' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.last_follow_up_type := NULL;
    ELSIF TG_OP = 'UPDATE' THEN
      NEW.last_follow_up := OLD.last_follow_up;
      NEW.last_follow_up_type := OLD.last_follow_up_type;
      NEW.next_follow_up := OLD.next_follow_up;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_entity_follow_up_direct_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_entity_follow_up_direct_writes_customers ON public.customers;
CREATE TRIGGER trg_guard_entity_follow_up_direct_writes_customers
BEFORE INSERT OR UPDATE ON public.customers
FOR EACH ROW
EXECUTE FUNCTION public.guard_entity_follow_up_direct_writes();

DROP TRIGGER IF EXISTS trg_guard_entity_follow_up_direct_writes_professionals ON public.professionals;
CREATE TRIGGER trg_guard_entity_follow_up_direct_writes_professionals
BEFORE INSERT OR UPDATE ON public.professionals
FOR EACH ROW
EXECUTE FUNCTION public.guard_entity_follow_up_direct_writes();

DROP TRIGGER IF EXISTS update_customers_updated_at ON public.customers;
CREATE TRIGGER update_customers_updated_at
BEFORE UPDATE ON public.customers
FOR EACH ROW
WHEN (
  (to_jsonb(OLD) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
  IS DISTINCT FROM
  (to_jsonb(NEW) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
)
EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_professionals_updated_at ON public.professionals;
CREATE TRIGGER update_professionals_updated_at
BEFORE UPDATE ON public.professionals
FOR EACH ROW
WHEN (
  (to_jsonb(OLD) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
  IS DISTINCT FROM
  (to_jsonb(NEW) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
)
EXECUTE FUNCTION public.update_updated_at_column();

-- Preserve the existing Vault lookup, payload, headers, SECURITY DEFINER
-- attribute, search_path, trigger dependencies and ACLs; add only the entity
-- follow-up-only short-circuit before the existing payload construction.
DO $notify_entity_patch$
DECLARE
  v_definition text;
  v_marker_count integer;
  v_marker text := E'  payload := jsonb_build_object(';
  v_replacement text := E'  IF TG_TABLE_NAME IN (''customers'', ''professionals'')\n     AND TG_OP = ''UPDATE''\n     AND (\n       (to_jsonb(OLD) - ARRAY[''last_follow_up'', ''last_follow_up_type'', ''next_follow_up'', ''updated_at''])\n       IS NOT DISTINCT FROM\n       (to_jsonb(NEW) - ARRAY[''last_follow_up'', ''last_follow_up_type'', ''next_follow_up'', ''updated_at''])\n     ) THEN\n    RETURN NEW;\n  END IF;\n\n  payload := jsonb_build_object(';
BEGIN
  v_definition := pg_get_functiondef('public.notify_automation_engine()'::regprocedure);

  IF position('IF TG_TABLE_NAME IN (''customers'', ''professionals'')' IN v_definition) > 0 THEN
    RETURN;
  END IF;

  v_marker_count := (
    length(v_definition) - length(replace(v_definition, v_marker, ''))
  ) / length(v_marker);

  IF v_marker_count <> 1 THEN
    RAISE EXCEPTION 'notify_automation_engine expected exactly one entity patch marker; found %', v_marker_count;
  END IF;

  v_definition := replace(v_definition, v_marker, v_replacement);
  EXECUTE v_definition;
END;
$notify_entity_patch$;
