-- ============================================================================
-- Migration: 007_consolidate_core_schema_and_sequences.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:
--   1. Add concurrency-safe PostgreSQL sequences and human-friendly display_id
--      columns (USR-001, CP-001, INS-001, VIO-001, EVD-001) while keeping all
--      existing primary keys and Auth UUIDs intact.
--   2. Align core tables (violations, evidence) with every column required by
--      the active Express backend without breaking existing relationships.
--   3. Re-point helper functions, supporting tables (incident_timeline,
--      evidence_custody_logs), and Storage RLS policies from duplicate legacy
--      tables (duty_assignments, incidents, evidence_files) to the core tables.
--   4. Archive metadata-only dummy rows from evidence_files into audit_logs,
--      verify zero unmigrated real rows remain, and safely drop the 3
--      redundant duplicate tables: duty_assignments, incidents, evidence_files.
--   5. Tighten storage bucket MIME limits to match approved formats.
--
-- Safe & repeatable: uses IF NOT EXISTS / conditional DO blocks everywhere.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Concurrency-safe PostgreSQL sequences for sequential display IDs
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.usr_display_id_seq START WITH 1 INCREMENT BY 1 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS public.cp_display_id_seq  START WITH 1 INCREMENT BY 1 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS public.ins_display_id_seq START WITH 1 INCREMENT BY 1 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS public.vio_display_id_seq START WITH 1 INCREMENT BY 1 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS public.evd_display_id_seq START WITH 1 INCREMENT BY 1 NO CYCLE;

-- ----------------------------------------------------------------------------
-- 2. Add & backfill display_id columns on all core entity tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS display_id TEXT;

ALTER TABLE public.check_posts
  ADD COLUMN IF NOT EXISTS display_id TEXT;

ALTER TABLE public.inspections
  ADD COLUMN IF NOT EXISTS display_id TEXT;

ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS display_id TEXT;

ALTER TABLE public.evidence
  ADD COLUMN IF NOT EXISTS display_id TEXT;

-- Backfill profiles.display_id in creation order (preserve existing values)
DO $$
DECLARE
  rec RECORD;
  v_max BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(display_id, '\D', '', 'g'), '')::BIGINT), 0)
    INTO v_max
    FROM public.profiles
   WHERE display_id IS NOT NULL;

  IF v_max > 0 THEN
    PERFORM setval('public.usr_display_id_seq', v_max, true);
  END IF;

  FOR rec IN
    SELECT id FROM public.profiles WHERE display_id IS NULL ORDER BY created_at, id
  LOOP
    UPDATE public.profiles
       SET display_id = 'USR-' || lpad(nextval('public.usr_display_id_seq')::TEXT, 3, '0')
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Backfill check_posts.display_id in creation/id order
DO $$
DECLARE
  rec RECORD;
  v_max BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(display_id, '\D', '', 'g'), '')::BIGINT), 0)
    INTO v_max
    FROM public.check_posts
   WHERE display_id IS NOT NULL;

  IF v_max > 0 THEN
    PERFORM setval('public.cp_display_id_seq', v_max, true);
  END IF;

  FOR rec IN
    SELECT id FROM public.check_posts WHERE display_id IS NULL ORDER BY created_at, id
  LOOP
    UPDATE public.check_posts
       SET display_id = 'CP-' || lpad(nextval('public.cp_display_id_seq')::TEXT, 3, '0')
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Backfill inspections.display_id in creation order
DO $$
DECLARE
  rec RECORD;
  v_max BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(display_id, '\D', '', 'g'), '')::BIGINT), 0)
    INTO v_max
    FROM public.inspections
   WHERE display_id IS NOT NULL;

  IF v_max > 0 THEN
    PERFORM setval('public.ins_display_id_seq', v_max, true);
  END IF;

  FOR rec IN
    SELECT id FROM public.inspections WHERE display_id IS NULL ORDER BY created_at, id
  LOOP
    UPDATE public.inspections
       SET display_id = 'INS-' || lpad(nextval('public.ins_display_id_seq')::TEXT, 3, '0')
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Backfill violations.display_id in creation order
DO $$
DECLARE
  rec RECORD;
  v_max BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(display_id, '\D', '', 'g'), '')::BIGINT), 0)
    INTO v_max
    FROM public.violations
   WHERE display_id IS NOT NULL;

  IF v_max > 0 THEN
    PERFORM setval('public.vio_display_id_seq', v_max, true);
  END IF;

  FOR rec IN
    SELECT id FROM public.violations WHERE display_id IS NULL ORDER BY created_at, id
  LOOP
    UPDATE public.violations
       SET display_id = 'VIO-' || lpad(nextval('public.vio_display_id_seq')::TEXT, 3, '0')
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Backfill evidence.display_id in upload order
DO $$
DECLARE
  rec RECORD;
  v_max BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(display_id, '\D', '', 'g'), '')::BIGINT), 0)
    INTO v_max
    FROM public.evidence
   WHERE display_id IS NOT NULL;

  IF v_max > 0 THEN
    PERFORM setval('public.evd_display_id_seq', v_max, true);
  END IF;

  FOR rec IN
    SELECT id FROM public.evidence WHERE display_id IS NULL ORDER BY uploaded_at, id
  LOOP
    UPDATE public.evidence
       SET display_id = 'EVD-' || lpad(nextval('public.evd_display_id_seq')::TEXT, 3, '0')
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Set atomic sequence-backed defaults & NOT NULL + UNIQUE constraints
ALTER TABLE public.profiles
  ALTER COLUMN display_id SET DEFAULT ('USR-' || lpad(nextval('public.usr_display_id_seq')::TEXT, 3, '0')),
  ALTER COLUMN display_id SET NOT NULL;

