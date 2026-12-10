-- Use the shared environment dispatcher for site-visit activity inserts.
DROP TRIGGER IF EXISTS trg_automation_activity_site_visit ON public.activity_log;
DROP FUNCTION IF EXISTS public.notify_site_visit_activity_automation();

CREATE TRIGGER trg_automation_activity_site_visit
AFTER INSERT ON public.activity_log
FOR EACH ROW
WHEN (NEW.activity_type = 'site_visit')
EXECUTE FUNCTION public.notify_automation_engine();
