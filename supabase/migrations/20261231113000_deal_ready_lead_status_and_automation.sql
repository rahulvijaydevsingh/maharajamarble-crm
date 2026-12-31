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

  IF v_option_id IS NOT NULL THEN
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
      'When a lead-linked task is marked Deal Ready with convert_to_deal as its next action, mark the lead Deal Ready, create a delivery/conversion task, and notify managers.',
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
            'skip_if_current_values', jsonb_build_array('won', 'lost', 'deleted')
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
