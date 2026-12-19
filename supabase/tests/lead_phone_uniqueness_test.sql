-- Preview-only transactional regression suite for active lead phone uniqueness.
-- All synthetic rows and role/claim changes are rolled back at the end.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Test 1: function grants and pinned search_path.
DO $$
DECLARE
  v_rpc oid := 'public.check_active_lead_phone_duplicate(text,text,uuid)'::regprocedure;
  v_trigger oid := 'public.enforce_active_lead_phone_uniqueness()'::regprocedure;
BEGIN
  IF has_function_privilege('anon', v_rpc, 'EXECUTE')
     OR has_function_privilege('anon', v_trigger, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', v_trigger, 'EXECUTE')
     OR has_function_privilege('service_role', v_trigger, 'EXECUTE') THEN
    RAISE EXCEPTION 'Test 1 failed: function privileges do not match least-privilege contract';
  END IF;
  IF NOT (SELECT p.proconfig @> ARRAY['search_path=public, pg_temp']
          FROM pg_proc p WHERE p.oid=v_rpc)
     OR NOT (SELECT p.proconfig @> ARRAY['search_path=public, pg_temp']
             FROM pg_proc p WHERE p.oid=v_trigger) THEN
    RAISE EXCEPTION 'Test 1 failed: search_path is not pinned';
  END IF;
END;
$$;

-- Test 2: authenticated with auth.uid() NULL is rejected with SQLSTATE 28000.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '', true);
DO $$
DECLARE
  v_denied boolean := false;
BEGIN
  BEGIN
    PERFORM public.check_active_lead_phone_duplicate('9999000123', 'owner', NULL);
  EXCEPTION WHEN SQLSTATE '28000' THEN
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'Test 2 failed: unauthenticated RPC call was not rejected with 28000';
  END IF;
END;
$$;
RESET ROLE;

-- Synthetic fixtures are created as service_role and are rolled back below.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('test.owner_lead_id', gen_random_uuid()::text, true);
INSERT INTO public.leads (id, name, phone, designation, assigned_to, created_by, status)
VALUES (
  current_setting('test.owner_lead_id')::uuid,
  'Duplicate Gate Synthetic Owner',
  '9999000123',
  'owner',
  'Nipun Tantia',
  'Nipun Tantia',
  'new'
);

-- Test 3: RLS hides the lead from Mandeep while the RPC detects it without PII.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '372e9660-303d-413a-8b10-ee8f4523d033', true);
DO $$
DECLARE
  v_visible integer;
  v_result jsonb;
BEGIN
  SELECT count(*)::integer INTO v_visible
  FROM public.leads
  WHERE phone='9999000123';

  IF v_visible <> 0 THEN
    RAISE EXCEPTION 'Test 3 failed: field-agent RLS exposed % owner row(s)', v_visible;
  END IF;

  v_result := public.check_active_lead_phone_duplicate('9999000123', 'architect', NULL);
  IF v_result->>'blocked' <> 'true'
     OR v_result->>'reason' <> 'active_owner_exists'
     OR v_result->>'match_count' <> '1' THEN
    RAISE EXCEPTION 'Test 3 failed: cross-staff RPC result unexpected: %', v_result;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_object_keys(v_result) AS keys(key)
    WHERE key NOT IN ('blocked','reason','match_count','match_scope','existing_designation','assigned_to','status','matched_lead_id','matched_on','is_mine','collaboration_status')
  ) OR (SELECT count(*) FROM jsonb_object_keys(v_result)) <> 11 THEN
    RAISE EXCEPTION 'Test 3 failed: RPC returned unexpected keys: %', v_result;
  END IF;
END;
$$;
RESET ROLE;
SET LOCAL ROLE service_role;

-- Test 4: duplicate active owners and professional-over-owner inserts fail 23505;
-- excluding the edited lead itself is non-blocking.
DO $$
DECLARE
  v_owner_id uuid := current_setting('test.owner_lead_id')::uuid;
  v_result jsonb;
  v_failed boolean;
BEGIN
  v_result := public.check_active_lead_phone_duplicate('9999000123', 'owner', v_owner_id);
  IF v_result->>'blocked' <> 'false' OR v_result->>'match_count' <> '0' THEN
    RAISE EXCEPTION 'Test 4 failed: excluding the edited lead did not clear its own match: %', v_result;
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO public.leads (name, phone, designation, assigned_to, created_by, status)
    VALUES ('Duplicate Gate Second Owner','9999000123','owner','Nipun Tantia','Nipun Tantia','new');
  EXCEPTION WHEN SQLSTATE '23505' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Test 4 failed: second active owner insert was accepted';
  END IF;

  v_failed := false;
  BEGIN
    INSERT INTO public.leads (name, phone, designation, assigned_to, created_by, status)
    VALUES ('Duplicate Gate Architect Over Owner','9999000123','architect','Nipun Tantia','Nipun Tantia','new');
  EXCEPTION WHEN SQLSTATE '23505' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Test 4 failed: professional over active owner insert was accepted';
  END IF;
END;
$$;

