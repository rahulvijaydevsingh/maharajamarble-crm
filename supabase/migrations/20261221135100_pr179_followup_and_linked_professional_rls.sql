SET LOCAL lock_timeout = '5s';

-- N-01: preserve existing task-link guards and allow the active lead creator
-- to attach an initial follow-up task when the lead is still available.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef('public.enforce_task_lead_link_access()'::regprocedure);
  IF position('public.is_assigned_to_me(l.created_by)' IN v_definition) > 0 THEN
    RETURN;
  END IF;
  v_old := 'OR public.has_lead_task_or_collab_access(NEW.lead_id) THEN RETURN NEW; END IF;';
  v_new := $replacement$OR EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = NEW.lead_id
        AND l.deleted_at IS NULL
        AND lower(COALESCE(l.status, '')) <> 'deleted'
        AND public.is_assigned_to_me(l.created_by)
    )
    OR public.has_lead_task_or_collab_access(NEW.lead_id) THEN RETURN NEW; END IF;$replacement$;
  IF position(v_old IN v_definition) = 0 THEN
    RAISE EXCEPTION 'N-01 guard anchor not found in enforce_task_lead_link_access()';
  END IF;
  EXECUTE replace(v_definition, v_old, v_new);
END;
$migration$;

REVOKE ALL ON FUNCTION public.enforce_task_lead_link_access() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_task_lead_link_access() TO service_role;

-- N-02: append only the owner-approved manager permission.
UPDATE public.custom_role_permissions
SET permissions = array_append(permissions, 'professionals.bulk_actions')
WHERE role = 'manager'
  AND NOT ('professionals.bulk_actions' = ANY(permissions));

-- F-02: replace only the Plus Code write predicate; pg_get_functiondef keeps
-- the existing signature, behavior, body, SECURITY DEFINER and search_path.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'public.log_cross_owner_lead_activity(uuid,text,text,text,jsonb,jsonb,boolean,text,text,timestamp with time zone)'::regprocedure
  );
  IF position('IN (''clean'', ''amber'')' IN v_definition) > 0 THEN
    RETURN;
  END IF;
  v_old := $old$AND lower(btrim(COALESCE(p_metadata->'location_audit'->>'audit_severity',''))) <> 'red';$old$;
  v_new := $new$AND lower(btrim(COALESCE(p_metadata->'location_audit'->>'audit_severity',''))) <> 'red'
      AND (
        v_access
        OR (
          p_activity_type = 'site_visit'
          AND p_metadata IS NOT NULL
          AND jsonb_typeof(p_metadata->'location_audit') = 'object'
          AND lower(btrim(COALESCE(p_metadata->'location_audit'->>'audit_severity', ''))) IN ('clean', 'amber')
        )
      );$new$;
  IF position(v_old IN v_definition) = 0 THEN
    RAISE EXCEPTION 'F-02 guard anchor not found in log_cross_owner_lead_activity()';
  END IF;
  EXECUTE replace(v_definition, v_old, v_new);
END;
$migration$;

REVOKE ALL ON FUNCTION public.log_cross_owner_lead_activity(
  uuid,text,text,text,jsonb,jsonb,boolean,text,text,timestamp with time zone
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_cross_owner_lead_activity(
  uuid,text,text,text,jsonb,jsonb,boolean,text,text,timestamp with time zone
) TO authenticated;

-- Track 1: keep each junction policy distinct and preserve the existing lead
-- owner/creator/admin checks while requiring professional visibility on writes.
DROP POLICY IF EXISTS "Users can view lead_professionals for accessible leads" ON public.lead_professionals;
CREATE POLICY "Users can view lead_professionals for accessible leads"
ON public.lead_professionals
FOR SELECT
TO authenticated
USING (
  public.is_admin()
  OR EXISTS (
    SELECT 1
    FROM public.leads l
    WHERE l.id = lead_professionals.lead_id
      AND (public.is_assigned_to_me(l.assigned_to) OR public.is_assigned_to_me(l.created_by))
  )
  OR public.has_lead_task_or_collab_access(lead_id)
);

DROP POLICY IF EXISTS "Users can insert lead_professionals for accessible leads" ON public.lead_professionals;
CREATE POLICY "Users can insert lead_professionals for accessible leads"
ON public.lead_professionals
FOR INSERT
TO public
WITH CHECK (
  (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = lead_professionals.lead_id
        AND (public.is_assigned_to_me(l.assigned_to) OR public.is_assigned_to_me(l.created_by))
    )
  )
  AND (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.professionals p
      WHERE p.id = lead_professionals.professional_id
    )
  )
);

DROP POLICY IF EXISTS "Users can update lead_professionals for accessible leads" ON public.lead_professionals;
CREATE POLICY "Users can update lead_professionals for accessible leads"
ON public.lead_professionals
FOR UPDATE
TO public
USING (
  public.is_admin()
  OR EXISTS (
    SELECT 1
    FROM public.leads l
    WHERE l.id = lead_professionals.lead_id
      AND (public.is_assigned_to_me(l.assigned_to) OR public.is_assigned_to_me(l.created_by))
  )
)
WITH CHECK (
  (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = lead_professionals.lead_id
        AND (public.is_assigned_to_me(l.assigned_to) OR public.is_assigned_to_me(l.created_by))
    )
  )
  AND (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.professionals p
      WHERE p.id = lead_professionals.professional_id
    )
  )
);

-- The SECURITY DEFINER helper reads the junction table as its owner,
-- avoiding a second evaluation of its SELECT policy while retaining lead-scoped access.
CREATE OR REPLACE FUNCTION public.can_view_linked_professional(p_professional_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF p_professional_id IS NULL OR (SELECT auth.uid()) IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.lead_professionals lp
    JOIN public.leads l ON l.id = lp.lead_id
    WHERE lp.professional_id = p_professional_id
      AND l.deleted_at IS NULL
      AND lower(COALESCE(l.status, '')) <> 'deleted'
      AND (
        public.is_assigned_to_me(l.assigned_to)
        OR public.is_assigned_to_me(l.created_by)
        OR public.has_lead_task_or_collab_access(lp.lead_id)
      )
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.can_view_linked_professional(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_linked_professional(uuid) TO authenticated;

DROP POLICY IF EXISTS "Users can view assigned professionals" ON public.professionals;
CREATE POLICY "Users can view assigned professionals"
ON public.professionals
FOR SELECT
TO authenticated
USING (
  public.is_assigned_to_me(assigned_to)
  OR public.is_assigned_to_me(created_by)
  OR public.is_admin()
  OR public.can_view_linked_professional(id)
);

-- RLS-protected Realtime DELETE events expose only the primary key id.
-- Subscribers therefore listen without a lead_id filter and match deleted
-- links against ids loaded by each open lead profile.
ALTER TABLE public.lead_professionals REPLICA IDENTITY FULL;

-- Idempotently publish the junction table for Realtime subscribers.
DO $publication$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'lead_professionals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lead_professionals;
  END IF;
END;
$publication$;