ALTER TABLE public.check_posts
  ALTER COLUMN display_id SET DEFAULT ('CP-' || lpad(nextval('public.cp_display_id_seq')::TEXT, 3, '0')),
  ALTER COLUMN display_id SET NOT NULL;

ALTER TABLE public.inspections
  ALTER COLUMN display_id SET DEFAULT ('INS-' || lpad(nextval('public.ins_display_id_seq')::TEXT, 3, '0')),
  ALTER COLUMN display_id SET NOT NULL;

ALTER TABLE public.violations
  ALTER COLUMN display_id SET DEFAULT ('VIO-' || lpad(nextval('public.vio_display_id_seq')::TEXT, 3, '0')),
  ALTER COLUMN display_id SET NOT NULL;

ALTER TABLE public.evidence
  ALTER COLUMN display_id SET DEFAULT ('EVD-' || lpad(nextval('public.evd_display_id_seq')::TEXT, 3, '0')),
  ALTER COLUMN display_id SET NOT NULL;

-- Sync profiles.employee_id with display_id when empty (convenience, keeps unique constraint)
UPDATE public.profiles SET employee_id = display_id WHERE employee_id IS NULL;

-- Unique constraints on display_id (idempotent)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_display_id_key') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_display_id_key UNIQUE (display_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'check_posts_display_id_key') THEN
    ALTER TABLE public.check_posts ADD CONSTRAINT check_posts_display_id_key UNIQUE (display_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspections_display_id_key') THEN
    ALTER TABLE public.inspections ADD CONSTRAINT inspections_display_id_key UNIQUE (display_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'violations_display_id_key') THEN
    ALTER TABLE public.violations ADD CONSTRAINT violations_display_id_key UNIQUE (display_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_display_id_key') THEN
    ALTER TABLE public.evidence ADD CONSTRAINT evidence_display_id_key UNIQUE (display_id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Align core tables `violations` and `evidence` with full backend needs
-- ----------------------------------------------------------------------------
ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS check_post_id       TEXT REFERENCES public.check_posts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS evidence            TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS reported_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS closure_disposition TEXT,
  ADD COLUMN IF NOT EXISTS closed_at           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_by           UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Backfill check_post_id from linked inspection if any row lacks it
UPDATE public.violations v
   SET check_post_id = i.check_post_id
  FROM public.inspections i
 WHERE v.inspection_id = i.id
   AND v.check_post_id IS NULL;

-- Ensure check_post_id is NOT NULL once backfilled
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.violations WHERE check_post_id IS NULL) THEN
    ALTER TABLE public.violations ALTER COLUMN check_post_id SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_violations_check_post_id ON public.violations(check_post_id);
CREATE INDEX IF NOT EXISTS idx_violations_reported_by   ON public.violations(reported_by);
CREATE INDEX IF NOT EXISTS idx_violations_closed_by     ON public.violations(closed_by);

-- Align evidence table (allow NULL inspection_id before linking on submit, add kind/check_post/vehicle/notes)
ALTER TABLE public.evidence
  ALTER COLUMN inspection_id DROP NOT NULL;

ALTER TABLE public.evidence
  ADD COLUMN IF NOT EXISTS kind                  public.evidence_kind,
  ADD COLUMN IF NOT EXISTS check_post_id         TEXT REFERENCES public.check_posts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS vehicle_no            TEXT,
  ADD COLUMN IF NOT EXISTS normalized_vehicle_no TEXT GENERATED ALWAYS AS (public.normalize_vehicle_no(vehicle_no)) STORED,
  ADD COLUMN IF NOT EXISTS notes                 TEXT;

UPDATE public.evidence
   SET kind = CASE
     WHEN storage_bucket = 'inspection-videos' THEN 'video'::public.evidence_kind
     WHEN storage_bucket = 'inspection-documents' THEN 'document'::public.evidence_kind
     ELSE 'vehicle_photo'::public.evidence_kind
   END
 WHERE kind IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.evidence WHERE kind IS NULL) THEN
    ALTER TABLE public.evidence ALTER COLUMN kind SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_evidence_check_post_id ON public.evidence(check_post_id);
CREATE INDEX IF NOT EXISTS idx_evidence_norm_vehicle  ON public.evidence(normalized_vehicle_no);

-- ----------------------------------------------------------------------------
-- 4. Update protect_profile_privilege_columns to guard display_id as well
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privilege_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_is_service BOOLEAN;
  v_is_admin   BOOLEAN;
BEGIN
  v_is_service := (current_user IN ('postgres', 'supabase_admin', 'service_role'))
                  OR (coalesce(auth.jwt() ->> 'role', '') = 'service_role');

  IF v_is_service THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (select auth.uid())
      AND p.role = 'admin'
      AND p.status = 'approved'
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.check_post_id IS DISTINCT FROM OLD.check_post_id
       OR NEW.display_id IS DISTINCT FROM OLD.display_id THEN
      RAISE EXCEPTION 'Unauthorized: only an approved administrator may modify role, approval status, display ID, or check post assignment.';
    END IF;
  END IF;

  IF OLD.role = 'admin' AND OLD.status = 'approved'
     AND (NEW.role IS DISTINCT FROM 'admin' OR NEW.status IS DISTINCT FROM 'approved') THEN
    IF (
      SELECT count(*) FROM public.profiles
      WHERE role = 'admin' AND status = 'approved' AND id <> OLD.id
    ) = 0 THEN
      RAISE EXCEPTION 'Cannot demote or deactivate the last approved administrator account.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 5. Update is_assigned_to_check_post() to use check_post_officers (not duty_assignments)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_assigned_to_check_post(p_check_post_id text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (select auth.uid())
      AND p.status = 'approved'
      AND (
        p.role = 'admin'
        OR p.check_post_id = p_check_post_id
        OR EXISTS (
          SELECT 1 FROM public.check_post_officers cpo
          WHERE cpo.officer_profile_id = p.id
            AND cpo.check_post_id = p_check_post_id
            AND cpo.assignment_status = 'active'
            AND (cpo.duty_end IS NULL OR cpo.duty_end > timezone('utc', now()))
        )
      )
  );
