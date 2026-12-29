-- ============================================================================
-- Migration: 005_core_six_tables_alignment.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:   Non-destructively ensure all 6 essential team schema tables exist
--            in `public` with exact requested columns, relationships, indexes,
--            and RLS policies — WITHOUT deleting or modifying existing tables
--            or data:
--              1. profiles (adds employee_id if missing)
--              2. check_posts (adds code, location, is_active if missing)
--              3. check_post_officers
--              4. inspections (already complete)
--              5. violations
--              6. evidence
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Non-destructive column additions on profiles & check_posts
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS employee_id TEXT UNIQUE;

ALTER TABLE public.check_posts
  ADD COLUMN IF NOT EXISTS code TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS location TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE public.check_posts
SET
  code = COALESCE(code, 'SHV-' || upper(replace(id, '-', ''))),
  location = COALESCE(location, police_station),
  is_active = (status = 'active')
WHERE code IS NULL OR location IS NULL;

-- ----------------------------------------------------------------------------
-- 2. check_post_officers (officer <-> check post duty assignments)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.check_post_officers (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  officer_profile_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  check_post_id       TEXT NOT NULL REFERENCES public.check_posts(id) ON DELETE CASCADE,
  assigned_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  duty_start          TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  duty_end            TIMESTAMPTZ,
  assignment_status   TEXT NOT NULL DEFAULT 'active'
                      CHECK (assignment_status IN ('scheduled', 'active', 'completed', 'cancelled')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_cpo_duty_window CHECK (duty_end IS NULL OR duty_end > duty_start)
);

CREATE INDEX IF NOT EXISTS idx_cpo_officer_status
  ON public.check_post_officers(officer_profile_id, assignment_status);
CREATE INDEX IF NOT EXISTS idx_cpo_check_post_status
  ON public.check_post_officers(check_post_id, assignment_status);
CREATE INDEX IF NOT EXISTS idx_cpo_assigned_by
  ON public.check_post_officers(assigned_by);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cpo_updated_at') THEN
    CREATE TRIGGER trg_cpo_updated_at
      BEFORE UPDATE ON public.check_post_officers
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. violations (violation records linked to inspections)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.violations (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id        TEXT NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  violation_category   public.incident_category NOT NULL,
  description          TEXT NOT NULL,
  assigned_officer_id  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status               public.incident_status NOT NULL DEFAULT 'reported',
  supervisory_remarks  TEXT,
  closure_reason       TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_violations_inspection_id
  ON public.violations(inspection_id);
CREATE INDEX IF NOT EXISTS idx_violations_assigned_officer
  ON public.violations(assigned_officer_id);
CREATE INDEX IF NOT EXISTS idx_violations_status
  ON public.violations(status);
CREATE INDEX IF NOT EXISTS idx_violations_category
  ON public.violations(violation_category);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_violations_updated_at') THEN
    CREATE TRIGGER trg_violations_updated_at
      BEFORE UPDATE ON public.violations
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. evidence (evidence metadata linked to inspections & optional violations)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.evidence (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id      TEXT NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  violation_id       UUID REFERENCES public.violations(id) ON DELETE SET NULL,
  uploaded_by        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  file_name          TEXT NOT NULL,
  file_type          TEXT NOT NULL,
  file_size          BIGINT NOT NULL CHECK (file_size > 0),
  duration_sec       NUMERIC(6, 2),
  storage_bucket     TEXT NOT NULL
                     CHECK (storage_bucket IN ('inspection-photos', 'inspection-videos', 'inspection-documents')),
  storage_file_path  TEXT NOT NULL UNIQUE,
  sha256_checksum    TEXT,
  uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_evidence_bucket_limits CHECK (
    (storage_bucket IN ('inspection-photos', 'inspection-documents') AND file_size <= 10485760)
    OR (storage_bucket = 'inspection-videos' AND file_size <= 20971520)
  ),
  CONSTRAINT chk_evidence_video_dur CHECK (
    storage_bucket <> 'inspection-videos' OR duration_sec IS NULL OR (duration_sec > 0 AND duration_sec <= 15)
  )
);

CREATE INDEX IF NOT EXISTS idx_evidence_inspection_id
  ON public.evidence(inspection_id);
CREATE INDEX IF NOT EXISTS idx_evidence_violation_id
  ON public.evidence(violation_id);
CREATE INDEX IF NOT EXISTS idx_evidence_uploaded_by
  ON public.evidence(uploaded_by);
CREATE INDEX IF NOT EXISTS idx_evidence_bucket
  ON public.evidence(storage_bucket);

-- ----------------------------------------------------------------------------
-- 5. Enable RLS & Secure Policies (using (select auth.uid()) for performance)
-- ----------------------------------------------------------------------------
ALTER TABLE public.check_post_officers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.violations          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence            ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  -- check_post_officers
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='check_post_officers' AND policyname='cpo_select_scoped') THEN
    CREATE POLICY cpo_select_scoped ON public.check_post_officers FOR SELECT TO authenticated
      USING (officer_profile_id = (select auth.uid()) OR public.is_supervisor_or_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='check_post_officers' AND policyname='cpo_insert_admin') THEN
    CREATE POLICY cpo_insert_admin ON public.check_post_officers FOR INSERT TO authenticated
      WITH CHECK (public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='check_post_officers' AND policyname='cpo_update_admin') THEN
    CREATE POLICY cpo_update_admin ON public.check_post_officers FOR UPDATE TO authenticated
      USING (public.is_admin()) WITH CHECK (public.is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='check_post_officers' AND policyname='cpo_delete_admin') THEN
    CREATE POLICY cpo_delete_admin ON public.check_post_officers FOR DELETE TO authenticated
      USING (public.is_admin());
  END IF;

  -- violations
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='violations' AND policyname='violations_select_scoped') THEN
    CREATE POLICY violations_select_scoped ON public.violations FOR SELECT TO authenticated
      USING (
        public.is_supervisor_or_admin()
        OR assigned_officer_id = (select auth.uid())
        OR EXISTS (
          SELECT 1 FROM public.inspections i
          WHERE i.id = inspection_id
            AND public.current_user_role() = 'officer'
            AND (
              public.is_assigned_to_check_post(i.check_post_id)
              OR EXISTS (
                SELECT 1 FROM public.check_post_officers cpo
                WHERE cpo.officer_profile_id = (select auth.uid())
                  AND cpo.check_post_id = i.check_post_id
                  AND cpo.assignment_status = 'active'
                  AND (cpo.duty_end IS NULL OR cpo.duty_end > timezone('utc', now()))
              )
            )
        )
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='violations' AND policyname='violations_insert_authorized') THEN
    CREATE POLICY violations_insert_authorized ON public.violations FOR INSERT TO authenticated
      WITH CHECK (
        public.is_supervisor_or_admin()
        OR EXISTS (
          SELECT 1 FROM public.inspections i
          WHERE i.id = inspection_id
            AND public.current_user_role() = 'officer'
            AND (
              public.is_assigned_to_check_post(i.check_post_id)
              OR EXISTS (
                SELECT 1 FROM public.check_post_officers cpo
                WHERE cpo.officer_profile_id = (select auth.uid())
                  AND cpo.check_post_id = i.check_post_id
                  AND cpo.assignment_status = 'active'
                  AND (cpo.duty_end IS NULL OR cpo.duty_end > timezone('utc', now()))
              )
            )
        )
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='violations' AND policyname='violations_update_supervisor') THEN
    CREATE POLICY violations_update_supervisor ON public.violations FOR UPDATE TO authenticated
      USING (public.is_supervisor_or_admin()) WITH CHECK (public.is_supervisor_or_admin());
  END IF;

  -- evidence
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='evidence' AND policyname='evidence_select_scoped') THEN
    CREATE POLICY evidence_select_scoped ON public.evidence FOR SELECT TO authenticated
      USING (
        public.is_supervisor_or_admin()
        OR uploaded_by = (select auth.uid())
        OR EXISTS (
          SELECT 1 FROM public.inspections i
          WHERE i.id = inspection_id
            AND (
              public.is_assigned_to_check_post(i.check_post_id)
              OR EXISTS (
                SELECT 1 FROM public.check_post_officers cpo
                WHERE cpo.officer_profile_id = (select auth.uid())
                  AND cpo.check_post_id = i.check_post_id
                  AND cpo.assignment_status = 'active'
                  AND (cpo.duty_end IS NULL OR cpo.duty_end > timezone('utc', now()))
              )
            )
        )
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='evidence' AND policyname='evidence_insert_authorized') THEN
    CREATE POLICY evidence_insert_authorized ON public.evidence FOR INSERT TO authenticated
      WITH CHECK (
        public.is_approved_user()
        AND uploaded_by = (select auth.uid())
        AND (
          public.is_admin()
          OR (storage_bucket IN ('inspection-photos', 'inspection-videos') AND public.current_user_role() IN ('videographer', 'officer'))
          OR (storage_bucket = 'inspection-documents' AND public.current_user_role() IN ('officer', 'supervisor'))
        )
      );
  END IF;
END $$;
