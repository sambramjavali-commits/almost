-- ============================================================================
-- Migration: 002_rls_and_storage_policies.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:   Row-Level Security (RLS) policies and private Storage buckets.
-- Security:
--   - All buckets are strictly PRIVATE (public = false).
--   - Zero public URLs; backend issues short-lived signed URLs after authz.
--   - Unapproved / pending users cannot access operational records.
--   - Officers and videographers are scoped to assigned check posts.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Authorization Helper Functions (SECURITY DEFINER to avoid RLS recursion)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles
  WHERE id = auth.uid() AND status = 'approved';
$$;

CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND status = 'approved' AND role IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND status = 'approved' AND role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_supervisor_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND status = 'approved' AND role IN ('supervisor', 'admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_to_check_post(p_check_post_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.status = 'approved'
      AND (
        p.role = 'admin'
        OR p.check_post_id = p_check_post_id
        OR EXISTS (
          SELECT 1 FROM public.duty_assignments da
          WHERE da.user_id = p.id
            AND da.check_post_id = p_check_post_id
            AND da.is_active = TRUE
            AND (da.ends_at IS NULL OR da.ends_at > timezone('utc', now()))
        )
      )
  );
$$;

-- ----------------------------------------------------------------------------
-- 2. Enable RLS on Every Application Table
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_posts             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.duty_assignments        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicles                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspection_ref_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspections             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspection_documents    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_timeline       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_files          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs              ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 3. Table Policies
-- ----------------------------------------------------------------------------
-- PROFILES
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_supervisor_or_admin());

DROP POLICY IF EXISTS profiles_update_self_policy ON public.profiles;
CREATE POLICY profiles_update_self_policy ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() OR public.is_admin())
  WITH CHECK (id = auth.uid() OR public.is_admin());

-- CHECK POSTS
DROP POLICY IF EXISTS check_posts_select_policy ON public.check_posts;
CREATE POLICY check_posts_select_policy ON public.check_posts
  FOR SELECT TO authenticated
  USING (
    public.is_supervisor_or_admin()
    OR public.is_assigned_to_check_post(id)
  );

DROP POLICY IF EXISTS check_posts_write_admin ON public.check_posts;
CREATE POLICY check_posts_write_admin ON public.check_posts
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- DUTY ASSIGNMENTS
DROP POLICY IF EXISTS duty_assignments_select_policy ON public.duty_assignments;
CREATE POLICY duty_assignments_select_policy ON public.duty_assignments
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_supervisor_or_admin());

DROP POLICY IF EXISTS duty_assignments_admin_write ON public.duty_assignments;
CREATE POLICY duty_assignments_admin_write ON public.duty_assignments
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- VEHICLES
DROP POLICY IF EXISTS vehicles_select_approved ON public.vehicles;
CREATE POLICY vehicles_select_approved ON public.vehicles
  FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS vehicles_insert_officer_admin ON public.vehicles;
CREATE POLICY vehicles_insert_officer_admin ON public.vehicles
  FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role() IN ('officer', 'supervisor', 'admin'));

DROP POLICY IF EXISTS vehicles_update_officer_admin ON public.vehicles;
CREATE POLICY vehicles_update_officer_admin ON public.vehicles
  FOR UPDATE TO authenticated
  USING (public.current_user_role() IN ('officer', 'supervisor', 'admin'))
  WITH CHECK (public.current_user_role() IN ('officer', 'supervisor', 'admin'));

-- INSPECTIONS
DROP POLICY IF EXISTS inspections_select_scoped ON public.inspections;
CREATE POLICY inspections_select_scoped ON public.inspections
  FOR SELECT TO authenticated
  USING (
    public.is_supervisor_or_admin()
    OR (
      public.current_user_role() IN ('officer', 'videographer')
      AND public.is_assigned_to_check_post(check_post_id)
    )
  );

DROP POLICY IF EXISTS inspections_insert_officer ON public.inspections;
CREATE POLICY inspections_insert_officer ON public.inspections
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      public.current_user_role() = 'officer'
      AND public.is_assigned_to_check_post(check_post_id)
      AND officer_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS inspections_update_admin_supervisor ON public.inspections;
CREATE POLICY inspections_update_admin_supervisor ON public.inspections
  FOR UPDATE TO authenticated
  USING (public.is_supervisor_or_admin())
  WITH CHECK (public.is_supervisor_or_admin());

-- INSPECTION DOCUMENTS
DROP POLICY IF EXISTS inspection_docs_select_scoped ON public.inspection_documents;
CREATE POLICY inspection_docs_select_scoped ON public.inspection_documents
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

DROP POLICY IF EXISTS inspection_docs_insert_officer ON public.inspection_documents;
CREATE POLICY inspection_docs_insert_officer ON public.inspection_documents
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.id = inspection_id
        AND (
          public.is_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(i.check_post_id))
        )
    )
  );