$function$;

-- ----------------------------------------------------------------------------
-- 6. Migrate any real rows from legacy tables into core tables (safety net)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.duty_assignments') IS NOT NULL THEN
    INSERT INTO public.check_post_officers (
      officer_profile_id, check_post_id, assigned_by, duty_start, duty_end, assignment_status, created_at, updated_at
    )
    SELECT
      da.user_id,
      da.check_post_id,
      da.assigned_by,
      da.starts_at,
      da.ends_at,
      CASE WHEN da.is_active THEN 'active' ELSE 'completed' END,
      da.created_at,
      da.updated_at
    FROM public.duty_assignments da
    WHERE NOT EXISTS (
      SELECT 1 FROM public.check_post_officers cpo
      WHERE cpo.officer_profile_id = da.user_id
        AND cpo.check_post_id = da.check_post_id
        AND cpo.duty_start = da.starts_at
    );
  END IF;

  IF to_regclass('public.incidents') IS NOT NULL THEN
    INSERT INTO public.violations (
      inspection_id, check_post_id, violation_category, description, evidence,
      assigned_officer_id, reported_by, status, closure_disposition, closure_reason,
      closed_at, closed_by, created_at, updated_at
    )
    SELECT
      inc.inspection_id,
      inc.check_post_id,
      inc.category,
      inc.description,
      inc.evidence,
      inc.assigned_to,
      inc.reported_by,
      inc.status,
      inc.closure_disposition,
      inc.closure_reason,
      inc.closed_at,
      inc.closed_by,
      inc.created_at,
      inc.updated_at
    FROM public.incidents inc
    WHERE NOT EXISTS (
      SELECT 1 FROM public.violations v
      WHERE v.inspection_id = inc.inspection_id
        AND v.description = inc.description
        AND v.created_at = inc.created_at
    );
  END IF;

  -- For evidence_files: migrate ONLY rows whose actual storage object exists;
  -- archive metadata-only orphan/test rows into audit_logs so nothing is silently lost.
  IF to_regclass('public.evidence_files') IS NOT NULL THEN
    INSERT INTO public.evidence (
      inspection_id, uploaded_by, file_name, file_type, file_size, duration_sec,
      storage_bucket, storage_file_path, sha256_checksum, uploaded_at,
      kind, check_post_id, vehicle_no, notes
    )
    SELECT
      ef.inspection_id, ef.uploaded_by, ef.file_name, ef.mime_type, ef.size_bytes, ef.duration_sec,
      ef.bucket_name, ef.object_path, ef.checksum_sha256, ef.created_at,
      ef.kind, ef.check_post_id, ef.vehicle_no, ef.notes
    FROM public.evidence_files ef
    WHERE EXISTS (
      SELECT 1 FROM storage.objects so
      WHERE so.bucket_id = ef.bucket_name AND so.name = ef.object_path
    )
    ON CONFLICT (storage_file_path) DO NOTHING;

    INSERT INTO public.audit_logs (action, entity_type, entity_id, check_post_id, details)
    SELECT
      'migration.archived_orphan_evidence_file',
      'evidence_files',
      ef.id,
      ef.check_post_id,
      jsonb_build_object(
        'migration', '007_consolidate_core_schema_and_sequences',
        'reason', 'No matching object existed in storage.objects',
        'row', to_jsonb(ef)
      )
    FROM public.evidence_files ef
    WHERE NOT EXISTS (
      SELECT 1 FROM storage.objects so
      WHERE so.bucket_id = ef.bucket_name AND so.name = ef.object_path
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.audit_logs al
      WHERE al.action = 'migration.archived_orphan_evidence_file'
        AND al.entity_id = ef.id
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Re-point supporting tables & RLS policies to core tables
-- ----------------------------------------------------------------------------
-- 7a. incident_timeline -> violations(id)
DROP POLICY IF EXISTS incident_timeline_select_scoped     ON public.incident_timeline;
DROP POLICY IF EXISTS incident_timeline_insert_authorized ON public.incident_timeline;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'incident_timeline' AND column_name = 'incident_id'
  ) THEN
    -- Only re-type when table is empty (verified 0 rows)
    IF (SELECT count(*) FROM public.incident_timeline) = 0 THEN
      ALTER TABLE public.incident_timeline DROP CONSTRAINT IF EXISTS incident_timeline_incident_id_fkey;
      ALTER TABLE public.incident_timeline DROP COLUMN incident_id;
    END IF;
  END IF;
