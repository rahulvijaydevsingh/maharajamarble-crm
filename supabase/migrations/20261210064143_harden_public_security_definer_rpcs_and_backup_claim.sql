-- P1-B: Restrict public SECURITY DEFINER RPC exposure and pin backup claim search_path.
-- The three public RLS helper functions is_admin(), is_assigned_to_me(text), and
-- get_current_user_email() are intentionally not modified.

CREATE OR REPLACE FUNCTION public.get_all_staff_roles()
RETURNS TABLE(user_id uuid, role public.app_role)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  RETURN QUERY
  SELECT ur.user_id, ur.role
  FROM public.user_roles AS ur;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_all_staff_roles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_all_staff_roles() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_current_user_full_name() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_user_full_name() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_user_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_role(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invoke_backup_worker(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_automation_engine() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_followup_dates_on_task_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trigger_backup_worker_on_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_task_status_override() FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.claim_backup_table(uuid, text) SET search_path = '';
REVOKE ALL ON FUNCTION public.claim_backup_table(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_backup_table(uuid, text) TO service_role;