-- INCIDENTS
DROP POLICY IF EXISTS incidents_select_scoped ON public.incidents;
CREATE POLICY incidents_select_scoped ON public.incidents
  FOR SELECT TO authenticated
  USING (
    public.is_supervisor_or_admin()
    OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(check_post_id))
  );

DROP POLICY IF EXISTS incidents_insert_officer ON public.incidents;
CREATE POLICY incidents_insert_officer ON public.incidents
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_supervisor_or_admin()
    OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(check_post_id))
  );

DROP POLICY IF EXISTS incidents_update_supervisor ON public.incidents;
CREATE POLICY incidents_update_supervisor ON public.incidents
  FOR UPDATE TO authenticated
  USING (public.is_supervisor_or_admin())
  WITH CHECK (public.is_supervisor_or_admin());

-- INCIDENT TIMELINE (append-only)
DROP POLICY IF EXISTS incident_timeline_select_scoped ON public.incident_timeline;
CREATE POLICY incident_timeline_select_scoped ON public.incident_timeline
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.incidents inc
      WHERE inc.id = incident_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(inc.check_post_id))
        )
    )
  );

DROP POLICY IF EXISTS incident_timeline_insert_authorized ON public.incident_timeline;
CREATE POLICY incident_timeline_insert_authorized ON public.incident_timeline
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.incidents inc
      WHERE inc.id = incident_id
        AND (
          public.is_supervisor_or_admin()
          OR (public.current_user_role() = 'officer' AND public.is_assigned_to_check_post(inc.check_post_id))
        )
    )
  );

-- EVIDENCE FILES
DROP POLICY IF EXISTS evidence_files_select_scoped ON public.evidence_files;
CREATE POLICY evidence_files_select_scoped ON public.evidence_files
  FOR SELECT TO authenticated
  USING (
    public.is_supervisor_or_admin()
    OR uploaded_by = auth.uid()
    OR (check_post_id IS NOT NULL AND public.is_assigned_to_check_post(check_post_id))
  );

DROP POLICY IF EXISTS evidence_files_insert_authorized ON public.evidence_files;
CREATE POLICY evidence_files_insert_authorized ON public.evidence_files
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND uploaded_by = auth.uid()
    AND (
      public.is_admin()
      OR (kind IN ('vehicle_photo', 'video') AND public.current_user_role() IN ('videographer', 'officer'))
      OR (kind = 'document' AND public.current_user_role() IN ('officer', 'supervisor'))
    )
  );

-- AUDIT LOGS (read-only for admins/supervisors; writes via backend service_role)
DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
CREATE POLICY audit_logs_select_admin ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_supervisor_or_admin());

-- INSPECTION REF COUNTERS (only accessed via SECURITY DEFINER function)
DROP POLICY IF EXISTS ref_counters_deny_direct ON public.inspection_ref_counters;
CREATE POLICY ref_counters_deny_direct ON public.inspection_ref_counters
  FOR ALL TO authenticated
  USING (FALSE)
  WITH CHECK (FALSE);

-- ----------------------------------------------------------------------------
-- 4. Private Supabase Storage Buckets & Policies
--    public = false guarantees ZERO public URL exposure.
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'inspection-photos',
    'inspection-photos',
    FALSE,
    10485760, -- 10 MB
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp']
  ),
  (
    'inspection-videos',
    'inspection-videos',
    FALSE,
    20971520, -- 20 MB
    ARRAY['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']
  ),
  (
    'inspection-documents',
    'inspection-documents',
    FALSE,
    10485760, -- 10 MB
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'application/pdf']
  )
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Restrict direct authenticated access; backend uses service_role to issue
-- short-lived signed URLs after verifying role + check post assignment.
DROP POLICY IF EXISTS storage_evidence_select_scoped ON storage.objects;
CREATE POLICY storage_evidence_select_scoped ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id IN ('inspection-photos', 'inspection-videos', 'inspection-documents')
    AND (
      public.is_supervisor_or_admin()
      OR EXISTS (
        SELECT 1 FROM public.evidence_files ef
        WHERE ef.bucket_name = storage.objects.bucket_id
          AND ef.object_path = storage.objects.name
          AND (
            ef.uploaded_by = auth.uid()
            OR (ef.check_post_id IS NOT NULL AND public.is_assigned_to_check_post(ef.check_post_id))
          )
      )
    )
  );

DROP POLICY IF EXISTS storage_evidence_insert_authorized ON storage.objects;
CREATE POLICY storage_evidence_insert_authorized ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('inspection-photos', 'inspection-videos', 'inspection-documents')
    AND public.is_approved_user()
    AND (
      (bucket_id IN ('inspection-photos', 'inspection-videos') AND public.current_user_role() IN ('videographer', 'officer', 'admin'))
      OR (bucket_id = 'inspection-documents' AND public.current_user_role() IN ('officer', 'supervisor', 'admin'))
    )
  );
