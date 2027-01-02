SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.execute_task_lifecycle_action(p_action text, p_task_id uuid, p_client_mutation_id text DEFAULT NULL::text, p_completion_status text DEFAULT NULL::text, p_completion_outcome text DEFAULT NULL::text, p_outcome_notes text DEFAULT NULL::text, p_new_due_date date DEFAULT NULL::date, p_new_due_time text DEFAULT NULL::text, p_reschedule_reason text DEFAULT NULL::text, p_follow_up jsonb DEFAULT NULL::jsonb, p_source text DEFAULT 'desktop'::text, p_create_next_recurring boolean DEFAULT true, p_reschedule_reminder jsonb DEFAULT NULL::jsonb, p_next_action_type text DEFAULT NULL::text, p_next_action_payload jsonb DEFAULT NULL::jsonb, p_deal_ready boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_actor record;
  v_actor_name text;
  v_task public.tasks%ROWTYPE;
  v_updated_task public.tasks%ROWTYPE;
  v_key text;
  v_result jsonb;
  v_warning text;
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

  -- Exact live public.tasks UPDATE policy: admin, assigned staff member, or creator.
  -- Check this before deleted/closed-state branches to avoid a task-state oracle.
  IF NOT (
    public.is_admin()
    OR public.is_assigned_to_me(v_task.assigned_to)
    OR public.is_assigned_to_me(v_task.created_by)
  ) THEN
    RAISE EXCEPTION 'Forbidden to change this task' USING ERRCODE = '42501';
  END IF;

  IF v_task.is_deleted IS TRUE OR v_task.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Deleted tasks cannot be changed' USING ERRCODE = '22023';
  END IF;

  -- Reject stale offline mutations only after authorization and idempotent replay.
  IF lower(btrim(COALESCE(p_source, ''))) = 'outbox'
     AND p_action IN ('outcome_reschedule', 'cancel')
     AND lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Task already closed; queued offline change was not applied'
      USING ERRCODE = '22023';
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
      EXCEPTION WHEN unique_violation THEN
        SELECT t.id
          INTO v_child_task_id
          FROM public.tasks AS t
         WHERE t.parent_task_id = v_task.id
           AND t.due_date = v_child_due_date
           AND t.is_deleted IS FALSE
           AND lower(btrim(COALESCE(t.status, ''))) NOT IN ('completed', 'cancelled', 'suspended')
         ORDER BY t.created_at DESC
         LIMIT 1;

        IF v_child_task_id IS NULL THEN
          RAISE;
        END IF;

        v_child_kind := 'follow_up_existing';
        v_warning := 'An active follow-up task already exists for this parent and due date; the existing task was reused.';
      END;
      -- D1A: an explicit follow-up is the only child; do not create a recurring rollover.
    ELSIF COALESCE(p_create_next_recurring, true)
       AND p_deal_ready IS NOT TRUE
       AND lower(btrim(COALESCE(p_next_action_type, ''))) <> 'convert_to_deal'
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
        v_linked_lead_id := COALESCE(
          v_task.lead_id,
          CASE
            WHEN lower(COALESCE(v_task.related_entity_type, '')) IN ('lead', 'leads')
              THEN v_task.related_entity_id
            ELSE NULL
          END
        );

        -- Mirror trg_enforce_task_lead_link_access for both direct and entity-linked leads.
        IF (
          v_linked_lead_id IS NULL
          OR public.is_admin()
          OR public.is_lead_owner_or_admin(v_linked_lead_id)
          OR EXISTS (
            SELECT 1
              FROM public.leads AS l
             WHERE l.id = v_linked_lead_id
               AND l.deleted_at IS NULL
               AND lower(COALESCE(l.status, '')) <> 'deleted'
               AND public.is_assigned_to_me(l.created_by)
          )
          OR public.has_lead_task_or_collab_access(v_linked_lead_id)
        ) THEN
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
          IF v_child_task_id IS NULL THEN
            RAISE;
          END IF;
          v_child_kind := 'recurring_existing';
        END;
        ELSE
          v_child_kind := 'recurring_skipped_no_lead_access';
          v_warning := 'Next recurring task was not created because the actor lacks current access to the linked lead.';
        END IF;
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
           closed_at = CASE
             WHEN lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'overdue', 'cancelled')
               THEN NULL
             ELSE v_task.closed_at
           END,
           closed_by = CASE
             WHEN lower(btrim(COALESCE(v_task.status, ''))) IN ('completed', 'overdue', 'cancelled')
               THEN NULL
             ELSE v_task.closed_by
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
           closed_at = NULL,
           closed_by = NULL,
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

  IF v_warning IS NOT NULL THEN
    v_result := v_result || jsonb_build_object('warning', v_warning);
  END IF;

  IF v_key IS NOT NULL THEN
    INSERT INTO public.task_mutation_idempotency (
      user_id, client_mutation_id, action, task_id, result_payload
    ) VALUES (
      v_uid, v_key, p_action, v_task.id, v_result
    );
  END IF;

  RETURN v_result;
END;
$function$
;

REVOKE ALL ON FUNCTION public.execute_task_lifecycle_action(text, uuid, text, text, text, text, date, text, text, jsonb, text, boolean, jsonb, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_task_lifecycle_action(text, uuid, text, text, text, text, date, text, text, jsonb, text, boolean, jsonb, text, jsonb, boolean) TO authenticated;

