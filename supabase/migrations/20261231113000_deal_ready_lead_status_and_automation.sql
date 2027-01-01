SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
  v_option_id uuid;
BEGIN
  -- Part A: resolve the lead-status option dynamically. The live schema stores
  -- this reference in control_panel_option_values.field_id.
  SELECT id
    INTO v_option_id
    FROM public.control_panel_options
   WHERE module_name = 'leads'
     AND field_name = 'status'
   LIMIT 1;

  IF v_option_id IS NULL THEN
    RAISE WARNING 'Deal Ready lead status was not seeded: leads.status control-panel option was not found.';
  ELSE
    IF NOT EXISTS (
      SELECT 1
        FROM public.control_panel_option_values
       WHERE field_id = v_option_id
         AND value = 'deal_ready'
    ) THEN
      -- Both Preview and Production have no unique constraint on
      -- (field_id, sort_order), so this one-step shift is collision-safe.
      UPDATE public.control_panel_option_values
         SET sort_order = sort_order + 1
       WHERE field_id = v_option_id
         AND sort_order >= 4;

      INSERT INTO public.control_panel_option_values (
        field_id,
        value,
        label,
        color,
        is_active,
        is_default,
        sort_order
      )
      VALUES (
        v_option_id,
        'deal_ready',
        'Deal Ready',
        '#14B8A6',
        true,
        false,
        4
      );
    ELSE
      -- Repair the canonical label/active flag without moving an existing row.
      UPDATE public.control_panel_option_values
         SET label = 'Deal Ready',
             is_active = true
       WHERE field_id = v_option_id
         AND value = 'deal_ready'
         AND (
           label IS DISTINCT FROM 'Deal Ready'
           OR is_active IS DISTINCT FROM true
         );
    END IF;
  END IF;

  -- Part B: seed the workflow rule exactly once.
  IF NOT EXISTS (
    SELECT 1
      FROM public.automation_rules
     WHERE rule_name = 'Task Deal Ready → Lead Deal Ready + Delivery Task'
  ) THEN
    INSERT INTO public.automation_rules (
      rule_name,
      description,
      entity_type,
      trigger_type,
      trigger_config,
      actions,
      is_active,
      execution_limit,
      execution_order
    )
    VALUES (
      'Task Deal Ready → Lead Deal Ready + Delivery Task',
      'When a lead-linked task is marked Completed while Deal Ready with convert_to_deal as its next action, mark the lead Deal Ready, create a delivery/conversion task, and notify managers.',
      'tasks',
      'field_change',
      jsonb_build_object(
        'condition_logic', 'and',
        'conditions', jsonb_build_array(
          jsonb_build_object(
            'id', gen_random_uuid()::text,
            'triggerType', 'field_change',
            'triggerConfig', jsonb_build_object(
              'when', 'field_matches',
              'field', 'lead_id',
              'operator', 'is_not_empty',
              'value', ''
            )
          ),
          jsonb_build_object(
            'id', gen_random_uuid()::text,
            'triggerType', 'field_change',
            'triggerConfig', jsonb_build_object(
              'when', 'field_changes_to',
              'field', 'status',
              'operator', 'equals',
              'value', 'Completed'
            )
          ),
          jsonb_build_object(
            'id', gen_random_uuid()::text,
            'triggerType', 'field_change',
            'triggerConfig', jsonb_build_object(
              'when', 'field_matches',
              'field', 'deal_ready',
              'operator', 'equals',
              'value', 'true'
            )
          ),
          jsonb_build_object(
            'id', gen_random_uuid()::text,
            'triggerType', 'field_change',
            'triggerConfig', jsonb_build_object(
              'when', 'field_matches',
              'field', 'next_action_type',
              'operator', 'equals',
              'value', 'convert_to_deal'
            )
          )
        )
      ),
      jsonb_build_array(
        jsonb_build_object(
          'id', gen_random_uuid()::text,
          'type', 'update_field',
          'order', 0,
          'config', jsonb_build_object(
            'target', 'related_record',
            'related_entity_type', 'leads',
            'related_entity_field', 'lead_id',
            'field', 'status',
            'value', 'deal_ready',
            'skip_if_current_values', jsonb_build_array('won', 'lost', 'pending_lost', 'deleted')
          )
        ),
        jsonb_build_object(
          'id', gen_random_uuid()::text,
          'type', 'create_task',
          'order', 1,
          'config', jsonb_build_object(
            'title', 'Delivery / Convert to Customer: {{lead_name}}',
            'type', 'material_delivery',
            'priority', 'High',
            'assigned_to_type', 'lead_owner',
            'due_date_type', 'relative',
            'due_date_offset', 1,
            'due_date_offset_unit', 'days',
            'reminder', true,
            'link_to_lead', true
          )
        ),
        jsonb_build_object(
          'id', gen_random_uuid()::text,
          'type', 'send_notification',
          'order', 2,
          'config', jsonb_build_object(
            'title', 'Deal Ready: {{lead_name}}',
            'message', '{{lead_name}} is Deal Ready and awaiting delivery / customer conversion.',
            'priority', 'important',
            'recipients', jsonb_build_array('manager'),
            'include_link', true,
            'notification_type', 'in_app'
          )
        )
      ),
      true,
      'unlimited',
      10
    );
  END IF;
