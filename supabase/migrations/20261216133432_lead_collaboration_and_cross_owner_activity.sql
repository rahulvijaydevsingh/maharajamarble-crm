BEGIN;
SET LOCAL lock_timeout = '5s';

UPDATE public.leads
   SET assigned_to = 'Unassigned'
 WHERE assigned_to IS NOT NULL
   AND btrim(assigned_to) = '';

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'leads_assigned_to_not_blank'
       AND conrelid = 'public.leads'::regclass
  ) THEN
    ALTER TABLE public.leads
      ADD CONSTRAINT leads_assigned_to_not_blank
      CHECK (assigned_to IS NULL OR btrim(assigned_to) <> '');
  END IF;
END;
$constraint$;

CREATE TABLE IF NOT EXISTS public.lead_collaborators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role_tag text NOT NULL DEFAULT 'collaborator'
    CHECK (role_tag IN ('collaborator','field_support','showroom_assist')),
  added_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  added_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_lead_collaborators_lead_user UNIQUE (lead_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_lead_collaborators_user_lead
  ON public.lead_collaborators(user_id,lead_id);
ALTER TABLE public.lead_collaborators ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.lead_collaborators TO authenticated;

CREATE TABLE IF NOT EXISTS public.lead_collaboration_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  requester_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  requester_name text NOT NULL,
  message text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','denied','cancelled')),
  reviewed_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_by_name text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_collab_requests_one_pending
  ON public.lead_collaboration_requests(lead_id,requester_user_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_lead_collab_requests_lead_status
  ON public.lead_collaboration_requests(lead_id,status);
CREATE INDEX IF NOT EXISTS idx_lead_collab_requests_requester_status
  ON public.lead_collaboration_requests(requester_user_id,status);
ALTER TABLE public.lead_collaboration_requests ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.lead_collaboration_requests TO authenticated;

CREATE INDEX IF NOT EXISTS idx_tasks_active_lead_assignee
  ON public.tasks(lead_id,assigned_to)
  WHERE is_deleted=false AND lead_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.get_authenticated_active_actor()
RETURNS TABLE(user_id uuid, full_name text, email text, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT p.id,btrim(p.full_name),NULLIF(btrim(p.email),''),picked.role
  FROM public.profiles p
  CROSS JOIN LATERAL (
    SELECT ur.role::text AS role FROM public.user_roles ur
    WHERE ur.user_id=p.id
    ORDER BY CASE ur.role::text WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2
      WHEN 'manager' THEN 3 WHEN 'sales_user' THEN 4 WHEN 'field_agent' THEN 5
      WHEN 'sales_viewer' THEN 6 ELSE 99 END,ur.created_at,ur.id
    LIMIT 1
  ) picked
  WHERE p.id=v_uid AND p.is_active IS TRUE
    AND NULLIF(btrim(p.full_name),'') IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active staff profile with canonical full name and role is required'
      USING ERRCODE='42501';
  END IF;
  RETURN;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_authenticated_active_actor() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_authenticated_active_actor() TO service_role;

CREATE OR REPLACE FUNCTION public.is_working_staff_role(p_role text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=public,pg_temp
AS $function$
  SELECT lower(btrim(COALESCE(p_role,''))) IN
    ('super_admin','admin','manager','sales_user','field_agent');
$function$;

CREATE OR REPLACE FUNCTION public.has_lead_task_or_collab_access(p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_uid uuid := (SELECT auth.uid()); v_name text; v_email text; v_role text;
BEGIN
  IF p_lead_id IS NULL OR v_uid IS NULL THEN RETURN false; END IF;
  BEGIN
    SELECT a.full_name,a.email,a.role INTO v_name,v_email,v_role
    FROM public.get_authenticated_active_actor() a LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false;
  END;
  IF NOT public.is_working_staff_role(v_role) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.leads l WHERE l.id=p_lead_id
    AND l.deleted_at IS NULL AND lower(COALESCE(l.status,''))<>'deleted') THEN
    RETURN false;
  END IF;
  RETURN EXISTS(SELECT 1 FROM public.lead_collaborators lc
    WHERE lc.lead_id=p_lead_id AND lc.user_id=v_uid)
  OR EXISTS(SELECT 1 FROM public.tasks t
    WHERE t.lead_id=p_lead_id AND t.is_deleted=false AND t.deleted_at IS NULL
      AND (lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(v_name))
        OR (v_email IS NOT NULL AND lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(v_email))))
      AND (lower(btrim(COALESCE(t.status,''))) NOT IN ('completed','cancelled')
        OR (t.completed_at IS NOT NULL AND t.completed_at>=now()-interval '7 days')));
END;
$function$;

CREATE OR REPLACE FUNCTION public.can_actor_blind_drop_on_lead(p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_role text;
BEGIN
  IF p_lead_id IS NULL OR (SELECT auth.uid()) IS NULL THEN RETURN false; END IF;
  BEGIN
    SELECT a.role INTO v_role FROM public.get_authenticated_active_actor() a LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false;
  END;
  RETURN public.is_working_staff_role(v_role)
    AND EXISTS(SELECT 1 FROM public.leads l WHERE l.id=p_lead_id
      AND l.deleted_at IS NULL AND COALESCE(l.is_converted,false)=false
      AND lower(COALESCE(l.status,''))<>'deleted');
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_lead_owner_or_admin(p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_role text; v_name text;
BEGIN
  IF p_lead_id IS NULL OR (SELECT auth.uid()) IS NULL THEN RETURN false; END IF;
  BEGIN
    SELECT a.role,a.full_name INTO v_role,v_name
    FROM public.get_authenticated_active_actor() a LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false;
  END;
  IF NOT public.is_working_staff_role(v_role) THEN RETURN false; END IF;
  IF public.is_admin() THEN
    RETURN EXISTS(SELECT 1 FROM public.leads l WHERE l.id=p_lead_id
      AND l.deleted_at IS NULL AND lower(COALESCE(l.status,''))<>'deleted');
  END IF;
  RETURN EXISTS(SELECT 1 FROM public.leads l WHERE l.id=p_lead_id
    AND l.deleted_at IS NULL AND lower(COALESCE(l.status,''))<>'deleted'
    AND (public.is_assigned_to_me(l.assigned_to)
      OR lower(btrim(COALESCE(l.assigned_to,'')))=lower(btrim(v_name))));
END;
$function$;

REVOKE ALL ON FUNCTION public.has_lead_task_or_collab_access(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.has_lead_task_or_collab_access(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.can_actor_blind_drop_on_lead(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_actor_blind_drop_on_lead(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.is_lead_owner_or_admin(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.is_lead_owner_or_admin(uuid) TO authenticated;

DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications;
-- Secure cleanup checks committed references through a definer context.
CREATE OR REPLACE FUNCTION public.can_cleanup_unreferenced_cross_owner_upload(p_path text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE v_actor record; v_parts text[];
BEGIN
  IF NULLIF(btrim(COALESCE(p_path,'')),'') IS NULL OR position('..' IN p_path)>0 OR position('//' IN p_path)>0 OR position(E'\\' IN p_path)>0 THEN RETURN false; END IF;
  BEGIN SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false; END;
  IF NOT public.is_working_staff_role(v_actor.role) THEN RETURN false; END IF;
  v_parts:=storage.foldername(p_path);
  IF COALESCE(array_length(v_parts,1),0)<>4 OR v_parts[1]<>'lead'
    OR v_parts[2]!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR v_parts[3]<>'cross-owner' OR v_parts[4]<>v_actor.user_id::text THEN RETURN false; END IF;
  RETURN NOT EXISTS(SELECT 1 FROM public.entity_attachments ea WHERE ea.file_path=p_path);
END;
$function$;
REVOKE ALL ON FUNCTION public.can_cleanup_unreferenced_cross_owner_upload(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_cleanup_unreferenced_cross_owner_upload(text) TO authenticated;

-- Set-based access helper avoids invoking active-actor resolution per candidate lead.
CREATE OR REPLACE FUNCTION public.get_my_accessible_lead_ids()
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE v_uid uuid:=(SELECT auth.uid()); v_name text; v_email text; v_role text;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  BEGIN SELECT a.full_name,a.email,a.role INTO v_name,v_email,v_role FROM public.get_authenticated_active_actor() a LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN; END;
  IF NOT public.is_working_staff_role(v_role) THEN RETURN; END IF;
  RETURN QUERY SELECT DISTINCT l.id FROM public.leads l WHERE l.deleted_at IS NULL AND lower(COALESCE(l.status,''))<>'deleted'
  AND (EXISTS(SELECT 1 FROM public.lead_collaborators lc WHERE lc.lead_id=l.id AND lc.user_id=v_uid)
    OR EXISTS(SELECT 1 FROM public.tasks t WHERE t.lead_id=l.id AND t.is_deleted=false AND t.deleted_at IS NULL
      AND (lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(v_name)) OR (v_email IS NOT NULL AND lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(v_email))))
      AND (lower(btrim(COALESCE(t.status,''))) NOT IN ('completed','cancelled') OR (t.completed_at IS NOT NULL AND t.completed_at>=now()-interval '7 days'))));
END;
$function$;
REVOKE ALL ON FUNCTION public.get_my_accessible_lead_ids() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_accessible_lead_ids() TO authenticated;

-- Admin-discretionary shared-lead editing is role-scoped and defaults off for managers.
INSERT INTO public.custom_role_permissions(role,permissions)
VALUES ('manager',ARRAY['leads.create','leads.edit','leads.bulk_actions','leads.export','leads.convert','customers.create','customers.edit','customers.bulk_actions','tasks.create','tasks.edit','tasks.bulk_actions','tasks.assign','professionals.create','professionals.edit','quotations.create','quotations.edit']::text[])
ON CONFLICT(role) DO UPDATE SET permissions=CASE WHEN 'leads.manage_shared'=ANY(public.custom_role_permissions.permissions) THEN public.custom_role_permissions.permissions ELSE array_remove(public.custom_role_permissions.permissions,'leads.manage_shared') END;
INSERT INTO public.custom_role_permissions(role,permissions) VALUES ('admin',ARRAY['leads.manage_shared']::text[]),('super_admin',ARRAY['leads.manage_shared']::text[])
ON CONFLICT(role) DO UPDATE SET permissions=CASE WHEN 'leads.manage_shared'=ANY(public.custom_role_permissions.permissions) THEN public.custom_role_permissions.permissions ELSE array_append(public.custom_role_permissions.permissions,'leads.manage_shared') END;
CREATE OR REPLACE FUNCTION public.has_discretionary_lead_manage_right()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE v_actor record;
BEGIN
  BEGIN SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false; END;
  IF v_actor.role<>'manager' THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM public.custom_role_permissions crp WHERE crp.role='manager' AND 'leads.manage_shared'=ANY(crp.permissions));
END;
$function$;
REVOKE ALL ON FUNCTION public.has_discretionary_lead_manage_right() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.has_discretionary_lead_manage_right() TO authenticated;

CREATE POLICY "Users can view own notifications" ON public.notifications FOR SELECT TO authenticated
USING (user_id=(SELECT auth.uid())::text OR lower(user_id)=lower((SELECT public.get_current_user_email())) OR (SELECT public.is_admin()));
DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications" ON public.notifications FOR UPDATE TO authenticated
USING (user_id=(SELECT auth.uid())::text OR lower(user_id)=lower((SELECT public.get_current_user_email())) OR (SELECT public.is_admin()))
WITH CHECK (user_id=(SELECT auth.uid())::text OR lower(user_id)=lower((SELECT public.get_current_user_email())) OR (SELECT public.is_admin()));
DROP POLICY IF EXISTS "Users can delete own notifications" ON public.notifications;
CREATE POLICY "Users can delete own notifications" ON public.notifications FOR DELETE TO authenticated
USING (user_id=(SELECT auth.uid())::text OR lower(user_id)=lower((SELECT public.get_current_user_email())) OR (SELECT public.is_admin()));
DROP POLICY IF EXISTS "Users can insert notifications" ON public.notifications;
CREATE POLICY "Users can insert notifications" ON public.notifications FOR INSERT TO authenticated
WITH CHECK (user_id=(SELECT auth.uid())::text OR lower(user_id)=lower((SELECT public.get_current_user_email())) OR (SELECT public.is_admin()));

DROP POLICY IF EXISTS "Users can view assigned or created leads" ON public.leads;
CREATE POLICY "Users can view assigned or created leads" ON public.leads FOR SELECT
USING (is_assigned_to_me(assigned_to) OR is_assigned_to_me(created_by) OR is_admin()
  OR public.has_lead_task_or_collab_access(id));

DROP POLICY IF EXISTS "Users can view activity logs for accessible entities" ON public.activity_log;
CREATE POLICY "Users can view activity logs for accessible entities" ON public.activity_log FOR SELECT
USING (
  is_assigned_to_me(user_name)
  OR user_id=((SELECT auth.uid()))::text
  OR EXISTS(SELECT 1 FROM public.leads l WHERE l.id=activity_log.lead_id
    AND (is_assigned_to_me(l.assigned_to) OR is_assigned_to_me(l.created_by)
      OR public.has_lead_task_or_collab_access(l.id)))
  OR EXISTS(SELECT 1 FROM public.customers c WHERE c.id=activity_log.customer_id
    AND (is_assigned_to_me(c.assigned_to) OR is_assigned_to_me(c.created_by)))
  OR is_admin()
  OR (activity_log.lead_id IS NOT NULL AND public.has_lead_task_or_collab_access(activity_log.lead_id))
);

DROP POLICY IF EXISTS "Users can delete attachments for accessible entities" ON public.entity_attachments;
CREATE POLICY "Users can delete attachments for accessible entities" ON public.entity_attachments AS permissive FOR DELETE TO authenticated USING (
  public.is_admin() OR (COALESCE(file_path,'') NOT LIKE 'imports/%' AND (
    (entity_type='lead' AND public.is_lead_owner_or_admin(entity_attachments.entity_id))
    OR (entity_type='task' AND EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=entity_attachments.entity_id))
    OR (entity_type='professional' AND EXISTS(SELECT 1 FROM public.professionals p WHERE p.id=entity_attachments.entity_id))
    OR (entity_type='customer' AND COALESCE(source_type,'')='activity' AND EXISTS(SELECT 1 FROM public.customers c WHERE c.id=entity_attachments.entity_id))
  ))
);
-- The existing "Block legacy customer attachment rows" policy is intentionally untouched.
DROP POLICY IF EXISTS "Users can view attachments for accessible entities" ON public.entity_attachments;
CREATE POLICY "Users can view attachments for accessible entities" ON public.entity_attachments
FOR SELECT TO authenticated USING (
  is_admin() OR (COALESCE(file_path,'') NOT LIKE 'imports/%' AND (
    (entity_type='lead' AND (
      EXISTS(SELECT 1 FROM public.leads l WHERE l.id=entity_attachments.entity_id)
      OR public.has_lead_task_or_collab_access(entity_attachments.entity_id)))
    OR (entity_type='task' AND EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=entity_attachments.entity_id))
    OR (entity_type='professional' AND EXISTS(SELECT 1 FROM public.professionals p WHERE p.id=entity_attachments.entity_id))
    OR (entity_type='customer' AND COALESCE(source_type,'')='activity'
      AND EXISTS(SELECT 1 FROM public.customers c WHERE c.id=entity_attachments.entity_id))
  ))
);

DROP POLICY IF EXISTS "Users can add attachments for accessible entities" ON public.entity_attachments;
CREATE POLICY "Users can add attachments for accessible entities" ON public.entity_attachments
FOR INSERT TO authenticated WITH CHECK (
  is_admin() OR (
    ((entity_type='lead' AND (
      EXISTS(SELECT 1 FROM public.leads l WHERE l.id=entity_attachments.entity_id)
      OR public.has_lead_task_or_collab_access(entity_attachments.entity_id)))
     OR (entity_type='task' AND EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=entity_attachments.entity_id))
     OR (entity_type='professional' AND EXISTS(SELECT 1 FROM public.professionals p WHERE p.id=entity_attachments.entity_id))
     OR (entity_type='customer' AND COALESCE(source_type,'')='activity'
       AND EXISTS(SELECT 1 FROM public.customers c WHERE c.id=entity_attachments.entity_id)))
    AND (file_path IS NULL OR file_path LIKE (entity_type||'/'||entity_id::text||'/%')
      OR ((storage.foldername(file_path))[1]=ANY(ARRAY['imports','lead-photos'])
        AND public.crm_object_uploaded_by_me(file_path)))
  )
);

DROP POLICY IF EXISTS "lead_collaborators_select_owner_or_member" ON public.lead_collaborators;
CREATE POLICY "lead_collaborators_select_owner_or_member" ON public.lead_collaborators
FOR SELECT TO authenticated USING (
  (user_id=(SELECT auth.uid()) AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=lead_collaborators.user_id AND p.is_active IS TRUE)) OR public.is_lead_owner_or_admin(lead_id)
  OR public.has_lead_task_or_collab_access(lead_id)
);

DROP POLICY IF EXISTS "lead_collaboration_requests_select_requester_or_owner" ON public.lead_collaboration_requests;
CREATE POLICY "lead_collaboration_requests_select_requester_or_owner" ON public.lead_collaboration_requests
FOR SELECT TO authenticated USING (
  requester_user_id=(SELECT auth.uid()) OR public.is_lead_owner_or_admin(lead_id)
);

DROP POLICY IF EXISTS "Authenticated active staff can upload cross-owner lead activity attachments" ON storage.objects;
CREATE POLICY "Authenticated active staff can upload cross-owner lead activity attachments"
ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id='crm-attachments' AND position('..' IN name)=0 AND position('//' IN name)=0 AND position(E'\\' IN name)=0
  AND array_length(storage.foldername(name),1)=4
  AND (storage.foldername(name))[1]='lead'
  AND (storage.foldername(name))[2]~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND (storage.foldername(name))[3]='cross-owner'
  AND (storage.foldername(name))[4]=(SELECT auth.uid())::text
  AND public.can_actor_blind_drop_on_lead(((storage.foldername(name))[2])::uuid)
);

DROP POLICY IF EXISTS "Authenticated staff can view own unreferenced cross-owner uploads" ON storage.objects;
CREATE POLICY "Authenticated staff can view own unreferenced cross-owner uploads"
ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'crm-attachments'
  AND public.can_cleanup_unreferenced_cross_owner_upload(storage.objects.name)
);

DROP POLICY IF EXISTS "Authenticated staff can clean up own unreferenced cross-owner uploads" ON storage.objects;
CREATE POLICY "Authenticated staff can clean up own unreferenced cross-owner uploads" ON storage.objects FOR DELETE TO authenticated
USING (bucket_id='crm-attachments' AND public.can_cleanup_unreferenced_cross_owner_upload(storage.objects.name));

CREATE OR REPLACE FUNCTION public.check_active_lead_phone_duplicate(
  p_phone text,p_designation text DEFAULT 'owner',p_exclude_lead_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_actor record; v_digits text; v_phone10 text; v_designation text; v_is_pro boolean;
  v_match public.leads%ROWTYPE; v_count integer:=0; v_has_non_pro boolean:=false;
  v_scope text:=NULL; v_matched_on text:=NULL; v_blocked boolean:=false; v_reason text:=NULL;
  v_is_mine boolean:=false; v_collaboration_status text:='none';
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
  RETURN jsonb_build_object('blocked',v_blocked,'reason',v_reason,'match_count',v_count,
    'existing_designation',v_match.designation,'assigned_to',v_match.assigned_to,'status',v_match.status,
    'matched_lead_id',v_match.id,'match_scope',v_scope,'matched_on',v_matched_on,
    'is_mine',v_is_mine,'collaboration_status',v_collaboration_status);
END;
$function$;
REVOKE ALL ON FUNCTION public.check_active_lead_phone_duplicate(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.check_active_lead_phone_duplicate(text,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.log_cross_owner_lead_activity(
  p_lead_id uuid,p_activity_type text,p_title text,p_description text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb,p_attachments jsonb DEFAULT '[]'::jsonb,
  p_request_collab boolean DEFAULT false,p_request_message text DEFAULT NULL,p_site_plus_code text DEFAULT NULL,
  p_activity_timestamp timestamptz DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_actor record; v_lead public.leads%ROWTYPE; v_uid uuid; v_access boolean;
  v_activity_id uuid:=gen_random_uuid(); v_count integer:=0; v_file jsonb;
  v_path text; v_name text; v_mime text; v_size bigint; v_attachment_id uuid;
  v_plus_updated boolean:=false; v_request_id uuid:=NULL; v_request_status text:=NULL;
  v_owner_id uuid; v_alert_title text; v_alert_message text;
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  v_uid:=v_actor.user_id;
  IF NOT public.is_working_staff_role(v_actor.role) THEN
    RAISE EXCEPTION 'This action is limited to active working staff' USING ERRCODE='42501';
  END IF;
  IF p_lead_id IS NULL OR NULLIF(btrim(COALESCE(p_title,'')),'') IS NULL THEN
    RAISE EXCEPTION 'Lead and activity title are required' USING ERRCODE='22023';
  END IF;
  IF p_activity_type NOT IN ('phone_call','meeting','site_visit','email_sent','custom_note','showroom_visit') THEN
    RAISE EXCEPTION 'Unsupported manual activity type' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_lead FROM public.leads l
  WHERE l.id=p_lead_id AND l.deleted_at IS NULL
    AND COALESCE(l.is_converted,false)=false AND lower(COALESCE(l.status,''))<>'deleted'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lead not found or unavailable' USING ERRCODE='42501'; END IF;
  IF p_metadata IS NOT NULL AND jsonb_typeof(p_metadata)<>'object' THEN RAISE EXCEPTION 'Metadata must be a JSON object' USING ERRCODE='22023'; END IF;
  IF p_attachments IS NULL OR jsonb_typeof(p_attachments)<>'array' OR jsonb_array_length(p_attachments)>10 THEN
    RAISE EXCEPTION 'Attachments must be an array of at most 10 objects' USING ERRCODE='22023';
  END IF;
  v_access:=public.is_lead_owner_or_admin(p_lead_id) OR public.has_lead_task_or_collab_access(p_lead_id);
  IF p_activity_type='site_visit' AND NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_attachments) a(value)
    WHERE lower(COALESCE(a.value->>'mime_type','')) LIKE 'image/%'
      AND COALESCE(a.value->>'file_size','')~'^[0-9]+$'
      AND (a.value->>'file_size')::bigint>0
  ) THEN RAISE EXCEPTION 'A site visit requires at least one non-empty photo' USING ERRCODE='22023'; END IF;

  FOR v_file IN SELECT value FROM jsonb_array_elements(p_attachments)
  LOOP
    IF jsonb_typeof(v_file)<>'object' THEN RAISE EXCEPTION 'Attachment must be an object' USING ERRCODE='22023'; END IF;
    v_path:=COALESCE(v_file->>'file_path',''); v_name:=COALESCE(v_file->>'file_name','');
    v_mime:=NULLIF(btrim(v_file->>'mime_type'),'');
    IF COALESCE(v_file->>'id','')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR v_path='' OR v_name='' OR position('..' IN v_path)>0 OR position('//' IN v_path)>0
      OR position(E'\\' IN v_path)>0 THEN
      RAISE EXCEPTION 'Invalid attachment id, path, or filename' USING ERRCODE='22023';
    END IF;
    v_attachment_id:=(v_file->>'id')::uuid;
    IF NOT (v_path LIKE ('lead/'||p_lead_id::text||'/cross-owner/'||v_uid::text||'/%')
      OR (v_access AND v_path LIKE ('lead/'||p_lead_id::text||'/%')
        AND v_path NOT LIKE ('lead/'||p_lead_id::text||'/cross-owner/%'))) THEN
      RAISE EXCEPTION 'Attachment path does not belong to this actor and lead' USING ERRCODE='42501';
    END IF;
    IF COALESCE(v_file->>'file_size','')!~'^[0-9]+$' OR (v_file->>'file_size')::bigint<=0 THEN
      RAISE EXCEPTION 'Attachment size must be a positive integer' USING ERRCODE='22023';
    END IF;
    v_size:=(v_file->>'file_size')::bigint;
    IF NOT EXISTS(SELECT 1 FROM storage.objects so WHERE so.bucket_id='crm-attachments' AND so.name=v_path) THEN
      RAISE EXCEPTION 'Attachment object does not exist' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.entity_attachments(id,entity_type,entity_id,file_name,file_path,mime_type,file_size,
      uploaded_by,source_type,source_id,source_label,storage_missing)
    VALUES(v_attachment_id,'lead',p_lead_id,v_name,v_path,v_mime,v_size,v_actor.full_name,
      'activity',v_activity_id::text,'Via activity: '||btrim(p_title),false);
    v_count:=v_count+1;
  END LOOP;

  INSERT INTO public.activity_log(id,lead_id,activity_type,activity_category,title,description,activity_timestamp,
    is_manual,is_editable,user_id,user_name,attachments,metadata,related_entity_type,related_entity_id)
  VALUES(v_activity_id,p_lead_id,p_activity_type,'manual',btrim(p_title),
    NULLIF(btrim(COALESCE(p_description,'')),''),COALESCE(p_activity_timestamp,now()),true,false,v_uid::text,v_actor.full_name,
    COALESCE(p_attachments,'[]'::jsonb),
    COALESCE(p_metadata,'{}'::jsonb)||CASE WHEN NOT v_access
      THEN jsonb_build_object('cross_owner_drop',true) ELSE '{}'::jsonb END,'lead',p_lead_id);

  INSERT INTO public.staff_activity_log(user_id,user_email,action_type,action_description,entity_type,entity_id,metadata)
  VALUES(v_uid,COALESCE(v_actor.email,''),'log_cross_owner_lead_activity',
    p_activity_type||': '||btrim(p_title),'lead',p_lead_id,
    jsonb_build_object('activity_id',v_activity_id,'activity_type',p_activity_type,'attachment_count',v_count));

  IF NULLIF(btrim(COALESCE(p_site_plus_code,'')),'') IS NOT NULL THEN
    IF length(btrim(p_site_plus_code)) NOT BETWEEN 4 AND 32 THEN RAISE EXCEPTION 'Plus Code must contain 4-32 characters' USING ERRCODE='22023'; END IF;
    UPDATE public.leads SET site_plus_code=btrim(p_site_plus_code),updated_at=now()
    WHERE id=p_lead_id AND NULLIF(btrim(COALESCE(site_plus_code,'')),'') IS NULL
      AND lower(btrim(COALESCE(p_metadata->'location_audit'->>'audit_severity',''))) <> 'red';
    v_plus_updated:=FOUND;
  END IF;

  IF p_request_collab IS TRUE AND EXISTS(SELECT 1 FROM public.lead_collaboration_requests cr WHERE cr.lead_id=p_lead_id AND cr.requester_user_id=v_uid AND cr.status='denied' AND cr.updated_at>=now()-interval '24 hours') THEN
    v_request_status:='denied_cooldown';
  ELSIF p_request_collab IS TRUE AND NOT public.is_lead_owner_or_admin(p_lead_id)
    AND NOT EXISTS(SELECT 1 FROM public.lead_collaborators lc WHERE lc.lead_id=p_lead_id AND lc.user_id=v_uid) THEN
    BEGIN
      INSERT INTO public.lead_collaboration_requests(lead_id,requester_user_id,requester_name,message)
      VALUES(p_lead_id,v_uid,v_actor.full_name,NULLIF(btrim(COALESCE(p_request_message,'')),''))
      RETURNING id,status INTO v_request_id,v_request_status;
    EXCEPTION WHEN unique_violation THEN
      SELECT cr.id,cr.status INTO v_request_id,v_request_status
      FROM public.lead_collaboration_requests cr
      WHERE cr.lead_id=p_lead_id AND cr.requester_user_id=v_uid AND cr.status='pending' LIMIT 1;
    END;
  END IF;

  v_owner_id := NULL;
  IF NULLIF(btrim(COALESCE(v_lead.assigned_to, '')), '') IS NOT NULL
     AND lower(btrim(v_lead.assigned_to)) <> 'unassigned' THEN
    SELECT p.id INTO v_owner_id
    FROM public.profiles p
    WHERE p.is_active IS TRUE
      AND (
        lower(btrim(COALESCE(p.full_name, ''))) = lower(btrim(v_lead.assigned_to))
        OR (NULLIF(btrim(COALESCE(p.email, '')), '') IS NOT NULL
            AND lower(btrim(p.email)) = lower(btrim(v_lead.assigned_to)))
      )
    ORDER BY p.created_at
    LIMIT 1;
  END IF;

  v_alert_title:=CASE WHEN v_request_id IS NULL THEN 'New lead activity from '||v_actor.full_name
    ELSE 'Collaboration requested by '||v_actor.full_name END;
  v_alert_message:=CASE WHEN v_request_id IS NULL THEN btrim(p_title)
    ELSE 'Activity logged and collaboration requested: '||btrim(p_title) END;

  IF v_owner_id IS NOT NULL THEN
    IF v_owner_id<>v_uid THEN
      INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
      VALUES(v_owner_id::text,v_alert_title,v_alert_message,'info','lead',p_lead_id);
    END IF;
  ELSE
    INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
    SELECT p.id::text,v_alert_title,v_alert_message,'info','lead',p_lead_id
    FROM public.profiles p JOIN public.user_roles ur ON ur.user_id=p.id
    WHERE p.is_active IS TRUE AND ur.role::text IN ('admin','super_admin') AND p.id<>v_uid
    GROUP BY p.id;
  END IF;
  RETURN jsonb_build_object('activity_id',v_activity_id,'attachment_count',v_count,
    'plus_code_updated',v_plus_updated,'request_id',v_request_id,'request_status',v_request_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.request_lead_collaboration(p_lead_id uuid,p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor record; v_lead public.leads%ROWTYPE; v_request_id uuid; v_status text; v_owner_id uuid;
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  IF NOT public.is_working_staff_role(v_actor.role) THEN
    RAISE EXCEPTION 'Collaboration requests require active working staff' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_lead FROM public.leads l WHERE l.id=p_lead_id AND l.deleted_at IS NULL
    AND COALESCE(l.is_converted,false)=false AND lower(COALESCE(l.status,''))<>'deleted';
  IF NOT FOUND THEN RAISE EXCEPTION 'Lead unavailable' USING ERRCODE='42501'; END IF;
  IF public.is_lead_owner_or_admin(p_lead_id) OR EXISTS(
    SELECT 1 FROM public.lead_collaborators lc WHERE lc.lead_id=p_lead_id AND lc.user_id=v_actor.user_id
  ) THEN RAISE EXCEPTION 'You already have lead access' USING ERRCODE='42501'; END IF;
  SELECT cr.id,cr.status INTO v_request_id,v_status FROM public.lead_collaboration_requests cr
  WHERE cr.lead_id=p_lead_id AND cr.requester_user_id=v_actor.user_id AND cr.status='pending' LIMIT 1;
  IF v_request_id IS NOT NULL THEN
    RETURN jsonb_build_object('request_id',v_request_id,'status',v_status,'created',false);
  END IF;
  IF EXISTS(SELECT 1 FROM public.lead_collaboration_requests cr WHERE cr.lead_id=p_lead_id
    AND cr.requester_user_id=v_actor.user_id AND cr.status='denied' AND cr.updated_at>=now()-interval '24 hours') THEN
    RAISE EXCEPTION 'A collaboration request was denied within the last 24 hours' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.lead_collaboration_requests(lead_id,requester_user_id,requester_name,message)
  VALUES(p_lead_id,v_actor.user_id,v_actor.full_name,NULLIF(btrim(COALESCE(p_message,'')),''))
  ON CONFLICT(lead_id,requester_user_id) WHERE status='pending' DO NOTHING
  RETURNING id,status INTO v_request_id,v_status;
  IF v_request_id IS NULL THEN
    SELECT cr.id,cr.status INTO v_request_id,v_status FROM public.lead_collaboration_requests cr
    WHERE cr.lead_id=p_lead_id AND cr.requester_user_id=v_actor.user_id AND cr.status='pending' LIMIT 1;
    RETURN jsonb_build_object('request_id',v_request_id,'status',v_status,'created',false);
  END IF;
  v_owner_id := NULL;
  IF NULLIF(btrim(COALESCE(v_lead.assigned_to, '')), '') IS NOT NULL
     AND lower(btrim(v_lead.assigned_to)) <> 'unassigned' THEN
    SELECT p.id INTO v_owner_id
    FROM public.profiles p
    WHERE p.is_active IS TRUE
      AND (
        lower(btrim(COALESCE(p.full_name, ''))) = lower(btrim(v_lead.assigned_to))
        OR (NULLIF(btrim(COALESCE(p.email, '')), '') IS NOT NULL
            AND lower(btrim(p.email)) = lower(btrim(v_lead.assigned_to)))
      )
    ORDER BY p.created_at
    LIMIT 1;
  END IF;
  IF v_owner_id IS NOT NULL THEN
    IF v_owner_id<>v_actor.user_id THEN
      INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
      VALUES(v_owner_id::text,'Lead collaboration requested',v_actor.full_name||' requested collaboration access.','info','lead',p_lead_id);
    END IF;
  ELSE
    INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
    SELECT p.id::text,'Lead collaboration requested',v_actor.full_name||' requested access to an unassigned lead.','info','lead',p_lead_id
    FROM public.profiles p JOIN public.user_roles ur ON ur.user_id=p.id
    WHERE p.is_active IS TRUE AND ur.role::text IN ('admin','super_admin') AND p.id<>v_actor.user_id
    GROUP BY p.id;
  END IF;
  RETURN jsonb_build_object('request_id',v_request_id,'status',v_status,'created',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.respond_lead_collaboration_request(p_request_id uuid,p_decision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor record; v_req public.lead_collaboration_requests%ROWTYPE; v_lead public.leads%ROWTYPE; v_req_role text; v_decision text:=lower(btrim(COALESCE(p_decision,'')));
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  IF NOT public.is_working_staff_role(v_actor.role) THEN RAISE EXCEPTION 'Active working staff required' USING ERRCODE='42501'; END IF;
  IF v_decision NOT IN ('approved','denied') THEN RAISE EXCEPTION 'Decision must be approved or denied' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_req FROM public.lead_collaboration_requests cr WHERE cr.id=p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only the lead owner or administrator may respond' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_lead FROM public.leads WHERE id=v_req.lead_id FOR UPDATE;
  IF NOT public.is_lead_owner_or_admin(v_req.lead_id) THEN
    RAISE EXCEPTION 'Only the lead owner or administrator may respond' USING ERRCODE='42501';
  END IF;
  IF v_req.status<>'pending' THEN RAISE EXCEPTION 'Request is no longer pending' USING ERRCODE='22023'; END IF;
  IF v_decision='approved' THEN
    SELECT ur.role::text INTO v_req_role FROM public.user_roles ur WHERE ur.user_id=v_req.requester_user_id ORDER BY CASE ur.role::text WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 WHEN 'manager' THEN 3 WHEN 'sales_user' THEN 4 WHEN 'field_agent' THEN 5 ELSE 99 END LIMIT 1;
    IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_req.requester_user_id AND p.is_active IS TRUE) OR NOT public.is_working_staff_role(v_req_role) OR lower(btrim(COALESCE(v_lead.assigned_to,''))) IN (SELECT lower(btrim(x)) FROM unnest(ARRAY(SELECT p.full_name FROM public.profiles p WHERE p.id=v_req.requester_user_id UNION ALL SELECT p.email FROM public.profiles p WHERE p.id=v_req.requester_user_id)) x) THEN
      UPDATE public.lead_collaboration_requests SET status='cancelled',reviewed_by_user_id=v_actor.user_id,reviewed_by_name=v_actor.full_name,reviewed_at=now(),updated_at=now() WHERE id=p_request_id;
      RETURN jsonb_build_object('request_id',p_request_id,'lead_id',v_req.lead_id,'requester_user_id',v_req.requester_user_id,'status','cancelled');
    END IF;
  END IF;
  UPDATE public.lead_collaboration_requests SET status=v_decision,reviewed_by_user_id=v_actor.user_id,
    reviewed_by_name=v_actor.full_name,reviewed_at=now(),updated_at=now() WHERE id=p_request_id;
  IF v_decision='approved' THEN
    INSERT INTO public.lead_collaborators(lead_id,user_id,role_tag,added_by_user_id,added_by_name)
    VALUES(v_req.lead_id,v_req.requester_user_id,'collaborator',v_actor.user_id,v_actor.full_name)
    ON CONFLICT(lead_id,user_id) DO NOTHING;
  END IF;
  INSERT INTO public.activity_log(lead_id,activity_type,activity_category,title,description,activity_timestamp,
    is_manual,is_editable,user_id,user_name,metadata,related_entity_type,related_entity_id)
  VALUES(v_req.lead_id,'lead_collaboration_'||v_decision,'system','Lead collaboration '||v_decision,
    v_actor.full_name||' '||v_decision||' the collaboration request.',now(),false,false,
    v_actor.user_id::text,v_actor.full_name,
    jsonb_build_object('request_id',p_request_id,'requester_user_id',v_req.requester_user_id),'lead',v_req.lead_id);
  INSERT INTO public.staff_activity_log(user_id,user_email,action_type,action_description,entity_type,entity_id,metadata)
  VALUES(v_actor.user_id,COALESCE(v_actor.email,''),'lead_collaboration_'||v_decision,
    'Collaboration request '||v_decision,'lead',v_req.lead_id,
    jsonb_build_object('request_id',p_request_id,'requester_user_id',v_req.requester_user_id));
  INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
  VALUES(v_req.requester_user_id::text,'Lead collaboration '||v_decision,
    CASE WHEN v_decision='approved' THEN v_actor.full_name||' approved your collaboration request.'
      ELSE v_actor.full_name||' denied your collaboration request. A 24-hour cooldown applies.' END,
    CASE WHEN v_decision='approved' THEN 'success' ELSE 'warning' END,'lead',v_req.lead_id);
  RETURN jsonb_build_object('request_id',p_request_id,'lead_id',v_req.lead_id,
    'requester_user_id',v_req.requester_user_id,'status',v_decision);
END;
$function$;

CREATE OR REPLACE FUNCTION public.manage_lead_collaborators(
  p_lead_ids uuid[],p_user_ids uuid[],p_action text,p_role_tag text DEFAULT 'collaborator'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_actor record; v_action text:=lower(btrim(COALESCE(p_action,'')));
  v_tag text:=lower(btrim(COALESCE(p_role_tag,'collaborator')));
  v_lead_id uuid; v_user_id uuid; v_user_name text; v_user_email text;
  v_lead public.leads%ROWTYPE; v_added integer:=0; v_removed integer:=0;
  v_changed boolean; v_affected uuid[]:=ARRAY[]::uuid[]; v_skipped uuid[]:=ARRAY[]::uuid[];
  v_recipients uuid[]:=ARRAY[]::uuid[]; v_user_lead_counts jsonb:='{}'::jsonb; v_user_single_lead jsonb:='{}'::jsonb;
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  IF NOT public.is_working_staff_role(v_actor.role) THEN RAISE EXCEPTION 'Active working staff required' USING ERRCODE='42501'; END IF;
  IF v_action NOT IN ('add','remove') THEN RAISE EXCEPTION 'Action must be add or remove' USING ERRCODE='22023'; END IF;
  IF v_tag NOT IN ('collaborator','field_support','showroom_assist') THEN RAISE EXCEPTION 'Invalid role tag' USING ERRCODE='22023'; END IF;
  IF COALESCE(array_length(p_lead_ids,1),0)<1 OR COALESCE(array_length(p_user_ids,1),0)<1
    OR array_length(p_lead_ids,1)>200 OR array_length(p_user_ids,1)>25 THEN
    RAISE EXCEPTION 'Supply 1-200 leads and 1-25 users' USING ERRCODE='22023';
  END IF;
  FOREACH v_lead_id IN ARRAY ARRAY(SELECT DISTINCT x FROM unnest(p_lead_ids) x WHERE x IS NOT NULL)
  LOOP
    SELECT * INTO v_lead FROM public.leads l WHERE l.id=v_lead_id AND l.deleted_at IS NULL
      AND lower(COALESCE(l.status,''))<>'deleted' FOR UPDATE;
    IF NOT FOUND OR NOT public.is_lead_owner_or_admin(v_lead_id) THEN v_skipped:=array_append(v_skipped,v_lead_id); CONTINUE; END IF;
    v_changed:=false;
    FOREACH v_user_id IN ARRAY ARRAY(SELECT DISTINCT x FROM unnest(p_user_ids) x WHERE x IS NOT NULL)
    LOOP
      IF v_action='add' THEN
        SELECT p.full_name,p.email INTO v_user_name,v_user_email FROM public.profiles p WHERE p.id=v_user_id AND p.is_active IS TRUE;
        IF NOT FOUND OR NULLIF(btrim(v_user_name),'') IS NULL THEN CONTINUE; END IF;
        IF NOT EXISTS(SELECT 1 FROM public.user_roles ur WHERE ur.user_id=v_user_id
          AND public.is_working_staff_role(ur.role::text)) THEN CONTINUE; END IF;
        IF lower(btrim(COALESCE(v_lead.assigned_to,'')))=lower(btrim(v_user_name))
          OR (v_user_email IS NOT NULL AND lower(btrim(COALESCE(v_lead.assigned_to,'')))=lower(btrim(v_user_email))) THEN CONTINUE; END IF;
        INSERT INTO public.lead_collaborators(lead_id,user_id,role_tag,added_by_user_id,added_by_name)
        VALUES(v_lead_id,v_user_id,v_tag,v_actor.user_id,v_actor.full_name)
        ON CONFLICT(lead_id,user_id) DO NOTHING;
        IF FOUND THEN
          v_added:=v_added+1; v_changed:=true; v_user_lead_counts:=jsonb_set(v_user_lead_counts,ARRAY[v_user_id::text],to_jsonb(COALESCE((v_user_lead_counts->>v_user_id::text)::int,0)+1),true); v_user_single_lead:=jsonb_set(v_user_single_lead,ARRAY[v_user_id::text],to_jsonb(v_lead_id),true);
          IF v_user_id<>v_actor.user_id AND NOT v_user_id=ANY(v_recipients) THEN v_recipients:=array_append(v_recipients,v_user_id); END IF;
        END IF;
        UPDATE public.lead_collaboration_requests SET status='approved',reviewed_by_user_id=v_actor.user_id,
          reviewed_by_name=v_actor.full_name,reviewed_at=now(),updated_at=now()
        WHERE lead_id=v_lead_id AND requester_user_id=v_user_id AND status='pending';
      ELSE
        DELETE FROM public.lead_collaborators lc WHERE lc.lead_id=v_lead_id AND lc.user_id=v_user_id;
        IF FOUND THEN
          v_removed:=v_removed+1; v_changed:=true; v_user_lead_counts:=jsonb_set(v_user_lead_counts,ARRAY[v_user_id::text],to_jsonb(COALESCE((v_user_lead_counts->>v_user_id::text)::int,0)+1),true); v_user_single_lead:=jsonb_set(v_user_single_lead,ARRAY[v_user_id::text],to_jsonb(v_lead_id),true);
          IF v_user_id<>v_actor.user_id AND NOT v_user_id=ANY(v_recipients) THEN v_recipients:=array_append(v_recipients,v_user_id); END IF;
        END IF;
      END IF;
    END LOOP;
    IF v_changed THEN
      v_affected:=array_append(v_affected,v_lead_id);
      INSERT INTO public.activity_log(lead_id,activity_type,activity_category,title,description,activity_timestamp,
        is_manual,is_editable,user_id,user_name,metadata,related_entity_type,related_entity_id)
      VALUES(v_lead_id,'lead_collaborator_'||v_action,'assignment','Lead collaborator '||v_action||'ed',
        v_actor.full_name||' '||v_action||'ed collaborator access.',now(),false,false,
        v_actor.user_id::text,v_actor.full_name,jsonb_build_object('action',v_action,'role_tag',v_tag),'lead',v_lead_id);
      INSERT INTO public.staff_activity_log(user_id,user_email,action_type,action_description,entity_type,entity_id,metadata)
      VALUES(v_actor.user_id,COALESCE(v_actor.email,''),'lead_collaborators_'||v_action,
        v_actor.full_name||' '||v_action||'ed lead collaborators','lead',v_lead_id,
        jsonb_build_object('action',v_action,'role_tag',v_tag));
    END IF;
  END LOOP;
  FOREACH v_user_id IN ARRAY v_recipients
  LOOP
    INSERT INTO public.notifications(user_id,title,message,type,entity_type,entity_id)
    VALUES(v_user_id::text,CASE WHEN v_action='add' THEN 'Added to a lead' ELSE 'Lead access removed' END,
      CASE WHEN v_action='add' THEN v_actor.full_name||' added you as a lead collaborator on '||(v_user_lead_counts->>v_user_id::text)||' lead(s).'
        ELSE v_actor.full_name||' removed your collaborator access from '||(v_user_lead_counts->>v_user_id::text)||' lead(s).' END,
      CASE WHEN v_action='add' THEN 'info' ELSE 'warning' END,'lead',
      CASE WHEN (v_user_lead_counts->>v_user_id::text)::int=1 THEN (v_user_single_lead->>v_user_id::text)::uuid ELSE NULL END);
  END LOOP;
  RETURN jsonb_build_object('affected_leads',to_jsonb(v_affected),'added_count',v_added,
    'removed_count',v_removed,'skipped_lead_ids',to_jsonb(v_skipped));
END;
$function$;

CREATE OR REPLACE FUNCTION public.append_lead_material_interests(p_lead_id uuid,p_materials text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor record; v_existing text[]; v_merged text[]; v_new_count integer;
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  IF NOT public.is_working_staff_role(v_actor.role) THEN RAISE EXCEPTION 'Active working staff required' USING ERRCODE='42501'; END IF;
  IF NOT public.is_lead_owner_or_admin(p_lead_id) AND NOT EXISTS(
    SELECT 1 FROM public.lead_collaborators lc WHERE lc.lead_id=p_lead_id AND lc.user_id=v_actor.user_id
  ) THEN RAISE EXCEPTION 'Lead owner, admin, or approved collaborator required' USING ERRCODE='42501'; END IF;
  SELECT l.material_interests INTO v_existing FROM public.leads l
  WHERE l.id=p_lead_id AND l.deleted_at IS NULL AND lower(COALESCE(l.status,''))<>'deleted' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lead unavailable' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(array_agg(value ORDER BY first_ord),ARRAY[]::text[]) INTO v_merged
  FROM (
    SELECT lower(btrim(value)) AS normalized,
      (array_agg(btrim(value) ORDER BY ord))[1] AS value,min(ord) AS first_ord
    FROM (
      SELECT u.value,u.ordinality::bigint AS ord
      FROM unnest(COALESCE(v_existing,ARRAY[]::text[])) WITH ORDINALITY u(value,ordinality)
      UNION ALL
      SELECT u.value,100000+u.ordinality::bigint
      FROM unnest(COALESCE(p_materials,ARRAY[]::text[])) WITH ORDINALITY u(value,ordinality)
      WHERE NULLIF(btrim(u.value),'') IS NOT NULL
    ) s WHERE NULLIF(btrim(value),'') IS NOT NULL
    GROUP BY lower(btrim(value))
  ) dedup;
  SELECT count(*)::integer INTO v_new_count FROM unnest(COALESCE(v_merged,ARRAY[]::text[])) m(value)
  WHERE NOT EXISTS(SELECT 1 FROM unnest(COALESCE(v_existing,ARRAY[]::text[])) o(value)
    WHERE lower(btrim(o.value))=lower(btrim(m.value)));
  IF v_new_count>0 THEN
    UPDATE public.leads SET material_interests=v_merged,updated_at=now() WHERE id=p_lead_id;
    INSERT INTO public.activity_log(lead_id,activity_type,activity_category,title,description,activity_timestamp,
      is_manual,is_editable,user_id,user_name,metadata,related_entity_type,related_entity_id)
    VALUES(p_lead_id,'field_update','field_update','Lead material interests updated',
      'Added '||v_new_count||' material interest(s).',now(),false,false,v_actor.user_id::text,
      v_actor.full_name,jsonb_build_object('added_count',v_new_count),'lead',p_lead_id);
  END IF;
  RETURN jsonb_build_object('updated',v_new_count>0,'material_interests',to_jsonb(COALESCE(v_merged,ARRAY[]::text[])));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fill_lead_site_plus_code_if_empty(p_lead_id uuid,p_plus_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor record; v_updated boolean:=false;
BEGIN
  SELECT * INTO v_actor FROM public.get_authenticated_active_actor() LIMIT 1;
  IF NOT public.is_working_staff_role(v_actor.role) THEN RAISE EXCEPTION 'Active working staff required' USING ERRCODE='42501'; END IF;
  IF NOT public.is_lead_owner_or_admin(p_lead_id) AND NOT public.has_lead_task_or_collab_access(p_lead_id) THEN
    RAISE EXCEPTION 'Lead owner, admin, or collaboration access required' USING ERRCODE='42501';
  END IF;
  IF length(btrim(COALESCE(p_plus_code,''))) NOT BETWEEN 4 AND 32 THEN
    RAISE EXCEPTION 'Plus Code must contain 4-32 characters' USING ERRCODE='22023';
  END IF;
  UPDATE public.leads SET site_plus_code=btrim(p_plus_code),updated_at=now()
  WHERE id=p_lead_id AND deleted_at IS NULL AND COALESCE(is_converted,false)=false
    AND lower(COALESCE(status,''))<>'deleted'
    AND NULLIF(btrim(COALESCE(site_plus_code,'')),'') IS NULL;
  v_updated:=FOUND;
  RETURN jsonb_build_object('updated',v_updated);
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_task_reassignment_batch(
  p_task_ids uuid[],
  p_new_assignee_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor record;
  v_target public.profiles%ROWTYPE;
  v_count integer := 0;
  v_task_id uuid;
BEGIN
  SELECT * INTO v_actor
  FROM public.get_authenticated_active_actor()
  LIMIT 1;

  IF NOT public.is_working_staff_role(v_actor.role) THEN
    RAISE EXCEPTION 'Active working staff required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(array_length(p_task_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object('notified', false);
  END IF;

  SELECT p.* INTO v_target
  FROM public.profiles p
  WHERE p.is_active IS TRUE
    AND lower(btrim(COALESCE(p.full_name, ''))) = lower(btrim(COALESCE(p_new_assignee_name, '')))
  ORDER BY p.created_at
  LIMIT 1;

  IF NOT FOUND OR v_target.id = v_actor.user_id THEN
    RETURN jsonb_build_object('notified', false);
  END IF;

  SELECT count(DISTINCT t.id)::integer INTO v_count
  FROM public.tasks t
  WHERE t.id = ANY(p_task_ids)
    AND t.is_deleted = false
    AND lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(COALESCE(p_new_assignee_name,'')))
    AND (public.is_admin() OR public.is_assigned_to_me(t.created_by) OR public.is_assigned_to_me(t.updated_by)
      OR public.is_assigned_to_me(t.assigned_to) OR (t.lead_id IS NOT NULL AND (public.is_lead_owner_or_admin(t.lead_id) OR public.has_lead_task_or_collab_access(t.lead_id))));

  IF v_count = 0 THEN
    RAISE EXCEPTION 'No selected tasks are accessible to this actor' USING ERRCODE = '42501';
  END IF;

  IF v_count = 1 THEN
    SELECT t.id INTO v_task_id
    FROM public.tasks t
    WHERE t.id = ANY(p_task_ids)
      AND t.is_deleted = false
      AND lower(btrim(COALESCE(t.assigned_to,'')))=lower(btrim(COALESCE(p_new_assignee_name,'')))
      AND (
        public.is_admin()
        OR public.is_assigned_to_me(t.assigned_to)
        OR public.is_assigned_to_me(t.created_by)
        OR public.is_assigned_to_me(t.updated_by)
        OR (
          t.lead_id IS NOT NULL
          AND (public.is_lead_owner_or_admin(t.lead_id) OR public.has_lead_task_or_collab_access(t.lead_id))
        )
      )
    ORDER BY t.id
    LIMIT 1;
  ELSE
    v_task_id := NULL;
  END IF;

  INSERT INTO public.notifications(
    user_id, title, message, type, entity_type, entity_id
  )
  VALUES (
    v_target.id::text,
    'Tasks assigned to you',
    v_actor.full_name || ' assigned ' || v_count ||
      CASE WHEN v_count = 1 THEN ' task to you.' ELSE ' tasks to you.' END,
    'info',
    'task',
    v_task_id
  );

  RETURN jsonb_build_object('notified', true, 'task_count', v_count);
END;
$function$;


-- Review hardening: task links cannot bootstrap access to an otherwise hidden lead.
CREATE OR REPLACE FUNCTION public.enforce_task_lead_link_access()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
BEGIN
  IF NEW.lead_id IS NULL THEN RETURN NEW; END IF;
  IF (SELECT auth.uid()) IS NULL OR COALESCE(current_setting('role',true),'')='service_role' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id THEN RETURN NEW; END IF;
  IF public.is_admin() OR public.is_lead_owner_or_admin(NEW.lead_id)
    OR public.has_lead_task_or_collab_access(NEW.lead_id) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Cannot link a task to a lead without owner, admin, or collaboration access' USING ERRCODE='42501';
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_task_lead_link_access() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_task_lead_link_access() TO service_role;
DROP TRIGGER IF EXISTS trg_enforce_task_lead_link_access ON public.tasks;
CREATE TRIGGER trg_enforce_task_lead_link_access BEFORE INSERT OR UPDATE OF lead_id ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.enforce_task_lead_link_access();

DROP POLICY IF EXISTS "Authenticated staff can clean up own unreferenced cross-owner uploads" ON storage.objects;
CREATE POLICY "Authenticated staff can clean up own unreferenced cross-owner uploads" ON storage.objects FOR DELETE TO authenticated
USING (bucket_id='crm-attachments' AND public.can_cleanup_unreferenced_cross_owner_upload(storage.objects.name));

DROP POLICY IF EXISTS "Users can view assigned or created leads" ON public.leads;
CREATE POLICY "Users can view assigned or created leads" ON public.leads FOR SELECT TO authenticated
USING (is_assigned_to_me(assigned_to) OR is_assigned_to_me(created_by) OR (SELECT public.is_admin()) OR id IN (SELECT public.get_my_accessible_lead_ids()));

DROP POLICY IF EXISTS "Users can update assigned or created leads" ON public.leads;
CREATE POLICY "Users can update assigned or created leads" ON public.leads FOR UPDATE TO authenticated
USING (is_assigned_to_me(assigned_to) OR is_assigned_to_me(created_by) OR is_admin()
  OR (public.has_discretionary_lead_manage_right() AND public.has_lead_task_or_collab_access(id)))
WITH CHECK (is_assigned_to_me(assigned_to) OR is_assigned_to_me(created_by) OR is_admin()
  OR (public.has_discretionary_lead_manage_right() AND public.has_lead_task_or_collab_access(id)));

DROP FUNCTION IF EXISTS public.log_cross_owner_lead_activity(uuid,text,text,text,jsonb,jsonb,boolean,text,text);
REVOKE ALL ON FUNCTION public.log_cross_owner_lead_activity(uuid,text,text,text,jsonb,jsonb,boolean,text,text,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.log_cross_owner_lead_activity(uuid,text,text,text,jsonb,jsonb,boolean,text,text,timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.request_lead_collaboration(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.request_lead_collaboration(uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.respond_lead_collaboration_request(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.respond_lead_collaboration_request(uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.manage_lead_collaborators(uuid[],uuid[],text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.manage_lead_collaborators(uuid[],uuid[],text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.append_lead_material_interests(uuid,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.append_lead_material_interests(uuid,text[]) TO authenticated;
REVOKE ALL ON FUNCTION public.fill_lead_site_plus_code_if_empty(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fill_lead_site_plus_code_if_empty(uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.notify_task_reassignment_batch(uuid[],text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.notify_task_reassignment_batch(uuid[],text) TO authenticated;

DO $migration$
DECLARE v_def text; v_old text; v_new text;
BEGIN
  SELECT pg_get_functiondef('public.sync_task_reminders_on_task_change()'::regprocedure) INTO v_def;
  v_old := $old$IF v_metadata_only_changed THEN
    UPDATE public.reminders
       SET title = CASE WHEN is_snoozed THEN 'Snoozed task: ' ELSE 'Reminder: ' END || NEW.title,
           assigned_to = v_assigned_name,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false
       AND is_auto_task_reminder = true;
    RETURN NEW;
  END IF;$old$;
  v_new := $new$IF v_metadata_only_changed THEN
    UPDATE public.reminders
       SET title = CASE WHEN is_auto_task_reminder IS TRUE THEN
                          CASE WHEN is_snoozed THEN 'Snoozed task: ' ELSE 'Reminder: ' END || NEW.title
                        ELSE title END,
           assigned_to = CASE WHEN is_auto_task_reminder IS TRUE OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
                              THEN v_assigned_name ELSE assigned_to END,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks') AND entity_id = NEW.id AND is_dismissed = false
       AND (is_auto_task_reminder IS TRUE OR (is_auto_task_reminder IS NOT TRUE AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to));
    RETURN NEW;
  END IF;$new$;
  IF position(v_new IN v_def)=0 THEN
    IF position(v_old IN v_def)>0 THEN
      v_def:=replace(v_def,v_old,v_new);
    ELSE
      v_old := $prior$IF v_metadata_only_changed THEN
    UPDATE public.reminders
       SET title = CASE
                     WHEN is_auto_task_reminder IS TRUE THEN
                       CASE WHEN is_snoozed THEN 'Snoozed task: ' ELSE 'Reminder: ' END || NEW.title
                     ELSE title
                   END,
           assigned_to = v_assigned_name,
           updated_at = now()
     WHERE lower(entity_type) IN ('task', 'tasks')
       AND entity_id = NEW.id
       AND is_dismissed = false;
    RETURN NEW;
  END IF;$prior$;
      IF position(v_old IN v_def)>0 THEN v_def:=replace(v_def,v_old,v_new);
      ELSE RAISE EXCEPTION 'Expected task reminder metadata branch was not found; refusing unexpected function replacement'; END IF;
    END IF;
  END IF;
  -- Schedule edits transfer open manual reminders only on actual reassignment.
  IF position('IF v_schedule_or_flag_changed AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN' IN v_def)=0 THEN
    v_def:=replace(v_def,'  IF v_metadata_only_changed THEN',$schedule$  IF v_schedule_or_flag_changed AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    UPDATE public.reminders SET assigned_to=v_assigned_name, updated_at=now()
     WHERE lower(entity_type) IN ('task','tasks') AND entity_id=NEW.id AND is_dismissed=false
       AND is_auto_task_reminder IS NOT TRUE;
  END IF;

  IF v_metadata_only_changed THEN$schedule$);
    IF position('IF v_schedule_or_flag_changed AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN' IN v_def)=0 THEN
      RAISE EXCEPTION 'Expected task reminder schedule branch was not found; refusing unexpected function replacement';
    END IF;
  END IF;
  EXECUTE v_def;
END;
$migration$;

REVOKE ALL ON FUNCTION public.sync_task_reminders_on_task_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_authenticated_active_actor() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_lead_task_or_collab_access(uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.can_actor_blind_drop_on_lead(uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.is_lead_owner_or_admin(uuid) FROM PUBLIC,anon;

COMMIT;
