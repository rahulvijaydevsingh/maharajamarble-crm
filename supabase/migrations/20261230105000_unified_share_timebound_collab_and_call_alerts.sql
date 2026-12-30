SET LOCAL lock_timeout = '5s';

-- PR #192 Commit 1: time-bounded collaborator access, non-recursive task shares,
-- rich chat share cards, atomic CRM sharing, and collaborator-call alerts.

-- Part A: time-bound lead collaboration.
ALTER TABLE public.lead_collaborators
  ADD COLUMN IF NOT EXISTS expires_at timestamptz DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_lead_collaborators_user_lead_expires
  ON public.lead_collaborators (user_id, lead_id, expires_at);

CREATE OR REPLACE FUNCTION public.has_lead_task_or_collab_access(p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_name text;
  v_email text;
  v_role text;
BEGIN
  IF p_lead_id IS NULL OR v_uid IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    SELECT a.full_name, a.email, a.role
      INTO v_name, v_email, v_role
      FROM public.get_authenticated_active_actor() AS a
     LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN false;
  END;

  IF NOT public.is_working_staff_role(v_role) THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.leads AS l
     WHERE l.id = p_lead_id
       AND l.deleted_at IS NULL
       AND lower(COALESCE(l.status, '')) <> 'deleted'
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.lead_collaborators AS lc
     WHERE lc.lead_id = p_lead_id
       AND lc.user_id = v_uid
       AND (lc.expires_at IS NULL OR lc.expires_at > now())
  )
  OR EXISTS (
    SELECT 1
      FROM public.tasks AS t
     WHERE t.lead_id = p_lead_id
       AND t.is_deleted = false
       AND t.deleted_at IS NULL
       AND (
         lower(btrim(COALESCE(t.assigned_to, ''))) = lower(btrim(v_name))
         OR (
           v_email IS NOT NULL
           AND lower(btrim(COALESCE(t.assigned_to, ''))) = lower(btrim(v_email))
         )
       )
       AND (
         lower(btrim(COALESCE(t.status, ''))) NOT IN ('completed', 'cancelled')
         OR (t.completed_at IS NOT NULL AND t.completed_at >= now() - interval '7 days')
       )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.has_lead_task_or_collab_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_lead_task_or_collab_access(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_accessible_lead_ids()
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_name text;
  v_email text;
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    SELECT a.full_name, a.email, a.role
      INTO v_name, v_email, v_role
      FROM public.get_authenticated_active_actor() AS a
     LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;

  IF NOT public.is_working_staff_role(v_role) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT l.id
    FROM public.leads AS l
   WHERE l.deleted_at IS NULL
     AND lower(COALESCE(l.status, '')) <> 'deleted'
     AND (
       EXISTS (
         SELECT 1
           FROM public.lead_collaborators AS lc
          WHERE lc.lead_id = l.id
            AND lc.user_id = v_uid
            AND (lc.expires_at IS NULL OR lc.expires_at > now())
       )
       OR EXISTS (
         SELECT 1
           FROM public.tasks AS t
          WHERE t.lead_id = l.id
            AND t.is_deleted = false
            AND t.deleted_at IS NULL
            AND (
              lower(btrim(COALESCE(t.assigned_to, ''))) = lower(btrim(v_name))
              OR (
                v_email IS NOT NULL
                AND lower(btrim(COALESCE(t.assigned_to, ''))) = lower(btrim(v_email))
              )
            )
            AND (
              lower(btrim(COALESCE(t.status, ''))) NOT IN ('completed', 'cancelled')
              OR (t.completed_at IS NOT NULL AND t.completed_at >= now() - interval '7 days')
            )
       )
     );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_accessible_lead_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_accessible_lead_ids() TO authenticated;

-- Part B: task sharing without an RLS recursion path through public.tasks/leads.
-- INV-03 dual-actor directed-edge ownership: shared_by_user_id uuid +
-- recipient_user_id uuid mirror lead_collaboration_requests ownership semantics.
CREATE TABLE IF NOT EXISTS public.entity_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('lead', 'task')),
  entity_id uuid NOT NULL,
  shared_by_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  shared_by_name text NOT NULL,
  recipient_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  note text,
  is_urgent boolean NOT NULL DEFAULT false,
  grant_access boolean NOT NULL DEFAULT false,
  expires_at timestamptz DEFAULT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_entity_shares_recipient_entity
  ON public.entity_shares (recipient_user_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_entity_shares_entity_created
  ON public.entity_shares (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_entity_shares_sender_created
  ON public.entity_shares (shared_by_user_id, created_at DESC);

ALTER TABLE public.entity_shares ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS entity_shares_select_sender_or_recipient ON public.entity_shares;
CREATE POLICY entity_shares_select_sender_or_recipient
  ON public.entity_shares
  FOR SELECT
  TO authenticated
  USING (
    recipient_user_id = (SELECT auth.uid())
    OR shared_by_user_id = (SELECT auth.uid())
    OR public.is_admin()
  );

-- New public tables inherit broad project defaults; keep client access read-only.
REVOKE ALL ON TABLE public.entity_shares FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.entity_shares TO authenticated;

CREATE OR REPLACE FUNCTION public.has_shared_task_access(p_task_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT
    EXISTS (
      SELECT 1
        FROM public.profiles AS p
       WHERE p.id = (SELECT auth.uid())
         AND p.is_active IS TRUE
         AND EXISTS (
           SELECT 1
             FROM public.user_roles AS ur
            WHERE ur.user_id = p.id
              AND public.is_working_staff_role(ur.role::text)
         )
    )
    AND EXISTS (
      SELECT 1
        FROM public.entity_shares AS es
       WHERE es.entity_type = 'task'
         AND es.entity_id = p_task_id
         AND es.recipient_user_id = (SELECT auth.uid())
         AND es.grant_access IS TRUE
         AND (es.expires_at IS NULL OR es.expires_at > now())
    );
$function$;

REVOKE ALL ON FUNCTION public.has_shared_task_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_shared_task_access(uuid) TO authenticated;

DROP POLICY IF EXISTS "Users can view assigned or created tasks" ON public.tasks;
CREATE POLICY "Users can view assigned or created tasks"
  ON public.tasks
  FOR SELECT
  TO authenticated
  USING (
    is_assigned_to_me(assigned_to)
    OR is_assigned_to_me(created_by)
    OR is_admin()
    OR public.has_shared_task_access(id)
  );

-- Part C: structured share-card metadata. Keep the message_type CHECK intact.
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT NULL;

-- Part D: single/bulk share RPC. The readable content remains usable by old clients.
CREATE OR REPLACE FUNCTION public.share_crm_entities(
  p_entity_type text,
  p_entity_ids uuid[],
  p_recipient_user_ids uuid[],
  p_note text DEFAULT NULL,
  p_is_urgent boolean DEFAULT false,
  p_grant_access boolean DEFAULT false,
  p_expires_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor record;
  v_entity_type text;
  v_requested_entity_ids uuid[];
  v_requested_recipient_ids uuid[];
  v_active_recipient_ids uuid[];
  v_skipped_recipient_ids uuid[];
  v_authorized_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_items_for_message jsonb;
  v_recipient record;
  v_entity_id uuid;
  v_entity_label text;
  v_entity_assigned_to text;
  v_entity_created_by text;
  v_entity_lead_id uuid;
  v_collab_lead_id uuid;
  v_can_grant boolean;
  v_effective_grant boolean;
  v_any_grant_for_recipient boolean;
  v_access_grants_skipped integer := 0;
  v_item_count integer := 0;
  v_message_count integer := 0;
  v_notification_count integer := 0;
  v_entity_share_count integer := 0;
  v_conversation_id uuid;
  v_message_content text;
  v_item_labels text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_urgent boolean := COALESCE(p_is_urgent, false);
  v_grant_requested boolean := COALESCE(p_grant_access, false);
  v_recipient_id uuid;
  v_lock_key text;
  v_lead_owner_assigned_to text;
BEGIN
  SELECT a.*
    INTO v_actor
    FROM public.get_authenticated_active_actor() AS a
   LIMIT 1;

  IF v_actor.user_id IS NULL OR NOT public.is_working_staff_role(v_actor.role) THEN
    RAISE EXCEPTION 'An active working staff actor is required'
      USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(COALESCE(v_actor.full_name, '')), '') IS NULL
     OR position('@' IN v_actor.full_name) > 0
     OR v_actor.full_name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR lower(btrim(v_actor.full_name)) IN (
       'system', 'automation', 'unknown', 'deleted', 'deleted user',
       'anonymous', 'admin', 'administrator', 'service account',
       'staff', '__unassigned__', 'null', 'none', 'n/a', 'na'
     ) THEN
    RAISE EXCEPTION 'Canonical profiles.full_name attribution is required'
      USING ERRCODE = '42501';
  END IF;

  v_entity_type := lower(btrim(COALESCE(p_entity_type, '')));
  IF v_entity_type NOT IN ('lead', 'task') THEN
    RAISE EXCEPTION 'p_entity_type must be lead or task'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT requested_id ORDER BY requested_id), ARRAY[]::uuid[])
    INTO v_requested_entity_ids
    FROM unnest(COALESCE(p_entity_ids, ARRAY[]::uuid[])) AS requested(requested_id)
   WHERE requested_id IS NOT NULL;

  IF cardinality(v_requested_entity_ids) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Supply between 1 and 50 distinct non-null entity IDs'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT requested_id ORDER BY requested_id), ARRAY[]::uuid[])
    INTO v_requested_recipient_ids
    FROM unnest(COALESCE(p_recipient_user_ids, ARRAY[]::uuid[])) AS requested(requested_id)
   WHERE requested_id IS NOT NULL;

  IF cardinality(v_requested_recipient_ids) NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Supply between 1 and 25 distinct non-null recipient IDs'
      USING ERRCODE = '22023';
  END IF;

  IF v_grant_requested AND p_expires_at IS NOT NULL AND p_expires_at <= now() THEN
    RAISE EXCEPTION 'A requested access grant must expire in the future'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(requested_id ORDER BY requested_id), ARRAY[]::uuid[])
    INTO v_skipped_recipient_ids
    FROM unnest(v_requested_recipient_ids) AS requested(requested_id)
   WHERE requested_id = v_actor.user_id
      OR NOT EXISTS (
        SELECT 1
          FROM public.profiles AS p
         WHERE p.id = requested_id
           AND p.is_active IS TRUE
           AND EXISTS (
             SELECT 1
               FROM public.user_roles AS ur
              WHERE ur.user_id = p.id
                AND public.is_working_staff_role(ur.role::text)
           )
      );

  SELECT COALESCE(array_agg(p.id ORDER BY p.id), ARRAY[]::uuid[])
    INTO v_active_recipient_ids
    FROM public.profiles AS p
   WHERE p.id = ANY(v_requested_recipient_ids)
     AND p.id <> v_actor.user_id
     AND p.is_active IS TRUE
     AND EXISTS (
       SELECT 1
         FROM public.user_roles AS ur
        WHERE ur.user_id = p.id
          AND public.is_working_staff_role(ur.role::text)
     );

  IF cardinality(v_active_recipient_ids) = 0 THEN
    RAISE EXCEPTION 'No active, eligible recipient profiles were supplied'
      USING ERRCODE = '42501';
  END IF;

  -- Resolve only readable entities; inaccessible IDs are not enumerated in errors.
  FOREACH v_entity_id IN ARRAY v_requested_entity_ids
  LOOP
    v_entity_label := NULL;
    v_entity_assigned_to := NULL;
    v_entity_created_by := NULL;
    v_entity_lead_id := NULL;
    v_collab_lead_id := NULL;
    v_can_grant := false;

    IF v_entity_type = 'lead' THEN
      SELECT l.name, l.assigned_to, l.created_by
        INTO v_entity_label, v_entity_assigned_to, v_entity_created_by
        FROM public.leads AS l
       WHERE l.id = v_entity_id
         AND l.deleted_at IS NULL
         AND lower(COALESCE(l.status, '')) <> 'deleted'
         AND (
           public.is_admin()
           OR public.is_assigned_to_me(l.assigned_to)
           OR public.is_assigned_to_me(l.created_by)
           OR public.has_lead_task_or_collab_access(l.id)
         );

      IF FOUND THEN
        v_collab_lead_id := v_entity_id;
        v_can_grant := public.is_admin()
          OR v_actor.role = 'manager'
          OR public.is_lead_owner_or_admin(v_entity_id);

        v_authorized_items := v_authorized_items || jsonb_build_array(
          jsonb_build_object(
            'entity_id', v_entity_id,
            'label', v_entity_label,
            'lead_id', v_collab_lead_id,
            'can_grant', v_can_grant
          )
        );
      END IF;
    ELSE
      SELECT t.title, t.assigned_to, t.created_by,
             COALESCE(
               t.lead_id,
               CASE
                 WHEN lower(COALESCE(t.related_entity_type, '')) IN ('lead', 'leads')
                   THEN t.related_entity_id
                 ELSE NULL
               END
             )
        INTO v_entity_label, v_entity_assigned_to, v_entity_created_by, v_entity_lead_id
        FROM public.tasks AS t
       WHERE t.id = v_entity_id
         AND COALESCE(t.is_deleted, false) = false
         AND t.deleted_at IS NULL
         AND (
           public.is_admin()
           OR public.is_assigned_to_me(t.assigned_to)
           OR public.is_assigned_to_me(t.created_by)
           OR public.has_shared_task_access(t.id)
         );

      IF FOUND THEN
        IF v_entity_lead_id IS NOT NULL THEN
          SELECT l.id
            INTO v_collab_lead_id
            FROM public.leads AS l
           WHERE l.id = v_entity_lead_id
             AND l.deleted_at IS NULL
             AND lower(COALESCE(l.status, '')) <> 'deleted';
        END IF;

        v_can_grant := public.is_admin()
          OR v_actor.role = 'manager'
          OR CASE
            WHEN v_collab_lead_id IS NOT NULL
              THEN public.is_lead_owner_or_admin(v_collab_lead_id)
            ELSE public.is_assigned_to_me(v_entity_assigned_to)
              OR public.is_assigned_to_me(v_entity_created_by)
          END;

        v_authorized_items := v_authorized_items || jsonb_build_array(
          jsonb_build_object(
            'entity_id', v_entity_id,
            'label', v_entity_label,
            'lead_id', v_collab_lead_id,
            'can_grant', v_can_grant
          )
        );
      END IF;
    END IF;
  END LOOP;

  v_item_count := jsonb_array_length(v_authorized_items);
  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'No requested entities are accessible to this actor'
      USING ERRCODE = '42501';
  END IF;

  SELECT string_agg(COALESCE(items.item->>'label', v_entity_type), ', ' ORDER BY items.ordinality)
    INTO v_item_labels
    FROM jsonb_array_elements(v_authorized_items) WITH ORDINALITY AS items(item, ordinality);

  FOREACH v_recipient_id IN ARRAY v_active_recipient_ids
  LOOP
    SELECT p.id, p.full_name, p.email
      INTO v_recipient
      FROM public.profiles AS p
     WHERE p.id = v_recipient_id
       AND p.is_active IS TRUE
     LIMIT 1;

    IF v_recipient.id IS NULL THEN
      CONTINUE;
    END IF;

    v_items_for_message := '[]'::jsonb;
    v_any_grant_for_recipient := false;

    FOR v_item IN
      SELECT items.item
        FROM jsonb_array_elements(v_authorized_items) AS items(item)
    LOOP
      v_entity_id := (v_item->>'entity_id')::uuid;
      v_collab_lead_id := NULLIF(v_item->>'lead_id', '')::uuid;
      v_can_grant := COALESCE((v_item->>'can_grant')::boolean, false);
      v_effective_grant := v_grant_requested AND v_can_grant;

      IF v_grant_requested AND NOT v_can_grant THEN
        v_access_grants_skipped := v_access_grants_skipped + 1;
      END IF;

      INSERT INTO public.entity_shares (
        entity_type, entity_id, shared_by_user_id, shared_by_name,
        recipient_user_id, note, is_urgent, grant_access, expires_at
      )
      VALUES (
        v_entity_type, v_entity_id, v_actor.user_id, v_actor.full_name,
        v_recipient.id, v_note, v_urgent, v_effective_grant,
        CASE WHEN v_effective_grant THEN p_expires_at ELSE NULL END
      );

      v_entity_share_count := v_entity_share_count + 1;
      v_any_grant_for_recipient := v_any_grant_for_recipient OR v_effective_grant;

      IF v_effective_grant AND v_collab_lead_id IS NOT NULL THEN
        SELECT l.assigned_to
          INTO v_lead_owner_assigned_to
          FROM public.leads AS l
         WHERE l.id = v_collab_lead_id;

        -- The assigned owner already has direct access; do not duplicate them as a collaborator.
        IF NULLIF(btrim(COALESCE(v_lead_owner_assigned_to, '')), '') IS NULL
           OR (
             lower(btrim(v_lead_owner_assigned_to)) <> lower(btrim(COALESCE(v_recipient.full_name, '')))
             AND lower(btrim(v_lead_owner_assigned_to)) <> lower(btrim(COALESCE(v_recipient.email, '')))
           ) THEN
          INSERT INTO public.lead_collaborators (
            lead_id, user_id, role_tag, added_by_user_id, added_by_name, expires_at
          )
          VALUES (
            v_collab_lead_id, v_recipient.id, 'collaborator',
            v_actor.user_id, v_actor.full_name, p_expires_at
          )
          ON CONFLICT (lead_id, user_id)
          DO UPDATE SET
            role_tag = public.lead_collaborators.role_tag,
            added_by_user_id = CASE
              WHEN public.lead_collaborators.expires_at IS NOT NULL
                THEN EXCLUDED.added_by_user_id
              ELSE public.lead_collaborators.added_by_user_id
            END,
            added_by_name = CASE
              WHEN public.lead_collaborators.expires_at IS NOT NULL
                THEN EXCLUDED.added_by_name
              ELSE public.lead_collaborators.added_by_name
            END,
            expires_at = CASE
              WHEN public.lead_collaborators.expires_at IS NULL
                THEN public.lead_collaborators.expires_at
              WHEN EXCLUDED.expires_at IS NULL THEN NULL
              ELSE GREATEST(public.lead_collaborators.expires_at, EXCLUDED.expires_at)
            END;
        END IF;
      END IF;

      INSERT INTO public.staff_activity_log (
        user_id, user_email, action_type, action_description,
        entity_type, entity_id, metadata
      )
      VALUES (
        v_actor.user_id,
        COALESCE(v_actor.email, ''),
        'crm_entity_shared',
        format(
          'Shared %s "%s" with %s.',
          v_entity_type,
          COALESCE(v_item->>'label', 'CRM item'),
          COALESCE(NULLIF(btrim(v_recipient.full_name), ''), 'a staff member')
        ),
        v_entity_type,
        v_entity_id,
        jsonb_build_object(
          'share_kind', 'crm_share',
          'recipient_user_id', v_recipient.id,
          'is_urgent', v_urgent,
          'access_granted', v_effective_grant,
          'expires_at', CASE WHEN v_effective_grant THEN p_expires_at ELSE NULL END,
          'note', v_note
        )
      );

      IF v_entity_type = 'lead' THEN
        INSERT INTO public.activity_log (
          lead_id, activity_type, activity_category, user_id, user_name,
          title, description, metadata, is_manual, is_editable,
          related_entity_type, related_entity_id
        )
        VALUES (
          v_entity_id,
          'field_update',
          'system',
          v_actor.user_id::text,
          v_actor.full_name,
          'Lead shared',
          format(
            'Lead shared with %s. Access granted: %s.',
            COALESCE(NULLIF(btrim(v_recipient.full_name), ''), 'a staff member'),
            v_effective_grant
          ),
          jsonb_build_object(
            'share_kind', 'crm_share',
            'recipient_user_id', v_recipient.id,
            'access_granted', v_effective_grant,
            'expires_at', CASE WHEN v_effective_grant THEN p_expires_at ELSE NULL END,
            'note', v_note
          ),
          false,
          false,
          'lead',
          v_entity_id
        );
      END IF;

      v_items_for_message := v_items_for_message || jsonb_build_array(
        jsonb_build_object(
          'entity_type', v_entity_type,
          'entity_id', v_entity_id,
          'label', v_item->>'label',
          'access_granted', v_effective_grant,
          'expires_at', CASE WHEN v_effective_grant THEN p_expires_at ELSE NULL END
        )
      );
    END LOOP;

    -- Lock a normalized participant pair before lookup/insert, including reverse order.
    v_lock_key := LEAST(v_actor.user_id::text, v_recipient.id::text)
      || ':' || GREATEST(v_actor.user_id::text, v_recipient.id::text);
    PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));

    SELECT c.id
      INTO v_conversation_id
      FROM public.conversations AS c
     WHERE (c.participant_1 = v_actor.user_id AND c.participant_2 = v_recipient.id)
        OR (c.participant_1 = v_recipient.id AND c.participant_2 = v_actor.user_id)
     ORDER BY c.created_at, c.id
     LIMIT 1
     FOR UPDATE;

    IF v_conversation_id IS NULL THEN
      INSERT INTO public.conversations (
        participant_1, participant_2, last_message_at, updated_at
      )
      VALUES (v_actor.user_id, v_recipient.id, now(), now())
      RETURNING id INTO v_conversation_id;
    ELSE
      UPDATE public.conversations
         SET last_message_at = now(), updated_at = now()
       WHERE id = v_conversation_id;
    END IF;

    v_message_content :=
      CASE WHEN v_urgent THEN 'Special Attention: ' ELSE '' END
      || v_actor.full_name || ' shared '
      || CASE
           WHEN v_item_count = 1 THEN CASE WHEN v_entity_type = 'lead' THEN 'a lead' ELSE 'a task' END
           ELSE v_item_count::text || ' ' || CASE WHEN v_entity_type = 'lead' THEN 'leads' ELSE 'tasks' END
         END
      || ' with you. Items: ' || v_item_labels || '.';
    IF v_note IS NOT NULL THEN
      v_message_content := v_message_content || ' Note: ' || v_note;
    END IF;

    INSERT INTO public.messages (
      conversation_id, sender_id, content, message_type, metadata
    )
    VALUES (
      v_conversation_id,
      v_actor.user_id,
      v_message_content,
      'text',
      jsonb_build_object(
        'kind', 'crm_share',
        'entity_type', v_entity_type,
        'is_urgent', v_urgent,
        'note', v_note,
        'access_granted', v_any_grant_for_recipient,
        'expires_at', CASE WHEN v_any_grant_for_recipient THEN p_expires_at ELSE NULL END,
        'shared_by_name', v_actor.full_name,
        'items', v_items_for_message
      )
    );
    v_message_count := v_message_count + 1;

    INSERT INTO public.notifications (
      user_id, title, message, type, priority, entity_type, entity_id
    )
    VALUES (
      v_recipient.id::text,
      CASE
        WHEN v_item_count = 1 AND v_entity_type = 'lead' THEN
          CASE WHEN v_urgent THEN 'Special Attention: Lead shared with you' ELSE 'Lead shared with you' END
        WHEN v_item_count = 1 AND v_entity_type = 'task' THEN
          CASE WHEN v_urgent THEN 'Special Attention: Task shared with you' ELSE 'Task shared with you' END
        WHEN v_entity_type = 'lead' THEN
          (CASE WHEN v_urgent THEN 'Special Attention: ' ELSE '' END)
          || v_item_count::text || ' leads shared with you'
        ELSE
          (CASE WHEN v_urgent THEN 'Special Attention: ' ELSE '' END)
          || v_item_count::text || ' tasks shared with you'
      END,
      v_message_content,
      CASE WHEN v_urgent THEN 'warning' ELSE 'info' END,
      CASE WHEN v_urgent THEN 'urgent' ELSE 'normal' END,
      CASE WHEN v_item_count = 1 THEN v_entity_type ELSE 'conversation' END,
      CASE
        WHEN v_item_count = 1 THEN (v_authorized_items -> 0 ->> 'entity_id')::uuid
        ELSE v_conversation_id
      END
    );
    v_notification_count := v_notification_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'entity_type', v_entity_type,
    'shared_entity_count', v_item_count,
    'recipient_count', cardinality(v_active_recipient_ids),
    'skipped_recipient_count', cardinality(v_skipped_recipient_ids),
    'skipped_recipient_ids', to_jsonb(v_skipped_recipient_ids),
    'access_grants_skipped', v_access_grants_skipped,
    'entity_share_count', v_entity_share_count,
    'message_count', v_message_count,
    'notification_count', v_notification_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.share_crm_entities(text, uuid[], uuid[], text, boolean, boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.share_crm_entities(text, uuid[], uuid[], text, boolean, boolean, timestamptz) TO authenticated;

-- Part E: notify the assigned lead owner about another staff member's call/outcome.
CREATE OR REPLACE FUNCTION public.notify_lead_owner_on_collaborator_call()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_lead_id uuid;
  v_lead_name text;
  v_assigned_to text;
  v_owner_id uuid;
  v_owner_full_name text;
  v_owner_email text;
  v_actor_name text;
BEGIN
  v_lead_id := COALESCE(
    NEW.lead_id,
    CASE
      WHEN lower(COALESCE(NEW.related_entity_type, '')) IN ('lead', 'leads')
        THEN NEW.related_entity_id
      ELSE NULL
    END
  );

  IF v_lead_id IS NULL
     OR lower(COALESCE(NEW.activity_type, '')) NOT IN (
       'phone_call', 'task_outcome_recorded', 'task_completed', 'task_rescheduled'
     )
     OR NEW.user_id IS NULL
     OR COALESCE(NEW.metadata->>'cross_owner_drop', '') = 'true'
     OR COALESCE(NEW.metadata->>'blind_drop', '') = 'true' THEN
    RETURN NEW;
  END IF;

  SELECT l.name, l.assigned_to
    INTO v_lead_name, v_assigned_to
    FROM public.leads AS l
   WHERE l.id = v_lead_id
     AND l.deleted_at IS NULL
     AND lower(COALESCE(l.status, '')) <> 'deleted'
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT p.id, p.full_name, p.email
    INTO v_owner_id, v_owner_full_name, v_owner_email
    FROM public.profiles AS p
   WHERE p.is_active IS TRUE
     AND (
       lower(btrim(COALESCE(p.full_name, ''))) = lower(btrim(COALESCE(v_assigned_to, '')))
       OR lower(btrim(COALESCE(p.email, ''))) = lower(btrim(COALESCE(v_assigned_to, '')))
     )
   ORDER BY
     CASE
       WHEN lower(btrim(COALESCE(p.full_name, ''))) = lower(btrim(COALESCE(v_assigned_to, ''))) THEN 0
       ELSE 1
     END,
     p.created_at NULLS LAST,
     p.id
   LIMIT 1;

  v_actor_name := COALESCE(NULLIF(btrim(NEW.user_name), ''), 'A staff member');

  IF v_owner_id IS NOT NULL
     AND lower(btrim(COALESCE(NEW.user_id, ''))) <> lower(v_owner_id::text)
     AND lower(btrim(COALESCE(NEW.user_id, ''))) <> lower(btrim(COALESCE(v_owner_email, '')))
     AND lower(btrim(COALESCE(NEW.user_name, ''))) <> lower(btrim(COALESCE(v_owner_full_name, '')))
     AND NOT EXISTS (
       SELECT 1
         FROM public.notifications AS n
        WHERE n.user_id = v_owner_id::text
          AND n.entity_type = 'lead'
          AND n.entity_id = v_lead_id
          AND n.title = 'Collaborator activity on your lead'
          AND n.created_at >= now() - interval '10 seconds'
     ) THEN
    INSERT INTO public.notifications (
      user_id, title, message, type, priority, entity_type, entity_id
    )
    VALUES (
      v_owner_id::text,
      'Collaborator activity on your lead',
      format('%s logged a call or task outcome on your lead "%s".', v_actor_name, v_lead_name),
      'info',
      'normal',
      'lead',
      v_lead_id
    );
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.notify_lead_owner_on_collaborator_call() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_lead_owner_on_collaborator_call ON public.activity_log;
CREATE TRIGGER trg_notify_lead_owner_on_collaborator_call
  AFTER INSERT ON public.activity_log
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_lead_owner_on_collaborator_call();
