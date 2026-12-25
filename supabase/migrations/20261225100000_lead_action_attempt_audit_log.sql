SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.lead_action_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  actor_name text NOT NULL,
  actor_role text,
  attempt_key uuid NOT NULL,
  attempt_type text NOT NULL,
  entry_source text NOT NULL,
  outcome text NOT NULL,
  activity_type text,
  blind_drop boolean NOT NULL DEFAULT false,
  matched_on text,
  match_scope text,
  gps_plus_code text,
  gps_accuracy_m numeric,
  failure_code text,
  failure_message text,
  activity_id uuid,
  stage_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  client_timestamp timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_action_attempts_user_attempt_key_key UNIQUE (user_id, attempt_key),
  CONSTRAINT lead_action_attempts_attempt_type_check
    CHECK (attempt_type IN ('duplicate_phone_lookup', 'site_visit', 'manual_activity')),
  CONSTRAINT lead_action_attempts_entry_source_check
    CHECK (entry_source IN ('duplicate_gate', 'lead_profile', 'desktop_activity', 'mobile_quick_add')),
  CONSTRAINT lead_action_attempts_outcome_check
    CHECK (outcome IN ('opened', 'matched', 'gps_locked', 'gps_failed', 'photo_rejected', 'submit_failed', 'abandoned', 'succeeded')),
  CONSTRAINT lead_action_attempts_stage_events_array_check
    CHECK (jsonb_typeof(stage_events) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_lead_action_attempts_lead_created
  ON public.lead_action_attempts (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_action_attempts_user_created
  ON public.lead_action_attempts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_action_attempts_lookup_dedupe
  ON public.lead_action_attempts (user_id, lead_id, created_at DESC)
  WHERE attempt_type = 'duplicate_phone_lookup';

ALTER TABLE public.lead_action_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.lead_action_attempts FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.lead_action_attempts FROM authenticated;
GRANT SELECT ON TABLE public.lead_action_attempts TO authenticated;

DROP POLICY IF EXISTS lead_action_attempts_admin_manager_select ON public.lead_action_attempts;
CREATE POLICY lead_action_attempts_admin_manager_select
  ON public.lead_action_attempts
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.is_admin())
    OR EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.profiles p ON p.id = ur.user_id
      WHERE ur.user_id = (SELECT auth.uid())
        AND ur.role::text = 'manager'
        AND p.is_active IS TRUE
    )
  );

