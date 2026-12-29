-- ============================================================================
-- Migration: 008_repoint_policies_and_supporting_tables.sql
-- Executed on Supabase project sukdeobwbfaosjiuihsb via MCP apply_migration
-- Purpose: Re-point incident_timeline, evidence_custody_logs, evidence RLS,
--          and storage.objects SELECT RLS policy from legacy duplicate tables
--          (incidents, evidence_files) to core tables (violations, evidence).
-- ============================================================================

ALTER TABLE public.incident_timeline
  ADD COLUMN IF NOT EXISTS violation_id UUID REFERENCES public.violations(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_incident_timeline_violation_id
  ON public.incident_timeline(violation_id);

ALTER POLICY incident_timeline_select_scoped ON public.incident_timeline
  USING (
    EXISTS (
      SELECT 1 FROM public.violations v
      WHERE v.id = violation_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(v.check_post_id))
        )
    )
  );

ALTER POLICY incident_timeline_insert_authorized ON public.incident_timeline
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.violations v
      WHERE v.id = violation_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(v.check_post_id))
        )
    )
  );

ALTER TABLE public.incident_timeline
  ALTER COLUMN incident_id DROP NOT NULL;

ALTER TABLE public.evidence_custody_logs
  ADD COLUMN IF NOT EXISTS evidence_uuid UUID REFERENCES public.evidence(id) ON DELETE CASCADE;

ALTER TABLE public.evidence_custody_logs
  ALTER COLUMN evidence_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_evidence_custody_logs_evidence_uuid
  ON public.evidence_custody_logs(evidence_uuid);

ALTER POLICY custody_select_scoped ON public.evidence_custody_logs
  USING (
    public.is_supervisor_or_admin()
    OR EXISTS (
      SELECT 1 FROM public.evidence e
      WHERE e.id = evidence_custody_logs.evidence_uuid
        AND (
          e.uploaded_by = (select auth.uid())
          OR (e.check_post_id IS NOT NULL AND public.is_assigned_to_check_post(e.check_post_id))
        )
    )
  );

ALTER POLICY evidence_select_scoped ON public.evidence
  USING (
    public.is_supervisor_or_admin()
    OR uploaded_by = (select auth.uid())
    OR (check_post_id IS NOT NULL AND public.is_assigned_to_check_post(check_post_id))
    OR EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.id = evidence.inspection_id
        AND public.is_assigned_to_check_post(i.check_post_id)
    )
  );

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='evidence' AND policyname='evidence_update_authorized') THEN
    CREATE POLICY evidence_update_authorized ON public.evidence FOR UPDATE TO authenticated
      USING (public.is_admin() OR uploaded_by = (select auth.uid()))
      WITH CHECK (public.is_admin() OR uploaded_by = (select auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='evidence' AND policyname='evidence_delete_authorized') THEN
    CREATE POLICY evidence_delete_authorized ON public.evidence FOR DELETE TO authenticated
      USING (public.is_admin() OR uploaded_by = (select auth.uid()));
  END IF;
END $$;

ALTER POLICY storage_evidence_select_scoped ON storage.objects
  USING (
    bucket_id IN ('inspection-photos', 'inspection-videos', 'inspection-documents')
    AND (
      public.is_supervisor_or_admin()
      OR EXISTS (
        SELECT 1 FROM public.evidence e
        WHERE e.storage_bucket = storage.objects.bucket_id
          AND e.storage_file_path = storage.objects.name
          AND (
            e.uploaded_by = (select auth.uid())
            OR (e.check_post_id IS NOT NULL AND public.is_assigned_to_check_post(e.check_post_id))
          )
      )
    )
  );
