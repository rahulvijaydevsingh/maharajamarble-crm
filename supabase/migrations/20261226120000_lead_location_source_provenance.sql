SET LOCAL lock_timeout = '5s';

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS location_source text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.leads'::regclass
      AND conname = 'leads_location_source_check'
  ) THEN
    ALTER TABLE public.leads
      ADD CONSTRAINT leads_location_source_check
      CHECK (
        location_source IS NULL
        OR location_source IN (
          'live_gps_button',
          'live_gps_photo_pick',
          'manual_plus_code',
          'manual_address',
          'professional_address_prefill',
          'unknown_legacy'
        )
      );
  END IF;
END;
$$;
