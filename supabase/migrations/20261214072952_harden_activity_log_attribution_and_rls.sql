-- Canonical actor attribution and assignee-based visibility for activity_log.
-- Preview-first rollout: only the authenticated direct insert path is rewritten.
CREATE OR REPLACE FUNCTION public.enforce_activity_log_actor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_full_name text;
BEGIN
  IF v_uid IS NOT NULL
     AND COALESCE(auth.role(), '') = 'authenticated'
     AND auth.jwt() ->> 'is_anonymous' IS DISTINCT FROM 'true'
     AND pg_trigger_depth() = 1
  THEN
    SELECT NULLIF(btrim(p.full_name), '')
      INTO v_full_name
      FROM public.profiles AS p
     WHERE p.id = v_uid;

    IF v_full_name IS NULL THEN
      RAISE EXCEPTION 'Authenticated user profile full_name is required for activity_log attribution'
        USING ERRCODE = '42501';
    END IF;

    NEW.user_id := v_uid::text;
    NEW.user_name := v_full_name;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_activity_log_actor() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_activity_log_actor ON public.activity_log;
CREATE TRIGGER trg_enforce_activity_log_actor
  BEFORE INSERT ON public.activity_log
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_activity_log_actor();

DROP POLICY IF EXISTS "Users can view activity logs for accessible entities" ON public.activity_log;
CREATE POLICY "Users can view activity logs for accessible entities"
  ON public.activity_log
  FOR SELECT
  TO public
  USING (
    public.is_assigned_to_me(activity_log.user_name)
    OR activity_log.user_id = (SELECT auth.uid())::text
    OR EXISTS (
      SELECT 1
        FROM public.leads AS l
       WHERE l.id = activity_log.lead_id
         AND (
           public.is_assigned_to_me(l.assigned_to)
           OR public.is_assigned_to_me(l.created_by)
         )
    )
    OR EXISTS (
      SELECT 1
        FROM public.customers AS c
       WHERE c.id = activity_log.customer_id
         AND (
           public.is_assigned_to_me(c.assigned_to)
           OR public.is_assigned_to_me(c.created_by)
         )
    )
    OR public.is_admin()
  );