-- Commit 3 (PR #179): extend workflow automations to MANUAL activity.
--
-- Problem: the only activity_log automation trigger was
-- `trg_automation_activity_site_visit` (WHEN NEW.activity_type = 'site_visit'),
-- and a legacy catch-all `automation_trigger` fired the engine on EVERY
-- activity insert/update, including rows written by the automation engine
-- itself (activity_category = 'automation', user_name = 'automation').
-- That both flooded the Edge Function with non-actionable events and made a
-- self-triggering loop possible: an automation writing activity_category =
-- 'automation' re-entered run-automations immediately.
--
-- Fix: drop both legacy triggers and install ONE narrow manual-activity
-- trigger. It fires only when a human actually wrote the row — a manual
-- activity, an explicit is_manual flag, or a site visit — and never when the
-- row carries the automation markers. `notify_automation_engine()` itself is
-- left untouched (its Vault-based dispatch and error handling are hardened by
-- 20261210184159 and must not be redefined here).
--
-- ZERO-DOWNTIME NOTES
-- - `activity_log.is_manual` was added by an earlier migration, so the WHEN
--   clause can reference it directly.
-- - Dropping and re-creating the trigger takes an AccessExclusive lock on
--   activity_log for milliseconds only; no table rewrite happens.
-- - Idempotent: every statement is guarded (IF EXISTS / OR REPLACE).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Retire the legacy catch-all trigger (fired on EVERY activity insert and
--    update — including automation-written rows).
DROP TRIGGER IF EXISTS automation_trigger ON public.activity_log;

-- 2. Retire the site-visit-only trigger it replaces.
DROP TRIGGER IF EXISTS trg_automation_activity_site_visit ON public.activity_log;

-- 3. Install the single manual-activity trigger.
--
--    Fires when the row is a human-written manual activity OR a site visit,
--    and NEVER for automation-sourced rows (activity_category = 'automation'
--    or user_name = 'automation'). The double COALESCE guard also covers
--    legacy clients that insert the category as NULL.
DROP TRIGGER IF EXISTS trg_automation_activity_manual ON public.activity_log;
CREATE TRIGGER trg_automation_activity_manual
AFTER INSERT ON public.activity_log
FOR EACH ROW
WHEN (
  (
    NEW.activity_category = 'manual'
    OR NEW.is_manual IS TRUE
    OR NEW.activity_type = 'site_visit'
  )
  AND COALESCE(NEW.activity_category, '') <> 'automation'
  AND lower(btrim(COALESCE(NEW.user_name, ''))) <> 'automation'
)
EXECUTE FUNCTION public.notify_automation_engine();

COMMIT;
