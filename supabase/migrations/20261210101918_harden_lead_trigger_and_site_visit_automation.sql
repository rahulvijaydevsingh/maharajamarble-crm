CREATE OR REPLACE FUNCTION public.enforce_active_lead_phone_uniqueness()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_digits text;
  v_phone10 text;
  v_norm_desig text;
  v_is_pro boolean;
  v_has_non_pro boolean := false;
  v_has_any_other boolean := false;
  v_pro_types CONSTANT text[] := ARRAY[
    'architect','interior_designer','contractor','builder','engineer','pmc',
    'consultant','structural_engineer','landscape_architect','site_supervisor',
    'real_estate_developer','kitchen_maker','supplier','vendor','partner'
  ];
BEGIN
  IF NEW.deleted_at IS NOT NULL
     OR COALESCE(NEW.is_converted, false) = true
     OR lower(trim(COALESCE(NEW.status, ''))) IN ('lost', 'deleted') THEN
    RETURN NEW;
  END IF;
  v_digits := regexp_replace(COALESCE(NEW.phone, ''), '\D', '', 'g');
  IF length(v_digits) < 10 THEN RETURN NEW; END IF;
  v_phone10 := right(v_digits, 10);
  v_norm_desig := regexp_replace(lower(trim(COALESCE(NULLIF(trim(NEW.designation), ''), 'owner'))), '[\s-]+', '_', 'g');
  v_is_pro := v_norm_desig = ANY(v_pro_types);
  PERFORM pg_advisory_xact_lock(hashtext('active_lead_phone:' || v_phone10));
  SELECT
    COALESCE(bool_or(NOT (
      regexp_replace(lower(trim(COALESCE(NULLIF(trim(l.designation), ''), 'owner'))), '[\s-]+', '_', 'g') = ANY(v_pro_types)
    )), false),
    (count(*) > 0)
  INTO v_has_non_pro, v_has_any_other
  FROM public.leads l
  WHERE l.deleted_at IS NULL
    AND COALESCE(l.is_converted, false) = false
    AND lower(trim(COALESCE(l.status, ''))) NOT IN ('lost', 'deleted')
    AND l.id IS DISTINCT FROM NEW.id
    AND length(regexp_replace(COALESCE(l.phone, ''), '\D', '', 'g')) >= 10
    AND right(regexp_replace(COALESCE(l.phone, ''), '\D', '', 'g'), 10) = v_phone10;
  IF v_has_non_pro THEN
    RAISE EXCEPTION 'An active non-professional lead already exists for phone %', v_phone10
      USING ERRCODE = '23505',
            CONSTRAINT = 'uq_leads_active_non_professional_phone10',
            DETAIL = 'active_owner_exists';
  END IF;
  IF NOT v_is_pro AND v_has_any_other THEN
    RAISE EXCEPTION 'Cannot save an active owner lead while another active lead already uses phone %', v_phone10
      USING ERRCODE = '23505',
            CONSTRAINT = 'uq_leads_active_non_professional_phone10',
            DETAIL = 'cannot_set_owner_with_existing_active_lead';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_active_lead_phone_uniqueness()
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.notify_site_visit_activity_automation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  payload jsonb;
  edge_url text;
  anon_key text;
BEGIN
  edge_url := current_setting('app.settings.supabase_url', true);
  anon_key := current_setting('app.settings.supabase_anon_key', true);
  IF edge_url IS NULL OR edge_url = '' THEN
    edge_url := 'https://wgffvhbzhexptvdraczc.supabase.co';
  END IF;
  IF anon_key IS NULL OR anon_key = '' THEN
    RAISE WARNING 'Site visit automation trigger skipped: app.settings.supabase_anon_key is not configured';
    RETURN NEW;
  END IF;
  payload := jsonb_build_object(
    'entity_type', 'activity_log',
    'entity_id', NEW.id::text,
    'operation', 'INSERT',
    'new_row', to_jsonb(NEW),
    'old_row', NULL
  );
  PERFORM net.http_post(
    url := edge_url || '/functions/v1/run-automations',
    body := payload,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || anon_key,
      'apikey', anon_key
    )
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Site visit automation trigger failed: %', SQLERRM;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_site_visit_activity_automation()
FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_automation_activity_site_visit ON public.activity_log;
CREATE TRIGGER trg_automation_activity_site_visit
AFTER INSERT ON public.activity_log
FOR EACH ROW
WHEN (NEW.activity_type = 'site_visit')
EXECUTE FUNCTION public.notify_site_visit_activity_automation();