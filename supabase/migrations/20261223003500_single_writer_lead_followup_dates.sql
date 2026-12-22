SET LOCAL lock_timeout = '5s';

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS last_follow_up_type text;

DO $constraint$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'leads_last_follow_up_type_check'
      AND conrelid = 'public.leads'::regclass
  ) THEN
    ALTER TABLE public.leads
      DROP CONSTRAINT leads_last_follow_up_type_check;
  END IF;

  ALTER TABLE public.leads
    ADD CONSTRAINT leads_last_follow_up_type_check
    CHECK (
      last_follow_up_type IS NULL
      OR (
        last_follow_up IS NOT NULL
        AND last_follow_up_type IN ('activity', 'outcome', 'completed', 'rescheduled', 'snoozed')
      )
    );
END;
$constraint$;

DROP TRIGGER IF EXISTS update_leads_updated_at ON public.leads;
CREATE TRIGGER update_leads_updated_at
BEFORE UPDATE ON public.leads
FOR EACH ROW
WHEN (
  (to_jsonb(OLD) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
  IS DISTINCT FROM
  (to_jsonb(NEW) - ARRAY['last_follow_up', 'last_follow_up_type', 'next_follow_up', 'updated_at'])
)
EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.guard_lead_follow_up_direct_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT'
       AND current_setting('app.recalculating_lead_follow_up', true) IS DISTINCT FROM 'on' THEN
      NEW.last_follow_up_type := NULL;
    ELSIF TG_OP = 'UPDATE'
       AND current_setting('app.recalculating_lead_follow_up', true) IS DISTINCT FROM 'on' THEN
      NEW.last_follow_up := OLD.last_follow_up;
      NEW.last_follow_up_type := OLD.last_follow_up_type;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_lead_follow_up_direct_writes ON public.leads;
CREATE TRIGGER trg_guard_lead_follow_up_direct_writes
BEFORE INSERT OR UPDATE ON public.leads
FOR EACH ROW
EXECUTE FUNCTION public.guard_lead_follow_up_direct_writes();

-- Patch the existing definition in place so its Vault lookup, payload, headers,
-- signature, SECURITY DEFINER setting, search_path and ACLs remain unchanged.
DO $notify_patch$
DECLARE
  v_definition text;
  v_marker text := E'BEGIN\n  payload := jsonb_build_object(';
  v_guard text := E'BEGIN\n  IF TG_TABLE_NAME = ''leads''\n     AND TG_OP = ''UPDATE''\n     AND (\n       (to_jsonb(OLD) - ARRAY[''last_follow_up'', ''last_follow_up_type'', ''next_follow_up'', ''updated_at''])\n       IS NOT DISTINCT FROM\n       (to_jsonb(NEW) - ARRAY[''last_follow_up'', ''last_follow_up_type'', ''next_follow_up'', ''updated_at''])\n     ) THEN\n    RETURN NEW;\n  END IF;\n\n  payload := jsonb_build_object(';
BEGIN
  v_definition := pg_get_functiondef('public.notify_automation_engine()'::regprocedure);
  IF position('IF TG_TABLE_NAME = ''leads''' IN v_definition) > 0 THEN
    RETURN;
  END IF;
  IF position(v_marker IN v_definition) = 0 THEN
    RAISE EXCEPTION 'notify_automation_engine definition did not match the inspected baseline';
  END IF;
  v_definition := replace(v_definition, v_marker, v_guard);
  EXECUTE v_definition;
END;
$notify_patch$;

CREATE OR REPLACE FUNCTION public.recalculate_lead_follow_up(
  lead_uuid uuid,
  p_sync_next boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_latest_ts timestamptz;
  v_latest_type text;
  v_next_ts timestamptz;
  v_previous_recalc_setting text;
BEGIN
  IF lead_uuid IS NULL THEN
    RETURN;
  END IF;

  v_previous_recalc_setting := current_setting('app.recalculating_lead_follow_up', true);
  PERFORM set_config('app.recalculating_lead_follow_up', 'on', true);

  SELECT event_ts, event_type
    INTO v_latest_ts, v_latest_type
  FROM (
    SELECT
      al.activity_timestamp AS event_ts,
      'activity'::text AS event_type,
      3 AS priority
    FROM public.activity_log AS al
    WHERE (
      al.lead_id = lead_uuid
      OR (
        lower(COALESCE(al.related_entity_type, '')) IN ('lead', 'leads')
        AND al.related_entity_id = lead_uuid
      )
    )
      AND (
        (
          al.is_manual IS TRUE
          AND lower(al.activity_type) IN (
            'phone_call', 'meeting', 'site_visit', 'showroom_visit',
            'email_sent', 'whatsapp', 'message',
            'call', 'whatsapp_sent', 'follow_up_completed'
          )
        )
        OR (
          lower(al.activity_type) IN ('phone_call', 'call')
          AND (
            (al.metadata ? 'outcome' AND NULLIF(btrim(COALESCE(al.metadata->>'outcome', '')), '') IS NOT NULL)
            OR (al.metadata ? 'client_mutation_id' AND NULLIF(btrim(COALESCE(al.metadata->>'client_mutation_id', '')), '') IS NOT NULL)
          )
        )
      )

    UNION ALL

    SELECT
      al.activity_timestamp,
      CASE
        WHEN al.metadata ? 'outcome'
         AND NULLIF(btrim(COALESCE(al.metadata->>'outcome', '')), '') IS NOT NULL
          THEN 'outcome'
        ELSE 'rescheduled'
      END,
      CASE
        WHEN al.metadata ? 'outcome'
         AND NULLIF(btrim(COALESCE(al.metadata->>'outcome', '')), '') IS NOT NULL
          THEN 4
        ELSE 2
      END
    FROM public.activity_log AS al
    WHERE (
      al.lead_id = lead_uuid
      OR (
        lower(COALESCE(al.related_entity_type, '')) IN ('lead', 'leads')
        AND al.related_entity_id = lead_uuid
      )
    )
      AND lower(al.activity_type) = 'task_outcome_recorded'

    UNION ALL

    SELECT al.activity_timestamp, 'completed'::text, 5
    FROM public.activity_log AS al
    WHERE (
      al.lead_id = lead_uuid
      OR (
        lower(COALESCE(al.related_entity_type, '')) IN ('lead', 'leads')
        AND al.related_entity_id = lead_uuid
      )
    )
      AND lower(al.activity_type) = 'task_completed'

    UNION ALL

    SELECT al.activity_timestamp, 'rescheduled'::text, 2
    FROM public.activity_log AS al
    WHERE (
      al.lead_id = lead_uuid
      OR (
        lower(COALESCE(al.related_entity_type, '')) IN ('lead', 'leads')
        AND al.related_entity_id = lead_uuid
      )
    )
      AND lower(al.activity_type) = 'task_rescheduled'

    UNION ALL

    SELECT al.activity_timestamp, 'snoozed'::text, 1
    FROM public.activity_log AS al
    WHERE (
      al.lead_id = lead_uuid
      OR (
        lower(COALESCE(al.related_entity_type, '')) IN ('lead', 'leads')
        AND al.related_entity_id = lead_uuid
      )
    )
      AND lower(al.activity_type) = 'task_snoozed'

    UNION ALL

    SELECT t.completed_at, 'completed'::text, 5
    FROM public.tasks AS t
    WHERE t.is_deleted IS FALSE
      AND t.deleted_at IS NULL
      AND lower(COALESCE(t.status, '')) = 'completed'
      AND t.completed_at IS NOT NULL
      AND (
        t.lead_id = lead_uuid
        OR (
          lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
          AND t.related_entity_id = lead_uuid
        )
      )

    UNION ALL

    SELECT t.last_attempt_at, 'outcome'::text, 4
    FROM public.tasks AS t
    WHERE t.is_deleted IS FALSE
      AND t.deleted_at IS NULL
      AND t.last_attempt_at IS NOT NULL
      AND (
        t.lead_id = lead_uuid
        OR (
          lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
          AND t.related_entity_id = lead_uuid
        )
      )

    UNION ALL

    SELECT tsh.created_at, 'snoozed'::text, 1
    FROM public.task_snooze_history AS tsh
    JOIN public.tasks AS t ON t.id = tsh.task_id
    WHERE t.is_deleted IS FALSE
      AND t.deleted_at IS NULL
      AND (
        t.lead_id = lead_uuid
        OR (
          lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
          AND t.related_entity_id = lead_uuid
        )
      )
  ) AS follow_up_events
  WHERE event_ts IS NOT NULL
  ORDER BY event_ts DESC, priority DESC
  LIMIT 1;

  IF p_sync_next IS TRUE THEN
    SELECT (min(t.due_date)::timestamp AT TIME ZONE 'UTC')
      INTO v_next_ts
    FROM public.tasks AS t
    WHERE (
      t.lead_id = lead_uuid
      OR (
        lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
        AND t.related_entity_id = lead_uuid
      )
    )
      AND t.is_deleted IS FALSE
      AND t.deleted_at IS NULL
      AND lower(COALESCE(t.status, '')) NOT IN ('completed', 'cancelled', 'suspended')
      AND t.due_date IS NOT NULL;
  END IF;

  UPDATE public.leads AS l
     SET last_follow_up = CASE
           WHEN v_latest_ts IS NULL AND l.last_follow_up_type IS NULL THEN l.last_follow_up
           ELSE v_latest_ts
         END,
         last_follow_up_type = CASE
           WHEN v_latest_ts IS NULL AND l.last_follow_up_type IS NULL THEN NULL
           ELSE v_latest_type
         END,
         next_follow_up = CASE WHEN p_sync_next IS TRUE THEN v_next_ts ELSE l.next_follow_up END
   WHERE l.id = lead_uuid
     AND (
       (CASE
          WHEN v_latest_ts IS NULL AND l.last_follow_up_type IS NULL THEN l.last_follow_up
          ELSE v_latest_ts
        END) IS DISTINCT FROM l.last_follow_up
       OR
       (CASE
          WHEN v_latest_ts IS NULL AND l.last_follow_up_type IS NULL THEN NULL
          ELSE v_latest_type
        END) IS DISTINCT FROM l.last_follow_up_type
       OR (p_sync_next IS TRUE AND l.next_follow_up IS DISTINCT FROM v_next_ts)
     );

  PERFORM set_config(
    'app.recalculating_lead_follow_up',
    COALESCE(v_previous_recalc_setting, 'off'),
    true
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.recalculate_lead_follow_up(lead_uuid uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM public.recalculate_lead_follow_up(lead_uuid, false);
END;
$function$;

REVOKE ALL ON FUNCTION public.recalculate_lead_follow_up(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_lead_follow_up(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.recalculate_lead_follow_up(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_lead_follow_up(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.recalculate_lead_follow_up_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_lead_ids uuid[] := ARRAY[]::uuid[];
  v_task_ids uuid[] := ARRAY[]::uuid[];
  v_lead_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'activity_log' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.lead_id IS NOT NULL THEN
      v_lead_ids := array_append(v_lead_ids, OLD.lead_id);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.lead_id IS NOT NULL THEN
      v_lead_ids := array_append(v_lead_ids, NEW.lead_id);
    END IF;
    IF TG_OP IN ('UPDATE', 'DELETE')
       AND lower(COALESCE(OLD.related_entity_type, '')) IN ('lead', 'leads')
       AND OLD.related_entity_id IS NOT NULL THEN
      v_lead_ids := array_append(v_lead_ids, OLD.related_entity_id);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE')
       AND lower(COALESCE(NEW.related_entity_type, '')) IN ('lead', 'leads')
       AND NEW.related_entity_id IS NOT NULL THEN
      v_lead_ids := array_append(v_lead_ids, NEW.related_entity_id);
    END IF;

    FOR v_lead_id IN
      SELECT DISTINCT candidate.lead_id
      FROM unnest(v_lead_ids) AS candidate(lead_id)
      WHERE candidate.lead_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_lead_follow_up(v_lead_id, false);
    END LOOP;

  ELSIF TG_TABLE_NAME = 'tasks' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF OLD.lead_id IS NOT NULL THEN
        v_lead_ids := array_append(v_lead_ids, OLD.lead_id);
      END IF;
      IF lower(COALESCE(OLD.related_entity_type, '')) IN ('lead', 'leads')
         AND OLD.related_entity_id IS NOT NULL THEN
        v_lead_ids := array_append(v_lead_ids, OLD.related_entity_id);
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF NEW.lead_id IS NOT NULL THEN
        v_lead_ids := array_append(v_lead_ids, NEW.lead_id);
      END IF;
      IF lower(COALESCE(NEW.related_entity_type, '')) IN ('lead', 'leads')
         AND NEW.related_entity_id IS NOT NULL THEN
        v_lead_ids := array_append(v_lead_ids, NEW.related_entity_id);
      END IF;
    END IF;

    FOR v_lead_id IN
      SELECT DISTINCT candidate.lead_id
      FROM unnest(v_lead_ids) AS candidate(lead_id)
      WHERE candidate.lead_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_lead_follow_up(v_lead_id, true);
    END LOOP;

  ELSIF TG_TABLE_NAME = 'task_snooze_history' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_task_ids := array_append(v_task_ids, OLD.task_id);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_task_ids := array_append(v_task_ids, NEW.task_id);
    END IF;

    FOR v_lead_id IN
      SELECT DISTINCT linked.lead_id
      FROM unnest(v_task_ids) AS task_ids(task_id)
      JOIN public.tasks AS t ON t.id = task_ids.task_id
      CROSS JOIN LATERAL (
        VALUES
          (t.lead_id),
          (CASE
            WHEN lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
              THEN t.related_entity_id
            ELSE NULL::uuid
          END)
      ) AS linked(lead_id)
      WHERE linked.lead_id IS NOT NULL
    LOOP
      PERFORM public.recalculate_lead_follow_up(v_lead_id, true);
    END LOOP;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public.recalculate_lead_follow_up_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_lead_follow_up_trigger() TO service_role;

DROP TRIGGER IF EXISTS trg_recalculate_lead_follow_up_activity ON public.activity_log;
CREATE TRIGGER trg_recalculate_lead_follow_up_activity
AFTER INSERT OR UPDATE OR DELETE ON public.activity_log
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_lead_follow_up_trigger();

DROP TRIGGER IF EXISTS trg_recalculate_lead_follow_up_tasks ON public.tasks;
CREATE TRIGGER trg_recalculate_lead_follow_up_tasks
AFTER INSERT OR UPDATE OR DELETE ON public.tasks
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_lead_follow_up_trigger();

DROP TRIGGER IF EXISTS trg_recalculate_lead_follow_up_snooze_history ON public.task_snooze_history;
CREATE TRIGGER trg_recalculate_lead_follow_up_snooze_history
AFTER INSERT OR UPDATE OR DELETE ON public.task_snooze_history
FOR EACH ROW
EXECUTE FUNCTION public.recalculate_lead_follow_up_trigger();

DROP TRIGGER IF EXISTS trg_sync_followup_dates_on_task_change ON public.tasks;

-- Keep the existing snooze function definition intact except for nullable lead links.
DO $snooze_patch$
DECLARE
  v_definition text;
  v_declare_marker text := E'  v_due_time text;\nBEGIN';
  v_declare_replacement text := E'  v_due_time text;\n  v_effective_lead_id uuid;\nBEGIN';
  v_assignment_marker text := E'  v_original_due_date := v_task.due_date;';
  v_assignment_replacement text := E'  v_effective_lead_id := COALESCE(\n    v_task.lead_id,\n    CASE\n      WHEN lower(COALESCE(v_task.related_entity_type, '''')) IN (''lead'', ''leads'')\n        THEN v_task.related_entity_id\n      ELSE NULL\n    END\n  );\n\n  v_original_due_date := v_task.due_date;';
  v_condition_marker text := '  IF v_task.lead_id IS NOT NULL THEN';
  v_condition_replacement text := '  IF v_effective_lead_id IS NOT NULL THEN';
  v_insert_marker text := E'      v_task.lead_id,';
  v_insert_replacement text := E'      v_effective_lead_id,';
BEGIN
  v_definition := pg_get_functiondef(
    'public.snooze_task(uuid,timestamptz,date,text,numeric,uuid,text,uuid,text,uuid,text)'::regprocedure
  );

  IF position('v_effective_lead_id uuid' IN v_definition) > 0 THEN
    IF position('IF v_effective_lead_id IS NOT NULL THEN' IN v_definition) = 0 THEN
      RAISE EXCEPTION 'snooze_task already contains a partial effective-lead patch';
    END IF;
    RETURN;
  END IF;

  IF position(v_declare_marker IN v_definition) = 0
     OR position(v_assignment_marker IN v_definition) = 0
     OR position(v_condition_marker IN v_definition) = 0
     OR position(v_insert_marker IN v_definition) = 0 THEN
    RAISE EXCEPTION 'snooze_task definition did not match the inspected baseline';
  END IF;

  v_definition := replace(v_definition, v_declare_marker, v_declare_replacement);
  v_definition := replace(v_definition, v_assignment_marker, v_assignment_replacement);
  v_definition := replace(v_definition, v_condition_marker, v_condition_replacement);
  v_definition := replace(v_definition, v_insert_marker, v_insert_replacement);
  EXECUTE v_definition;
END;
$snooze_patch$;
