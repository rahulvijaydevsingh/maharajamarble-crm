CREATE OR REPLACE FUNCTION public.notify_automation_engine()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_supabase_url text;
  v_anon_key text;
  v_internal_secret text;
  payload jsonb;
BEGIN
  payload := jsonb_build_object(
    'entity_type', TG_TABLE_NAME,
    'entity_id', NEW.id::text,
    'operation', TG_OP,
    'new_row', to_jsonb(NEW),
    'old_row', CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END
  );

  SELECT decrypted_secret
    INTO v_supabase_url
  FROM vault.decrypted_secrets
  WHERE name = 'automation_supabase_url'
  LIMIT 1;

  SELECT decrypted_secret
    INTO v_anon_key
  FROM vault.decrypted_secrets
  WHERE name = 'automation_anon_key'
  LIMIT 1;

  SELECT decrypted_secret
    INTO v_internal_secret
  FROM vault.decrypted_secrets
  WHERE name = 'automation_internal_secret'
  LIMIT 1;

  IF NULLIF(btrim(v_supabase_url), '') IS NULL
     OR NULLIF(btrim(v_anon_key), '') IS NULL
     OR NULLIF(btrim(v_internal_secret), '') IS NULL THEN
    RAISE WARNING '[notify_automation_engine] Missing Vault config; skipping automation webhook dispatch';
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url := rtrim(btrim(v_supabase_url), '/') || '/functions/v1/run-automations',
    body := payload,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || btrim(v_anon_key),
      'apikey', btrim(v_anon_key),
      'x-internal-secret', btrim(v_internal_secret)
    )
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[notify_automation_engine] Automation dispatch failed: %', SQLERRM;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.notify_automation_engine() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS automation_trigger ON public.customers;
DROP TRIGGER IF EXISTS automation_trigger ON public.leads;
DROP TRIGGER IF EXISTS automation_trigger ON public.professionals;
DROP TRIGGER IF EXISTS automation_trigger ON public.tasks;
