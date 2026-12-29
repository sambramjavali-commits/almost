-- ============================================================================
-- Migration: 009_drop_redundant_legacy_tables.sql
-- STATUS: Pending manual execution in Supabase SQL Editor
--         (MCP confirmation auto-cancels DROP statements in this environment.)
--
-- Pre-checks verified before writing this script:
--   - public.duty_assignments : 0 rows; RLS helper is_assigned_to_check_post()
--                               now uses public.check_post_officers.
--   - public.incidents        : 0 rows; incident_timeline RLS policies & new
--                               violation_id FK now use public.violations.
--   - public.evidence_files   : 2 dummy metadata-only rows with NO objects in
--                               storage.objects (archived in public.audit_logs
--                               with action = 'migration.archived_orphan_evidence_file');
--                               storage.objects & evidence_custody_logs RLS
--                               policies now use public.evidence.
--
-- Safe to run once you have verified no external scripts query these 3 tables.
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.duty_assignments') IS NOT NULL
     AND (SELECT count(*) FROM public.duty_assignments) > 0 THEN
    RAISE EXCEPTION 'Aborting: public.duty_assignments is not empty.';
  END IF;

  IF to_regclass('public.incidents') IS NOT NULL
     AND (SELECT count(*) FROM public.incidents) > 0 THEN
    RAISE EXCEPTION 'Aborting: public.incidents is not empty.';
  END IF;

  IF to_regclass('public.evidence_files') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.evidence_files ef
       JOIN storage.objects so
         ON so.bucket_id = ef.bucket_name AND so.name = ef.object_path
     ) THEN
    RAISE EXCEPTION 'Aborting: public.evidence_files still has rows backed by storage.objects.';
  END IF;
END $$;

ALTER TABLE public.incident_timeline
  DROP CONSTRAINT IF EXISTS incident_timeline_incident_id_fkey;

ALTER TABLE public.evidence_custody_logs
  DROP CONSTRAINT IF EXISTS evidence_custody_logs_evidence_id_fkey;

DROP TABLE IF EXISTS public.duty_assignments;
DROP TABLE IF EXISTS public.evidence_files;
DROP TABLE IF EXISTS public.incidents;