END;
$migration$;

-- Part C: narrowly scoped, anti-spoofing notification RPC for assigned staff.
CREATE OR REPLACE FUNCTION public.notify_assigned_staff(
  p_entity_type text,
  p_entity_id uuid,
  p_recipient_identifier text,
  p_title text,
  p_message text,
  p_type text DEFAULT 'info',
  p_priority text DEFAULT 'normal'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor record;
  v_entity_type text := lower(btrim(COALESCE(p_entity_type, '')));
  v_type text := lower(btrim(COALESCE(p_type, 'info')));
  v_priority text := lower(btrim(COALESCE(p_priority, 'normal')));
  v_recipient_identifier text := btrim(COALESCE(p_recipient_identifier, ''));
  v_recipient_id uuid;
BEGIN
  SELECT a.user_id, a.full_name, a.email, a.role
    INTO v_actor
    FROM public.get_authenticated_active_actor() AS a
   LIMIT 1;

  IF v_actor.user_id IS NULL
     OR NOT public.is_working_staff_role(v_actor.role) THEN
    RAISE EXCEPTION 'Active working staff authentication is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_entity_type NOT IN ('lead', 'leave_request')
     OR v_type NOT IN ('info', 'success', 'warning', 'error', 'automation')
     OR v_priority NOT IN ('normal', 'important', 'urgent')
     OR NULLIF(btrim(COALESCE(p_title, '')), '') IS NULL
     OR char_length(p_title) > 200
     OR NULLIF(btrim(COALESCE(p_message, '')), '') IS NULL
     OR char_length(p_message) > 1000
     OR p_entity_id IS NULL
     OR NULLIF(v_recipient_identifier, '') IS NULL THEN
    RAISE EXCEPTION 'Invalid notification arguments'
      USING ERRCODE = '22023';
  END IF;

  -- Prefer an exact UUID, then a canonical full name, then an email address.
  SELECT p.id
    INTO v_recipient_id
    FROM public.profiles AS p
   WHERE p.is_active IS TRUE
     AND (
       p.id::text = v_recipient_identifier
       OR lower(btrim(COALESCE(p.full_name, ''))) = lower(v_recipient_identifier)
       OR lower(btrim(COALESCE(p.email, ''))) = lower(v_recipient_identifier)
     )
   ORDER BY CASE
     WHEN p.id::text = v_recipient_identifier THEN 1
     WHEN lower(btrim(COALESCE(p.full_name, ''))) = lower(v_recipient_identifier) THEN 2
     WHEN lower(btrim(COALESCE(p.email, ''))) = lower(v_recipient_identifier) THEN 3
     ELSE 4
   END,
   p.id
   LIMIT 1;

  IF v_recipient_id IS NULL OR v_recipient_id = v_actor.user_id THEN
    RETURN jsonb_build_object(
      'success', true,
      'sent', false,
      'reason', 'self_or_inactive'
    );
  END IF;

  IF v_entity_type = 'lead' THEN
    -- Both caller access and assignment-to-recipient must be true.
    IF NOT EXISTS (
      SELECT 1
        FROM public.leads AS l
        JOIN public.profiles AS recipient
          ON recipient.id = v_recipient_id
       WHERE l.id = p_entity_id
         AND l.deleted_at IS NULL
         AND lower(COALESCE(l.status, '')) <> 'deleted'
         AND (
           public.is_admin()
           OR public.is_assigned_to_me(l.created_by)
           OR public.is_assigned_to_me(l.assigned_to)
           OR public.has_lead_task_or_collab_access(l.id)
         )
         AND (
           (
             NULLIF(btrim(COALESCE(recipient.full_name, '')), '') IS NOT NULL
             AND lower(btrim(COALESCE(l.assigned_to, ''))) =
                 lower(btrim(recipient.full_name))
           )
           OR
           (
             NULLIF(btrim(COALESCE(recipient.email, '')), '') IS NOT NULL
             AND lower(btrim(COALESCE(l.assigned_to, ''))) =
                 lower(btrim(recipient.email))
           )
         )
    ) THEN
      RAISE EXCEPTION 'Lead access or assigned recipient verification failed'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT (public.is_admin() OR lower(btrim(v_actor.role)) = 'manager') THEN
      RAISE EXCEPTION 'Only admins or managers may notify leave-request staff'
        USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM public.leave_requests AS lr
       WHERE lr.id = p_entity_id
         AND lr.staff_id = v_recipient_id
    ) THEN
      RAISE EXCEPTION 'Leave-request recipient verification failed'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.notifications (
    user_id,
    title,
    message,
    type,
    priority,
    entity_type,
    entity_id
  )
  VALUES (
    v_recipient_id::text,
    p_title,
    p_message,
    v_type,
    v_priority,
    v_entity_type,
    p_entity_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'sent', true,
    'recipient_user_id', v_recipient_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.notify_assigned_staff(text, uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_assigned_staff(text, uuid, text, text, text, text, text) TO authenticated;
