-- Harden trigger function execution privileges.
-- Postgres table triggers execute without granting callers direct EXECUTE on the trigger function.
REVOKE ALL ON FUNCTION public.sync_task_reminders_on_task_change() FROM PUBLIC, anon, authenticated;