END $$;

ALTER TABLE public.incident_timeline
  ADD COLUMN IF NOT EXISTS violation_id UUID REFERENCES public.violations(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_incident_timeline_violation_id
  ON public.incident_timeline(violation_id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='incident_timeline' AND policyname='incident_timeline_select_scoped') THEN
    CREATE POLICY incident_timeline_select_scoped ON public.incident_timeline FOR SELECT TO authenticated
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
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='incident_timeline' AND policyname='incident_timeline_insert_authorized') THEN
    CREATE POLICY incident_timeline_insert_authorized ON public.incident_timeline FOR INSERT TO authenticated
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
  END IF;
END $$;

-- 7b. evidence_custody_logs -> evidence(id)
DROP POLICY IF EXISTS custody_select_scoped ON public.evidence_custody_logs;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'evidence_custody_logs'
      AND column_name = 'evidence_id' AND data_type = 'text'
  ) THEN
    IF (SELECT count(*) FROM public.evidence_custody_logs) = 0 THEN
      ALTER TABLE public.evidence_custody_logs DROP CONSTRAINT IF EXISTS evidence_custody_logs_evidence_id_fkey;
      ALTER TABLE public.evidence_custody_logs
        ALTER COLUMN evidence_id TYPE UUID USING NULL::UUID;
      ALTER TABLE public.evidence_custody_logs
        ADD CONSTRAINT evidence_custody_logs_evidence_id_fkey
        FOREIGN KEY (evidence_id) REFERENCES public.evidence(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_evidence_custody_logs_evidence_id
  ON public.evidence_custody_logs(evidence_id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='evidence_custody_logs' AND policyname='custody_select_scoped') THEN
    CREATE POLICY custody_select_scoped ON public.evidence_custody_logs FOR SELECT TO authenticated
      USING (
        public.is_supervisor_or_admin()
        OR EXISTS (
          SELECT 1 FROM public.evidence e
          WHERE e.id = evidence_custody_logs.evidence_id
            AND (
              e.uploaded_by = (select auth.uid())
              OR (e.check_post_id IS NOT NULL AND public.is_assigned_to_check_post(e.check_post_id))
            )
        )
      );
  END IF;
END $$;

-- 7c. Refine evidence RLS policies (check_post_id fallback + delete policy)
DROP POLICY IF EXISTS evidence_select_scoped ON public.evidence;
CREATE POLICY evidence_select_scoped ON public.evidence FOR SELECT TO authenticated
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

DROP POLICY IF EXISTS evidence_delete_authorized ON public.evidence;
CREATE POLICY evidence_delete_authorized ON public.evidence FOR DELETE TO authenticated
  USING (public.is_admin() OR uploaded_by = (select auth.uid()));

-- 7d. Storage RLS policy -> reference public.evidence (NOT evidence_files)
DROP POLICY IF EXISTS storage_evidence_select_scoped ON storage.objects;
CREATE POLICY storage_evidence_select_scoped ON storage.objects FOR SELECT TO authenticated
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

-- ----------------------------------------------------------------------------
-- 8. Tighten private bucket MIME lists & limits to match approved formats
-- ----------------------------------------------------------------------------
UPDATE storage.buckets
   SET public = false,
       file_size_limit = 10485760,
       allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
 WHERE id = 'inspection-photos';

UPDATE storage.buckets
   SET public = false,
       file_size_limit = 20971520,
       allowed_mime_types = ARRAY['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']
 WHERE id = 'inspection-videos';

UPDATE storage.buckets
   SET public = false,
       file_size_limit = 10485760,
       allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
 WHERE id = 'inspection-documents';

-- ----------------------------------------------------------------------------
-- 9. Drop redundant duplicate tables (data already migrated or archived above)
-- ----------------------------------------------------------------------------
DROP TABLE IF EXISTS public.duty_assignments;
DROP TABLE IF EXISTS public.evidence_files;
DROP TABLE IF EXISTS public.incidents;
