-- ============================================================================
-- Migration: 004_extended_tables.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:   Additive tables for inspection findings, evidence chain-of-custody
--            history, and notifications. Idempotent & non-destructive.
-- Note:      Document verification (inspection_documents) and incident timeline
--            (incident_timeline) are already created in 001_initial_database.sql.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Inspection Findings (granular observations linked to an inspection)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inspection_findings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id   TEXT NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  category        TEXT NOT NULL CHECK (category IN ('document_issue', 'cash', 'liquor', 'drugs', 'weapons', 'other')),
  severity        TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'suspected', 'confirmed')),
  summary         TEXT NOT NULL,
  amount_inr      NUMERIC(14, 2) CHECK (amount_inr IS NULL OR amount_inr >= 0),
  verified_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at     TIMESTAMPTZ,
  created_by      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_inspection_findings_inspection_id
  ON public.inspection_findings(inspection_id);
CREATE INDEX IF NOT EXISTS idx_inspection_findings_category
  ON public.inspection_findings(category);

DROP TRIGGER IF EXISTS trg_inspection_findings_updated_at ON public.inspection_findings;
CREATE TRIGGER trg_inspection_findings_updated_at
  BEFORE UPDATE ON public.inspection_findings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Evidence Custody History (append-only chain of custody)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.evidence_custody_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_id     TEXT NOT NULL REFERENCES public.evidence_files(id) ON DELETE CASCADE,
  action          TEXT NOT NULL CHECK (action IN ('uploaded', 'linked_inspection', 'linked_incident', 'viewed', 'download_url_issued', 'verified', 'flagged', 'archived')),
  actor_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role      TEXT,
  check_post_id   TEXT REFERENCES public.check_posts(id) ON DELETE SET NULL,
  note            TEXT,
  ip_address      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_evidence_custody_evidence_time
  ON public.evidence_custody_logs(evidence_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_custody_actor_id
  ON public.evidence_custody_logs(actor_id);

-- ----------------------------------------------------------------------------
-- 3. Notifications (role- or user-targeted alerts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id    UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_role     public.user_role,
  check_post_id   TEXT REFERENCES public.check_posts(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  message         TEXT NOT NULL,
  severity        TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'alert')),
  entity_type     TEXT,
  entity_id       TEXT,
  is_read         BOOLEAN NOT NULL DEFAULT FALSE,
  read_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications(recipient_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_target_role
  ON public.notifications(target_role, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Enable RLS & Secure Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.inspection_findings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_custody_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications         ENABLE ROW LEVEL SECURITY;

-- INSPECTION FINDINGS
DROP POLICY IF EXISTS findings_select_scoped ON public.inspection_findings;
CREATE POLICY findings_select_scoped ON public.inspection_findings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.id = inspection_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() IN ('officer', 'videographer') AND public.is_assigned_to_check_post(i.check_post_id))
        )
    )
  );

DROP POLICY IF EXISTS findings_insert_authorized ON public.inspection_findings;
CREATE POLICY findings_insert_authorized ON public.inspection_findings
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.id = inspection_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(i.check_post_id))
        )
    )
  );

DROP POLICY IF EXISTS findings_update_supervisor ON public.inspection_findings;
CREATE POLICY findings_update_supervisor ON public.inspection_findings
  FOR UPDATE TO authenticated
  USING (public.is_supervisor_or_admin())
  WITH CHECK (public.is_supervisor_or_admin());

-- EVIDENCE CUSTODY LOGS (append-only; visible to supervisors/admins and owning uploader/assigned post)
DROP POLICY IF EXISTS custody_select_scoped ON public.evidence_custody_logs;
CREATE POLICY custody_select_scoped ON public.evidence_custody_logs
  FOR SELECT TO authenticated
  USING (
    public.is_supervisor_or_admin()
    OR EXISTS (
      SELECT 1 FROM public.evidence_files ef
      WHERE ef.id = evidence_id
        AND (
          ef.uploaded_by = auth.uid()
          OR (ef.check_post_id IS NOT NULL AND public.is_assigned_to_check_post(ef.check_post_id))
        )
    )
  );

-- NOTIFICATIONS
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  USING (
    recipient_id = auth.uid()
    OR (target_role IS NOT NULL AND target_role = public.current_user_role())
    OR public.is_admin()
  );

DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own ON public.notifications
  FOR UPDATE TO authenticated
  USING (recipient_id = auth.uid() OR public.is_admin())
  WITH CHECK (recipient_id = auth.uid() OR public.is_admin());