CREATE OR REPLACE FUNCTION public.record_lead_action_attempt(
  p_lead_id uuid,
  p_attempt_key uuid,
  p_attempt_type text,
  p_entry_source text,
  p_outcome text,
  p_activity_type text DEFAULT NULL,
  p_blind_drop boolean DEFAULT false,
  p_gps_plus_code text DEFAULT NULL,
  p_gps_accuracy_m numeric DEFAULT NULL,
  p_failure_code text DEFAULT NULL,
  p_failure_message text DEFAULT NULL,
  p_activity_id uuid DEFAULT NULL,
  p_client_timestamp timestamptz DEFAULT NULL,
  p_stage_detail jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_actor_name text;
  v_actor_role text;
  v_failure_code text := left(NULLIF(btrim(p_failure_code), ''), 80);
  v_failure_message text := left(NULLIF(btrim(p_failure_message), ''), 500);
  v_gps_plus_code text := left(NULLIF(btrim(p_gps_plus_code), ''), 32);
  v_activity_type text := left(NULLIF(btrim(p_activity_type), ''), 40);
  v_gps_accuracy_m numeric := CASE WHEN p_gps_accuracy_m IS NOT NULL AND p_gps_accuracy_m >= 0 AND p_gps_accuracy_m <= 100000 THEN round(p_gps_accuracy_m, 2) ELSE NULL END;
  v_stage_entry jsonb;
  v_terminal_preserved boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT btrim(p.full_name), picked.role
  INTO v_actor_name, v_actor_role
  FROM public.profiles p
  CROSS JOIN LATERAL (
    SELECT ur.role::text AS role
    FROM public.user_roles ur
    WHERE ur.user_id = p.id
    ORDER BY CASE ur.role::text
      WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 WHEN 'manager' THEN 3
      WHEN 'sales_user' THEN 4 WHEN 'field_agent' THEN 5 WHEN 'sales_viewer' THEN 6
      ELSE 99 END,
      ur.created_at, ur.id
    LIMIT 1
  ) picked
  WHERE p.id = v_uid
    AND p.is_active IS TRUE
    AND NULLIF(btrim(p.full_name), '') IS NOT NULL
    AND lower(btrim(p.full_name)) NOT IN ('system', 'staff', 'unknown', '__unassigned__', 'automation')
    AND position('@' IN p.full_name) = 0
    AND btrim(p.full_name) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.is_working_staff_role(picked.role);

  IF v_actor_name IS NULL OR NOT public.is_working_staff_role(v_actor_role) THEN
    RAISE EXCEPTION 'An active working-staff profile with a canonical full name is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_attempt_key IS NULL THEN
    RAISE EXCEPTION 'Attempt key is required' USING ERRCODE = '22023';
  END IF;
  IF p_attempt_type IS NULL OR p_attempt_type NOT IN ('site_visit', 'manual_activity', 'duplicate_phone_lookup') THEN
    RAISE EXCEPTION 'Invalid attempt type' USING ERRCODE = '22023';
  END IF;
  IF p_attempt_type = 'duplicate_phone_lookup' THEN
    RAISE EXCEPTION 'Duplicate phone lookups are recorded by the server-side duplicate check'
      USING ERRCODE = '22023';
  END IF;
  IF p_entry_source IS NULL OR p_entry_source NOT IN ('duplicate_gate', 'lead_profile', 'desktop_activity', 'mobile_quick_add') THEN
    RAISE EXCEPTION 'Invalid attempt entry source' USING ERRCODE = '22023';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('opened', 'matched', 'gps_locked', 'gps_failed', 'photo_rejected', 'submit_failed', 'abandoned', 'succeeded') THEN
    RAISE EXCEPTION 'Invalid attempt outcome' USING ERRCODE = '22023';
  END IF;
  IF p_stage_detail IS NOT NULL AND jsonb_typeof(p_stage_detail) <> 'object' THEN
    RAISE EXCEPTION 'Stage detail must be a JSON object' USING ERRCODE = '22023';
  END IF;

  IF p_lead_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.id = p_lead_id) THEN
    RETURN jsonb_build_object('recorded', false);
  END IF;

  v_stage_entry := jsonb_strip_nulls(jsonb_build_object(
    'outcome', p_outcome, 'ts', now(), 'client_ts', p_client_timestamp,
    'code', v_failure_code, 'message', v_failure_message,
    'plus_code', v_gps_plus_code, 'accuracy_m', v_gps_accuracy_m,
    'activity_type', v_activity_type
  ));
  IF p_stage_detail ? 'watermark_applied'
     AND jsonb_typeof(p_stage_detail->'watermark_applied') = 'boolean' THEN
    v_stage_entry := v_stage_entry || jsonb_build_object('watermark_applied', p_stage_detail->'watermark_applied');
  END IF;
  IF p_stage_detail ? 'gps_sample_count'
     AND jsonb_typeof(p_stage_detail->'gps_sample_count') = 'number' THEN
    v_stage_entry := v_stage_entry || jsonb_build_object('gps_sample_count', p_stage_detail->'gps_sample_count');
  END IF;

  INSERT INTO public.lead_action_attempts (
    lead_id, user_id, actor_name, actor_role, attempt_key, attempt_type,
    entry_source, outcome, activity_type, blind_drop, gps_plus_code,
    gps_accuracy_m, failure_code, failure_message, activity_id,
    stage_events, client_timestamp
  ) VALUES (
    p_lead_id, v_uid, v_actor_name, v_actor_role, p_attempt_key, p_attempt_type,
    p_entry_source, p_outcome, v_activity_type, COALESCE(p_blind_drop, false),
    v_gps_plus_code, v_gps_accuracy_m, v_failure_code, v_failure_message,
    p_activity_id, jsonb_build_array(v_stage_entry), p_client_timestamp
  )
  ON CONFLICT (user_id, attempt_key) DO UPDATE SET
    actor_name = EXCLUDED.actor_name,
    actor_role = EXCLUDED.actor_role,
    outcome = CASE
      WHEN public.lead_action_attempts.outcome = 'succeeded' THEN 'succeeded'
      WHEN (CASE EXCLUDED.outcome
        WHEN 'opened' THEN 1 WHEN 'matched' THEN 1 WHEN 'gps_locked' THEN 2
        WHEN 'gps_failed' THEN 3 WHEN 'photo_rejected' THEN 3 WHEN 'submit_failed' THEN 3
        WHEN 'abandoned' THEN 4 WHEN 'succeeded' THEN 5 ELSE 0 END)
        >= (CASE public.lead_action_attempts.outcome
          WHEN 'opened' THEN 1 WHEN 'matched' THEN 1 WHEN 'gps_locked' THEN 2
          WHEN 'gps_failed' THEN 3 WHEN 'photo_rejected' THEN 3 WHEN 'submit_failed' THEN 3
          WHEN 'abandoned' THEN 4 WHEN 'succeeded' THEN 5 ELSE 0 END)
        THEN EXCLUDED.outcome
      ELSE public.lead_action_attempts.outcome
    END,
    activity_type = COALESCE(EXCLUDED.activity_type, public.lead_action_attempts.activity_type),
    blind_drop = (public.lead_action_attempts.blind_drop OR EXCLUDED.blind_drop),
    gps_plus_code = COALESCE(EXCLUDED.gps_plus_code, public.lead_action_attempts.gps_plus_code),
    gps_accuracy_m = COALESCE(EXCLUDED.gps_accuracy_m, public.lead_action_attempts.gps_accuracy_m),
    failure_code = CASE WHEN public.lead_action_attempts.outcome = 'succeeded'
      THEN public.lead_action_attempts.failure_code ELSE COALESCE(EXCLUDED.failure_code, public.lead_action_attempts.failure_code) END,
    failure_message = CASE WHEN public.lead_action_attempts.outcome = 'succeeded'
      THEN public.lead_action_attempts.failure_message ELSE COALESCE(EXCLUDED.failure_message, public.lead_action_attempts.failure_message) END,
    activity_id = CASE WHEN public.lead_action_attempts.outcome = 'succeeded'
      THEN public.lead_action_attempts.activity_id
      ELSE COALESCE(EXCLUDED.activity_id, public.lead_action_attempts.activity_id) END,
    stage_events = CASE
      WHEN jsonb_array_length(public.lead_action_attempts.stage_events) < 25
        THEN public.lead_action_attempts.stage_events || EXCLUDED.stage_events
      ELSE public.lead_action_attempts.stage_events END,
    updated_at = now()
  WHERE public.lead_action_attempts.outcome <> 'succeeded'
    AND public.lead_action_attempts.lead_id = EXCLUDED.lead_id
    AND public.lead_action_attempts.attempt_type = EXCLUDED.attempt_type
  RETURNING false INTO v_terminal_preserved;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', true, 'terminal_preserved', true);
  END IF;
  RETURN jsonb_build_object('recorded', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_lead_action_attempt(uuid, uuid, text, text, text, text, boolean, text, numeric, text, text, uuid, timestamptz, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lead_action_attempt(uuid, uuid, text, text, text, text, boolean, text, numeric, text, text, uuid, timestamptz, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.check_active_lead_phone_duplicate(
  p_phone text,p_designation text DEFAULT 'owner',p_exclude_lead_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_actor record; v_digits text; v_phone10 text; v_designation text; v_is_pro boolean;
  v_match public.leads%ROWTYPE; v_count integer:=0; v_has_non_pro boolean:=false;
  v_scope text:=NULL; v_matched_on text:=NULL; v_blocked boolean:=false; v_reason text:=NULL;
  v_is_mine boolean:=false; v_collaboration_status text:='none';
  v_log_actor_name text; v_log_actor_role text;
  v_pro_types text[]:=ARRAY['architect','interior_designer','contractor','builder','engineer','pmc',
    'consultant','structural_engineer','landscape_architect','site_supervisor',
    'real_estate_developer','kitchen_maker','supplier','vendor','partner'];
BEGIN
  IF (SELECT auth.uid()) IS NULL AND COALESCE(current_setting('role', true), '') <> 'service_role' THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='28000'; END IF;
  IF COALESCE(current_setting('role', true), '') = 'service_role' THEN
    SELECT NULL::uuid AS user_id,'service_role'::text AS role,NULL::text AS full_name,NULL::text AS email INTO v_actor;
  ELSE SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1; END IF;
  v_digits:=regexp_replace(COALESCE(p_phone,''),'\D','','g');
  IF length(v_digits)<10 THEN
    RETURN jsonb_build_object('blocked',false,'reason',NULL,'match_count',0,'match_scope',NULL,
      'existing_designation',NULL,'assigned_to',NULL,'status',NULL,'matched_lead_id',NULL,
      'matched_on',NULL,'is_mine',false,'collaboration_status','none');
  END IF;
  v_phone10:=right(v_digits,10);
  v_designation:=regexp_replace(lower(trim(COALESCE(NULLIF(trim(p_designation),''),'owner'))),'[\s-]+','_','g');
  v_is_pro:=v_designation=ANY(v_pro_types);

  SELECT count(*)::integer,
    COALESCE(bool_or(NOT (regexp_replace(lower(trim(COALESCE(NULLIF(trim(l.designation),''),'owner'))),
      '[\s-]+','_','g')=ANY(v_pro_types))),false)
  INTO v_count,v_has_non_pro
  FROM public.leads l
  WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
    AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
    AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
    AND length(regexp_replace(COALESCE(l.phone,''),'\D','','g'))>=10
    AND right(regexp_replace(COALESCE(l.phone,''),'\D','','g'),10)=v_phone10;

  IF v_count>0 THEN
    SELECT l.* INTO v_match FROM public.leads l
    WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
      AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
      AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
      AND length(regexp_replace(COALESCE(l.phone,''),'\D','','g'))>=10
      AND right(regexp_replace(COALESCE(l.phone,''),'\D','','g'),10)=v_phone10
    ORDER BY CASE WHEN regexp_replace(lower(trim(COALESCE(NULLIF(trim(l.designation),''),'owner'))),
      '[\s-]+','_','g')=ANY(v_pro_types) THEN 1 ELSE 0 END,l.created_at LIMIT 1;
    v_scope:='active'; v_matched_on:='phone';
    v_blocked:=v_has_non_pro OR NOT v_is_pro;
    IF v_has_non_pro THEN v_reason:='active_owner_exists';
    ELSIF v_is_pro THEN v_reason:='professional_multi_site_allowed';
    ELSE v_reason:='cannot_set_owner_with_existing_active_lead'; END IF;
  ELSE
    SELECT count(*)::integer INTO v_count FROM public.leads l
    WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
      AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
      AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
      AND length(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'))>=10
      AND right(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'),10)=v_phone10;
    IF v_count>0 THEN
      SELECT l.* INTO v_match FROM public.leads l
      WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
        AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
        AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
        AND length(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'))>=10
        AND right(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'),10)=v_phone10
      ORDER BY l.created_at LIMIT 1;
      v_scope:='active'; v_matched_on:='alternate_phone';
    ELSE
      SELECT count(*)::integer INTO v_count FROM public.leads l
      WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
        AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
        AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
        AND jsonb_typeof(l.additional_contacts)='array'
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(l.additional_contacts)='array' THEN l.additional_contacts ELSE '[]'::jsonb END
        ) c(value) WHERE (
          jsonb_typeof(c.value)='string'
          AND right(regexp_replace(c.value #>> '{}','\D','','g'),10)=v_phone10
        ) OR CASE WHEN jsonb_typeof(c.value)='object' THEN EXISTS(
          SELECT 1 FROM jsonb_each(c.value) e(key,value)
          WHERE lower(e.key) IN ('phone','mobile','number')
            AND right(regexp_replace(COALESCE(e.value #>> '{}',''),'\D','','g'),10)=v_phone10
        ) ELSE false END);
      IF v_count>0 THEN
        SELECT l.* INTO v_match FROM public.leads l
        WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
          AND lower(trim(COALESCE(l.status,''))) NOT IN ('lost','deleted')
          AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
          AND jsonb_typeof(l.additional_contacts)='array'
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(l.additional_contacts)='array' THEN l.additional_contacts ELSE '[]'::jsonb END
          ) c(value) WHERE (
            jsonb_typeof(c.value)='string'
            AND right(regexp_replace(c.value #>> '{}','\D','','g'),10)=v_phone10
          ) OR CASE WHEN jsonb_typeof(c.value)='object' THEN EXISTS(
            SELECT 1 FROM jsonb_each(c.value) e(key,value)
            WHERE lower(e.key) IN ('phone','mobile','number')
              AND right(regexp_replace(COALESCE(e.value #>> '{}',''),'\D','','g'),10)=v_phone10
          ) ELSE false END)
        ORDER BY l.created_at LIMIT 1;
        v_scope:='active'; v_matched_on:='additional_contacts';
      ELSE
        SELECT count(*)::integer INTO v_count FROM public.leads l
        WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
          AND lower(trim(COALESCE(l.status,'')))='lost'
          AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
          AND (
            right(regexp_replace(COALESCE(l.phone,''),'\D','','g'),10)=v_phone10
            OR right(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'),10)=v_phone10
            OR (jsonb_typeof(l.additional_contacts)='array' AND EXISTS(
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(l.additional_contacts)='array' THEN l.additional_contacts ELSE '[]'::jsonb END
              ) c(value) WHERE (
                jsonb_typeof(c.value)='string'
                AND right(regexp_replace(c.value #>> '{}','\D','','g'),10)=v_phone10
              ) OR CASE WHEN jsonb_typeof(c.value)='object' THEN EXISTS(
                SELECT 1 FROM jsonb_each(c.value) e(key,value)
                WHERE lower(e.key) IN ('phone','mobile','number')
                  AND right(regexp_replace(COALESCE(e.value #>> '{}',''),'\D','','g'),10)=v_phone10
              ) ELSE false END
            ))
          );
        IF v_count>0 THEN
          SELECT l.* INTO v_match FROM public.leads l
          WHERE l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
            AND lower(trim(COALESCE(l.status,'')))='lost'
            AND (p_exclude_lead_id IS NULL OR l.id<>p_exclude_lead_id)
            AND (
              right(regexp_replace(COALESCE(l.phone,''),'\D','','g'),10)=v_phone10
              OR right(regexp_replace(COALESCE(l.alternate_phone,''),'\D','','g'),10)=v_phone10
              OR (jsonb_typeof(l.additional_contacts)='array' AND EXISTS(
                SELECT 1 FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(l.additional_contacts)='array' THEN l.additional_contacts ELSE '[]'::jsonb END
                ) c(value) WHERE (
                  jsonb_typeof(c.value)='string'
                  AND right(regexp_replace(c.value #>> '{}','\D','','g'),10)=v_phone10
                ) OR CASE WHEN jsonb_typeof(c.value)='object' THEN EXISTS(
                  SELECT 1 FROM jsonb_each(c.value) e(key,value)
                  WHERE lower(e.key) IN ('phone','mobile','number')
                    AND right(regexp_replace(COALESCE(e.value #>> '{}',''),'\D','','g'),10)=v_phone10
                ) ELSE false END
              ))
            )
          ORDER BY l.created_at LIMIT 1;
          v_scope:='lost';
          v_matched_on:=CASE WHEN right(regexp_replace(COALESCE(v_match.phone,''),'\D','','g'),10)=v_phone10 THEN 'phone'
            WHEN right(regexp_replace(COALESCE(v_match.alternate_phone,''),'\D','','g'),10)=v_phone10 THEN 'alternate_phone'
            ELSE 'additional_contacts' END;
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_match.id IS NULL THEN
    RETURN jsonb_build_object('blocked',false,'reason',NULL,'match_count',0,'match_scope',NULL,
      'existing_designation',NULL,'assigned_to',NULL,'status',NULL,'matched_lead_id',NULL,
      'matched_on',NULL,'is_mine',false,'collaboration_status','none');
  END IF;

  v_is_mine:=public.is_assigned_to_me(v_match.assigned_to) OR public.is_assigned_to_me(v_match.created_by);
  IF v_is_mine OR public.is_admin() THEN v_collaboration_status:='owner';
  ELSIF EXISTS(SELECT 1 FROM public.lead_collaborators lc WHERE lc.lead_id=v_match.id AND lc.user_id=v_actor.user_id) THEN
    v_collaboration_status:='collaborator';
  ELSIF public.has_lead_task_or_collab_access(v_match.id) THEN v_collaboration_status:='task_access';
  ELSIF EXISTS(SELECT 1 FROM public.lead_collaboration_requests cr WHERE cr.lead_id=v_match.id
    AND cr.requester_user_id=v_actor.user_id AND cr.status='pending') THEN v_collaboration_status:='pending';
  ELSIF EXISTS(SELECT 1 FROM public.lead_collaboration_requests cr WHERE cr.lead_id=v_match.id
    AND cr.requester_user_id=v_actor.user_id AND cr.status='denied'
    AND cr.updated_at>=now()-interval '24 hours') THEN v_collaboration_status:='denied_cooldown';
  END IF;

  IF NOT public.is_working_staff_role(v_actor.role) AND v_actor.role <> 'service_role' THEN
    RETURN jsonb_build_object('blocked',v_blocked,'reason',v_reason,'match_count',v_count,'match_scope',v_scope);
  END IF;
  IF v_match.id IS NOT NULL AND (SELECT auth.uid()) IS NOT NULL THEN
    BEGIN
      SELECT btrim(p.full_name), picked.role
      INTO v_log_actor_name, v_log_actor_role
      FROM public.profiles p
      CROSS JOIN LATERAL (
        SELECT ur.role::text AS role
        FROM public.user_roles ur
        WHERE ur.user_id = p.id
        ORDER BY CASE ur.role::text
          WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 WHEN 'manager' THEN 3
          WHEN 'sales_user' THEN 4 WHEN 'field_agent' THEN 5 WHEN 'sales_viewer' THEN 6
          ELSE 99 END,
          ur.created_at, ur.id
        LIMIT 1
      ) picked
      WHERE p.id = (SELECT auth.uid())
        AND p.is_active IS TRUE
        AND NULLIF(btrim(p.full_name), '') IS NOT NULL
        AND lower(btrim(p.full_name)) NOT IN ('system', 'staff', 'unknown', '__unassigned__', 'automation')
        AND position('@' IN p.full_name) = 0
        AND btrim(p.full_name) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_working_staff_role(picked.role);

      IF v_log_actor_name IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM public.lead_action_attempts laa
           WHERE laa.user_id = (SELECT auth.uid())
             AND laa.lead_id = v_match.id
             AND laa.attempt_type = 'duplicate_phone_lookup'
             AND laa.matched_on IS NOT DISTINCT FROM v_matched_on
             AND laa.match_scope IS NOT DISTINCT FROM v_scope
             AND laa.created_at >= now() - interval '2 minutes'
         ) THEN
        INSERT INTO public.lead_action_attempts (
          lead_id, user_id, actor_name, actor_role, attempt_key, attempt_type,
          entry_source, outcome, blind_drop, matched_on, match_scope, stage_events
        ) VALUES (
          v_match.id, (SELECT auth.uid()), v_log_actor_name, v_log_actor_role,
          gen_random_uuid(), 'duplicate_phone_lookup', 'duplicate_gate', 'matched',
          (NOT v_is_mine AND v_collaboration_status NOT IN ('owner', 'collaborator', 'task_access')),
          v_matched_on, v_scope,
          jsonb_build_array(jsonb_build_object(
            'outcome', 'matched',
            'ts', now(),
            'matched_on', v_matched_on,
            'match_scope', v_scope,
            'blocked', v_blocked,
            'collaboration_status', v_collaboration_status
          ))
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'lead_action_attempts lookup log skipped: %', SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('blocked',v_blocked,'reason',v_reason,'match_count',v_count,
    'existing_designation',v_match.designation,'assigned_to',v_match.assigned_to,'status',v_match.status,
    'matched_lead_id',v_match.id,'match_scope',v_scope,'matched_on',v_matched_on,
    'is_mine',v_is_mine,'collaboration_status',v_collaboration_status);
END;
$function$;

REVOKE ALL ON FUNCTION public.check_active_lead_phone_duplicate(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_active_lead_phone_duplicate(text, text, uuid) TO authenticated, service_role;