-- Test 5: space/hyphen designation normalization, multi-site allowance,
-- professional-to-owner flip blocking, and soft-deleted owner restoration block.
SELECT set_config('test.deleted_owner_id', gen_random_uuid()::text, true);
INSERT INTO public.leads (id, name, phone, designation, assigned_to, created_by, status, deleted_at)
VALUES (
  current_setting('test.deleted_owner_id')::uuid,
  'Duplicate Gate Soft Deleted Owner',
  '9999000124',
  'owner',
  'Nipun Tantia',
  'Nipun Tantia',
  'deleted',
  now()
);
SELECT set_config('test.pro_one_id', gen_random_uuid()::text, true);
INSERT INTO public.leads (id, name, phone, designation, assigned_to, created_by, status)
VALUES (
  current_setting('test.pro_one_id')::uuid,
  'Duplicate Gate Interior Designer',
  '9999000124',
  'Interior Designer',
  'Nipun Tantia',
  'Nipun Tantia',
  'new'
);
SELECT set_config('test.pro_two_id', gen_random_uuid()::text, true);
INSERT INTO public.leads (id, name, phone, designation, assigned_to, created_by, status)
VALUES (
  current_setting('test.pro_two_id')::uuid,
  'Duplicate Gate Real Estate Developer',
  '9999000124',
  'real-estate-developer',
  'Nipun Tantia',
  'Nipun Tantia',
  'new'
);
DO $$
DECLARE
  v_result jsonb;
  v_failed boolean;
BEGIN
  v_result := public.check_active_lead_phone_duplicate('9999000124', 'interior_designer', NULL);
  IF v_result->>'blocked' <> 'false'
     OR v_result->>'reason' <> 'professional_multi_site_allowed'
     OR v_result->>'match_count' <> '2' THEN
    RAISE EXCEPTION 'Test 5 failed: professional multi-site result unexpected: %', v_result;
  END IF;

  v_failed := false;
  BEGIN
    UPDATE public.leads SET designation='owner'
    WHERE id=current_setting('test.pro_two_id')::uuid;
  EXCEPTION WHEN SQLSTATE '23505' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Test 5 failed: professional-to-owner designation flip was accepted';
  END IF;

  v_failed := false;
  BEGIN
    UPDATE public.leads SET status='new', deleted_at=NULL
    WHERE id=current_setting('test.deleted_owner_id')::uuid;
  EXCEPTION WHEN SQLSTATE '23505' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'Test 5 failed: restoring a soft-deleted owner over active professionals was accepted';
  END IF;
END;
$$;

-- Test 6: lost and converted records no longer reserve an active owner phone.
DO $$
DECLARE
  v_owner_id uuid := current_setting('test.owner_lead_id')::uuid;
  v_reentry_id uuid;
BEGIN
  UPDATE public.leads SET status='lost' WHERE id=v_owner_id;

  INSERT INTO public.leads (name, phone, designation, assigned_to, created_by, status)
  VALUES ('Duplicate Gate Lost Re-entry','9999000123','owner','Nipun Tantia','Nipun Tantia','new')
  RETURNING id INTO v_reentry_id;

  UPDATE public.leads SET is_converted=true WHERE id=v_reentry_id;

  INSERT INTO public.leads (name, phone, designation, assigned_to, created_by, status)
  VALUES ('Duplicate Gate Converted Re-entry','9999000123','owner','Nipun Tantia','Nipun Tantia','new');
END;
$$;

-- Test 7: service_role may call the RPC without an end-user JWT and receives the full response contract.
DO $$
DECLARE v_result jsonb;
BEGIN
  v_result := public.check_active_lead_phone_duplicate('9999000999','owner',NULL);
  IF NOT (v_result ? 'blocked' AND v_result ? 'reason' AND v_result ? 'match_count' AND v_result ? 'match_scope' AND v_result ? 'matched_lead_id' AND v_result ? 'collaboration_status') THEN
    RAISE EXCEPTION 'Test 7 failed: service_role response keys incomplete: %',v_result;
  END IF;
END;
$$;

-- Test 8: metadata and grants required by the Preview Security Advisor check.
DO $$
DECLARE
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public'
    AND p.proname IN ('check_active_lead_phone_duplicate','enforce_active_lead_phone_uniqueness')
    AND (
      NOT p.prosecdef
      OR NOT (p.proconfig @> ARRAY['search_path=public, pg_temp'])
      OR has_function_privilege('anon',p.oid,'EXECUTE')
    );
  IF v_bad <> 0 THEN
    RAISE EXCEPTION 'Test 8 failed: new function security metadata incorrect';
  END IF;

  IF NOT has_function_privilege('authenticated','public.check_active_lead_phone_duplicate(text,text,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.enforce_active_lead_phone_uniqueness()','EXECUTE') THEN
    RAISE EXCEPTION 'Test 8 failed: client RPC and trigger grants incorrect';
  END IF;
END;
$$;

ROLLBACK;
SELECT 'PASS: transactional SQL assertions 1-7 completed; all fixtures rolled back.' AS result;
