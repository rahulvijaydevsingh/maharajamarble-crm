ALTER TABLE public.backup_jobs
  ADD COLUMN IF NOT EXISTS finalizing_lease_token uuid,
  ADD COLUMN IF NOT EXISTS finalizing_lease_expires_at timestamptz;

CREATE OR REPLACE FUNCTION public.claim_backup_finalization(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer DEFAULT 180
)
RETURNS TABLE (
  claimed boolean,
  current_status text,
  already_completed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lease_secs integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 180), 600));
  v_updated_id uuid;
  v_status text;
BEGIN
  UPDATE public.backup_jobs
  SET
    finalizing_lease_token = p_lease_token,
    finalizing_lease_expires_at = now() + make_interval(secs => v_lease_secs),
    updated_at = now()
  WHERE id = p_job_id
    AND status = 'processing'
    AND completed_at IS NULL
    AND (
      finalizing_lease_expires_at IS NULL
      OR finalizing_lease_expires_at < now()
      OR finalizing_lease_token = p_lease_token
    )
  RETURNING id INTO v_updated_id;

  IF v_updated_id IS NOT NULL THEN
    RETURN QUERY SELECT true, 'processing'::text, false;
    RETURN;
  END IF;

  SELECT bj.status INTO v_status
  FROM public.backup_jobs AS bj
  WHERE bj.id = p_job_id;

  RETURN QUERY SELECT false, COALESCE(v_status, 'missing'), (v_status = 'completed');
END;
$$;

REVOKE ALL ON FUNCTION public.claim_backup_finalization(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_backup_finalization(uuid, uuid, integer) TO service_role;
