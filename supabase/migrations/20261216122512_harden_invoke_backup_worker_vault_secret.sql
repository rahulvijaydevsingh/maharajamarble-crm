CREATE OR REPLACE FUNCTION public.invoke_backup_worker(job_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_edge_url text;
  v_anon_key text;
  v_cron_secret text;
  v_missing_secret text;
BEGIN
  SELECT btrim(decrypted_secret)
    INTO v_edge_url
    FROM vault.decrypted_secrets
    WHERE name = 'automation_supabase_url'
    LIMIT 1;

  SELECT btrim(decrypted_secret)
    INTO v_anon_key
    FROM vault.decrypted_secrets
    WHERE name = 'automation_anon_key'
    LIMIT 1;

  SELECT btrim(decrypted_secret)
    INTO v_cron_secret
    FROM vault.decrypted_secrets
    WHERE name = 'backup_cron_secret'
    LIMIT 1;

  IF COALESCE(v_edge_url, '') = '' THEN
    v_missing_secret := 'automation_supabase_url';
  ELSIF COALESCE(v_anon_key, '') = '' THEN
    v_missing_secret := 'automation_anon_key';
  ELSIF COALESCE(v_cron_secret, '') = '' THEN
    v_missing_secret := 'backup_cron_secret';
  END IF;

  IF v_missing_secret IS NOT NULL THEN
    RAISE WARNING 'invoke_backup_worker: missing Vault secret (%)', v_missing_secret;
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_edge_url || '/functions/v1/crm-backup-worker',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_anon_key,
      'apikey', v_anon_key,
      'x-cron-secret', v_cron_secret
    ),
    body := CASE
      WHEN job_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('job_id', job_id)
    END
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'invoke_backup_worker failed: %', SQLERRM;
END;
$function$;

REVOKE ALL ON FUNCTION public.invoke_backup_worker(uuid) FROM PUBLIC, anon, authenticated;
