SET LOCAL lock_timeout = '3s';

-- 1. Active non-professional leads are unique by normalized 10-digit phone.
-- Designation normalization matches src/lib/professionalResolver.ts.
CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_active_non_professional_phone10
ON public.leads (
  (right(regexp_replace(COALESCE(phone, ''), '\D', '', 'g'), 10))
)
WHERE deleted_at IS NULL
  AND COALESCE(is_converted, false) = false
  AND lower(trim(COALESCE(status, ''))) NOT IN ('lost', 'deleted')
  AND length(regexp_replace(COALESCE(phone, ''), '\D', '', 'g')) >= 10
  AND regexp_replace(lower(trim(COALESCE(NULLIF(trim(designation), ''), 'owner'))), '[\s-]+', '_', 'g') NOT IN (
    'architect',
    'interior_designer',
    'contractor',
    'builder',
    'engineer',
    'pmc',
    'consultant',
    'structural_engineer',
    'landscape_architect',
    'site_supervisor',
    'real_estate_developer',
    'kitchen_maker',
    'supplier',
    'vendor',
    'partner'
  );

-- 2. RLS-safe duplicate check. Only minimal, non-PII metadata is returned.
CREATE OR REPLACE FUNCTION public.check_active_lead_phone_duplicate(
  p_phone text,
  p_designation text DEFAULT 'owner',
  p_exclude_lead_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_digits text;
  v_phone10 text;
  v_norm_desig text;
  v_is_pro boolean;
  v_match_count integer := 0;
  v_has_non_pro boolean := false;
  v_rep_designation text := NULL;
  v_rep_assigned_to text := NULL;
  v_rep_status text := NULL;
  v_pro_types CONSTANT text[] := ARRAY[
    'architect',
    'interior_designer',
    'contractor',
    'builder',
    'engineer',
    'pmc',
    'consultant',
    'structural_engineer',
    'landscape_architect',
    'site_supervisor',
    'real_estate_developer',
    'kitchen_maker',
    'supplier',
    'vendor',
    'partner'
  ];
BEGIN
  IF auth.uid() IS NULL AND COALESCE(current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  v_digits := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  IF length(v_digits) < 10 THEN
    RETURN jsonb_build_object(
      'blocked', false,
      'reason', NULL,
      'match_count', 0,
      'existing_designation', NULL,
      'assigned_to', NULL,
      'status', NULL
    );
  END IF;

  v_phone10 := right(v_digits, 10);
  v_norm_desig := regexp_replace(lower(trim(COALESCE(NULLIF(trim(p_designation), ''), 'owner'))), '[\s-]+', '_', 'g');
  v_is_pro := v_norm_desig = ANY(v_pro_types);

  WITH matched AS (
    SELECT
      l.designation,
      l.assigned_to,
      l.status,
      l.created_at,
      (
        regexp_replace(lower(trim(COALESCE(NULLIF(trim(l.designation), ''), 'owner'))), '[\s-]+', '_', 'g') = ANY(v_pro_types)
      ) AS is_pro_match
    FROM public.leads l
    WHERE l.deleted_at IS NULL
      AND COALESCE(l.is_converted, false) = false
      AND lower(trim(COALESCE(l.status, ''))) NOT IN ('lost', 'deleted')
      AND (p_exclude_lead_id IS NULL OR l.id <> p_exclude_lead_id)
      AND length(regexp_replace(COALESCE(l.phone, ''), '\D', '', 'g')) >= 10
      AND right(regexp_replace(COALESCE(l.phone, ''), '\D', '', 'g'), 10) = v_phone10
  ),
  rep AS (
    SELECT designation, assigned_to, status
    FROM matched
    ORDER BY CASE WHEN NOT is_pro_match THEN 0 ELSE 1 END, created_at ASC
    LIMIT 1
  )
  SELECT
    (SELECT count(*)::integer FROM matched),
    COALESCE((SELECT bool_or(NOT is_pro_match) FROM matched), false),
    (SELECT designation FROM rep),
    (SELECT assigned_to FROM rep),
    (SELECT status FROM rep)
  INTO v_match_count, v_has_non_pro, v_rep_designation, v_rep_assigned_to, v_rep_status;

  IF v_match_count = 0 THEN
    RETURN jsonb_build_object(
      'blocked', false,
      'reason', NULL,
      'match_count', 0,
      'existing_designation', NULL,
      'assigned_to', NULL,
      'status', NULL
    );
  END IF;

  IF v_has_non_pro THEN
    RETURN jsonb_build_object(
      'blocked', true,
      'reason', 'active_owner_exists',
      'match_count', v_match_count,
      'existing_designation', v_rep_designation,
      'assigned_to', v_rep_assigned_to,
      'status', v_rep_status
    );
  END IF;

  IF v_is_pro THEN
    RETURN jsonb_build_object(
      'blocked', false,
      'reason', 'professional_multi_site_allowed',
      'match_count', v_match_count,
      'existing_designation', v_rep_designation,
      'assigned_to', v_rep_assigned_to,
      'status', v_rep_status
    );
  END IF;

  RETURN jsonb_build_object(
    'blocked', true,
    'reason', 'cannot_set_owner_with_existing_active_lead',
    'match_count', v_match_count,
    'existing_designation', v_rep_designation,
    'assigned_to', v_rep_assigned_to,
    'status', v_rep_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_active_lead_phone_duplicate(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_active_lead_phone_duplicate(text, text, uuid) TO authenticated, service_role;

-- 3. Race-proof trigger for cross-designation collisions and professional-to-owner flips.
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
    'architect',
    'interior_designer',
    'contractor',
    'builder',
    'engineer',
    'pmc',
    'consultant',
    'structural_engineer',
    'landscape_architect',
    'site_supervisor',
    'real_estate_developer',
    'kitchen_maker',
    'supplier',
    'vendor',
    'partner'
  ];
BEGIN
  IF auth.uid() IS NULL AND COALESCE(current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  IF NEW.deleted_at IS NOT NULL
     OR COALESCE(NEW.is_converted, false) = true
     OR lower(trim(COALESCE(NEW.status, ''))) IN ('lost', 'deleted') THEN
    RETURN NEW;
  END IF;

  v_digits := regexp_replace(COALESCE(NEW.phone, ''), '\D', '', 'g');
  IF length(v_digits) < 10 THEN
    RETURN NEW;
  END IF;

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
    AND l.id <> NEW.id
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

REVOKE ALL ON FUNCTION public.enforce_active_lead_phone_uniqueness() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_active_lead_phone_uniqueness ON public.leads;
CREATE TRIGGER trg_enforce_active_lead_phone_uniqueness
BEFORE INSERT OR UPDATE OF phone, designation, status, deleted_at, is_converted
ON public.leads
FOR EACH ROW
EXECUTE FUNCTION public.enforce_active_lead_phone_uniqueness();
