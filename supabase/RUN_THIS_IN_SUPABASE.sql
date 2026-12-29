-- ============================================================================
-- Migration: 001_initial_database.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Target:    Supabase PostgreSQL (PostgreSQL 15+)
-- Notes:
--   1. Idempotent & non-destructive: uses IF NOT EXISTS and DO $$ guards so
--      existing tables and data are NEVER dropped or overwritten.
--   2. Reconcile against your original 001_initial_database.sql if provided
--      before running on a production Supabase database.
--   3. All sample/seed records use fictional demonstration data only.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Enum Types (idempotent creation)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    CREATE TYPE public.user_role AS ENUM ('videographer', 'officer', 'supervisor', 'admin');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_status') THEN
    CREATE TYPE public.account_status AS ENUM ('pending', 'approved', 'rejected', 'suspended');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'check_post_status') THEN
    CREATE TYPE public.check_post_status AS ENUM ('active', 'inactive');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'check_post_category') THEN
    CREATE TYPE public.check_post_category AS ENUM (
      'Static Surveillance',
      'Highway',
      'Inter-District',
      'Border',
      'Town Entry'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'document_type') THEN
    CREATE TYPE public.document_type AS ENUM ('licence', 'rc', 'insurance', 'other');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'document_status') THEN
    CREATE TYPE public.document_status AS ENUM ('verified', 'missing', 'expired', 'mismatch');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vehicle_type') THEN
    CREATE TYPE public.vehicle_type AS ENUM (
      'Car',
      'SUV',
      'Two-Wheeler',
      'Auto-Rickshaw',
      'Goods Carrier',
      'Truck',
      'Bus',
      'Other'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'inspection_result') THEN
    CREATE TYPE public.inspection_result AS ENUM ('cleared', 'document_issue', 'suspected');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'incident_category') THEN
    CREATE TYPE public.incident_category AS ENUM ('cash', 'liquor', 'drugs', 'weapons', 'other');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'incident_status') THEN
    CREATE TYPE public.incident_status AS ENUM ('reported', 'acknowledged', 'investigating', 'closed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'evidence_kind') THEN
    CREATE TYPE public.evidence_kind AS ENUM ('document', 'vehicle_photo', 'video');
  END IF;
END $$;

-- Ensure enum includes 'videographer' if an older DB already created user_role
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'videographer';
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Utility Functions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := timezone('utc', now());
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_vehicle_no(p_vehicle_no TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT regexp_replace(upper(coalesce(p_vehicle_no, '')), '[\s\-]+', '', 'g');
$$;

-- ----------------------------------------------------------------------------
-- 3. Check Posts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.check_posts (
  id              TEXT PRIMARY KEY DEFAULT ('cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  name            TEXT NOT NULL,
  lat             DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng             DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  police_station  TEXT NOT NULL,
  category        public.check_post_category NOT NULL DEFAULT 'Static Surveillance',
  status          public.check_post_status NOT NULL DEFAULT 'active',
  description     TEXT,
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_check_posts_status ON public.check_posts(status);
CREATE INDEX IF NOT EXISTS idx_check_posts_category ON public.check_posts(category);

DROP TRIGGER IF EXISTS trg_check_posts_updated_at ON public.check_posts;
CREATE TRIGGER trg_check_posts_updated_at
  BEFORE UPDATE ON public.check_posts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. User Profiles (linked to Supabase auth.users)
--    New registrations always start as status = 'pending' and role = NULL
--    (or lowest-privilege unassigned pending role) until an admin approves.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id              UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email           TEXT UNIQUE,
  full_name       TEXT NOT NULL DEFAULT '',
  role            public.user_role,
  requested_role  public.user_role,
  status          public.account_status NOT NULL DEFAULT 'pending',
  check_post_id   TEXT REFERENCES public.check_posts(id) ON DELETE SET NULL,
  badge_no        TEXT,
  phone           TEXT,
  rejection_reason TEXT,
  approved_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_status ON public.profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_check_post_id ON public.profiles(check_post_id);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Auto-create pending profile whenever a user registers in auth.users.
-- SECURITY: Never trust role/status passed in raw_user_meta_data!
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  v_name := coalesce(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'name'), ''),
    split_part(coalesce(NEW.email, ''), '@', 1),
    'New User'
  );

  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    role,
    status,
    badge_no,
    phone
  )
  VALUES (
    NEW.id,
    NEW.email,
    v_name,
    NULL,             -- Role must be explicitly assigned by an Administrator
    'pending',        -- Account remains pending until Administrator approves
    NULLIF(trim(NEW.raw_user_meta_data ->> 'badge_no'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'phone'), '')
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Prevent non-admin/non-service users from elevating role or approving themselves
CREATE OR REPLACE FUNCTION public.protect_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.status = 'approved'
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.check_post_id IS DISTINCT FROM OLD.check_post_id THEN
      RAISE EXCEPTION 'Unauthorized: only an approved administrator may modify role, approval status, or check post assignment.';
    END IF;
  END IF;

  -- Prevent removing or demoting the last approved administrator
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
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privilege_columns();

-- ----------------------------------------------------------------------------
-- 5. Duty Assignments (officer/videographer/supervisor <-> check post)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.duty_assignments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  check_post_id   TEXT NOT NULL REFERENCES public.check_posts(id) ON DELETE CASCADE,
  shift_label     TEXT DEFAULT 'General',
  starts_at       TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  ends_at         TIMESTAMPTZ,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  assigned_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_duty_window CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_duty_assignments_user_active
  ON public.duty_assignments(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_duty_assignments_post_active
  ON public.duty_assignments(check_post_id, is_active);
CREATE UNIQUE INDEX IF NOT EXISTS uq_duty_assignments_active_pair
  ON public.duty_assignments(user_id, check_post_id)
  WHERE is_active = TRUE;

DROP TRIGGER IF EXISTS trg_duty_assignments_updated_at ON public.duty_assignments;
CREATE TRIGGER trg_duty_assignments_updated_at
  BEFORE UPDATE ON public.duty_assignments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Vehicles Registry (linked by normalized registration number)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vehicles (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_no            TEXT NOT NULL,
  normalized_vehicle_no TEXT GENERATED ALWAYS AS (public.normalize_vehicle_no(vehicle_no)) STORED,
  vehicle_type          public.vehicle_type NOT NULL DEFAULT 'Car',
  make                  TEXT NOT NULL DEFAULT '',
  color                 TEXT,
  owner_name            TEXT,
  owner_phone           TEXT,
  notes                 TEXT,
  registered_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_vehicles_normalized_no
  ON public.vehicles(normalized_vehicle_no);

DROP TRIGGER IF EXISTS trg_vehicles_updated_at ON public.vehicles;
CREATE TRIGGER trg_vehicles_updated_at
  BEFORE UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. Sequential Inspection Reference Number Generator (SHV-YYYY-XXXX)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inspection_ref_counters (
  year_num  INTEGER PRIMARY KEY,
  last_seq  INTEGER NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION public.next_inspection_ref_no(p_year INTEGER DEFAULT EXTRACT(YEAR FROM timezone('utc', now()))::INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
BEGIN
  INSERT INTO public.inspection_ref_counters (year_num, last_seq)
  VALUES (p_year, 1)
  ON CONFLICT (year_num)
  DO UPDATE SET last_seq = public.inspection_ref_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN format('SHV-%s-%s', p_year, lpad(v_seq::TEXT, 4, '0'));
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Inspections & Document Checks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inspections (
  id                    TEXT PRIMARY KEY DEFAULT ('ins-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  ref_no                TEXT NOT NULL UNIQUE DEFAULT public.next_inspection_ref_no(),
  idempotency_key       TEXT UNIQUE,
  check_post_id         TEXT NOT NULL REFERENCES public.check_posts(id) ON DELETE RESTRICT,
  officer_id            UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  vehicle_id            UUID REFERENCES public.vehicles(id) ON DELETE SET NULL,
  vehicle_no            TEXT NOT NULL,
  normalized_vehicle_no TEXT GENERATED ALWAYS AS (public.normalize_vehicle_no(vehicle_no)) STORED,
  vehicle_type          public.vehicle_type NOT NULL DEFAULT 'Car',
  make                  TEXT NOT NULL DEFAULT '',
  driver                JSONB NOT NULL DEFAULT '{}'::jsonb,
  passengers            JSONB NOT NULL DEFAULT '[]'::jsonb,
  purpose               TEXT NOT NULL DEFAULT '',
  destination           TEXT NOT NULL DEFAULT '',
  cash_amount           NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (cash_amount >= 0),
  cash_purpose          TEXT,
  goods                 TEXT NOT NULL DEFAULT '',
  photos                TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  photo_ids             TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  video_id              TEXT,
  issues                TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  issue_description     TEXT,
  override_reason       TEXT,
  remarks               TEXT NOT NULL DEFAULT '',
  result                public.inspection_result NOT NULL DEFAULT 'cleared',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_inspections_check_post_created
  ON public.inspections(check_post_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inspections_officer_id
  ON public.inspections(officer_id);
CREATE INDEX IF NOT EXISTS idx_inspections_normalized_vehicle_no
  ON public.inspections(normalized_vehicle_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inspections_result
  ON public.inspections(result);
CREATE INDEX IF NOT EXISTS idx_inspections_created_at
  ON public.inspections(created_at DESC);

DROP TRIGGER IF EXISTS trg_inspections_updated_at ON public.inspections;
CREATE TRIGGER trg_inspections_updated_at
  BEFORE UPDATE ON public.inspections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.inspection_documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id   TEXT NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  doc_type        public.document_type NOT NULL,
  doc_number      TEXT NOT NULL DEFAULT '',
  expiry_date     DATE,
  status          public.document_status NOT NULL DEFAULT 'verified',
  remarks         TEXT,
  attachment_ids  TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (inspection_id, doc_type)
);

CREATE INDEX IF NOT EXISTS idx_inspection_docs_inspection_id
  ON public.inspection_documents(inspection_id);

-- ----------------------------------------------------------------------------
-- 9. Incidents & Immutable Audit Timeline
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.incidents (
  id              TEXT PRIMARY KEY DEFAULT ('inc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  inspection_id   TEXT NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  check_post_id   TEXT NOT NULL REFERENCES public.check_posts(id) ON DELETE RESTRICT,
  category        public.incident_category NOT NULL,
  description     TEXT NOT NULL,
  evidence        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status          public.incident_status NOT NULL DEFAULT 'reported',
  assigned_to     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reported_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  closure_disposition TEXT,
  closure_reason  TEXT,
  closed_at       TIMESTAMPTZ,
  closed_by       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_incidents_check_post_status
  ON public.incidents(check_post_id, status);
CREATE INDEX IF NOT EXISTS idx_incidents_inspection_id
  ON public.incidents(inspection_id);
CREATE INDEX IF NOT EXISTS idx_incidents_assigned_to
  ON public.incidents(assigned_to);
CREATE INDEX IF NOT EXISTS idx_incidents_created_at
  ON public.incidents(created_at DESC);

DROP TRIGGER IF EXISTS trg_incidents_updated_at ON public.incidents;
CREATE TRIGGER trg_incidents_updated_at
  BEFORE UPDATE ON public.incidents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.incident_timeline (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id     TEXT NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  event_time      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  user_id         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_label     TEXT,
  action          TEXT NOT NULL,
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_incident_timeline_incident_time
  ON public.incident_timeline(incident_id, event_time ASC);

-- ----------------------------------------------------------------------------
-- 10. Evidence Metadata (objects live strictly in private Storage buckets)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.evidence_files (
  id                    TEXT PRIMARY KEY, -- e.g. media-pho-..., media-vid-..., media-doc-...
  kind                  public.evidence_kind NOT NULL,
  bucket_name           TEXT NOT NULL CHECK (bucket_name IN ('inspection-photos', 'inspection-videos', 'inspection-documents')),
  object_path           TEXT NOT NULL UNIQUE,
  file_name             TEXT NOT NULL,
  mime_type             TEXT NOT NULL,
  size_bytes            BIGINT NOT NULL CHECK (size_bytes > 0),
  duration_sec          NUMERIC(6, 2),
  checksum_sha256       TEXT,
  vehicle_no            TEXT,
  normalized_vehicle_no TEXT GENERATED ALWAYS AS (public.normalize_vehicle_no(vehicle_no)) STORED,
  check_post_id         TEXT REFERENCES public.check_posts(id) ON DELETE SET NULL,
  inspection_id         TEXT REFERENCES public.inspections(id) ON DELETE SET NULL,
  incident_id           TEXT REFERENCES public.incidents(id) ON DELETE SET NULL,
  uploaded_by           UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes                 TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_evidence_size_limits CHECK (
    (kind IN ('vehicle_photo', 'document') AND size_bytes <= 10485760)
    OR (kind = 'video' AND size_bytes <= 20971520)
  ),
  CONSTRAINT chk_evidence_video_duration CHECK (
    kind <> 'video' OR duration_sec IS NULL OR (duration_sec > 0 AND duration_sec <= 15)
  )
);

CREATE INDEX IF NOT EXISTS idx_evidence_vehicle_no
  ON public.evidence_files(normalized_vehicle_no);
CREATE INDEX IF NOT EXISTS idx_evidence_inspection_id
  ON public.evidence_files(inspection_id);
CREATE INDEX IF NOT EXISTS idx_evidence_check_post_id
  ON public.evidence_files(check_post_id);
CREATE INDEX IF NOT EXISTS idx_evidence_uploaded_by
  ON public.evidence_files(uploaded_by);

-- ----------------------------------------------------------------------------
-- 11. System Audit Logs (append-only)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role      TEXT,
  action          TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  entity_id       TEXT,
  check_post_id   TEXT,
  details         JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id
  ON public.audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
  ON public.audit_logs(entity_type, entity_id);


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


-- ============================================================================
-- Migration: 003_seed_demo_data.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:   Fictional demonstration check posts and vehicles ONLY.
--            Safe to run multiple times (ON CONFLICT DO NOTHING).
--            NEVER place real police records, PII, or credentials in this file.
-- ============================================================================

INSERT INTO public.check_posts (id, name, lat, lng, police_station, category, status, description)
VALUES
  ('cp-1', 'NH-206 Bypass Check Post, Shivamogga', 13.9368, 75.5624, 'Shivamogga Rural PS', 'Highway', 'active', 'Fictional demo highway surveillance post'),
  ('cp-2', 'Paper Town Junction, Bhadravathi', 13.8489, 75.7042, 'Bhadravathi Old Town PS', 'Inter-District', 'active', 'Fictional demo inter-district post'),
  ('cp-3', 'Jog Road Entry Point, Sagara', 14.1674, 75.0298, 'Sagara Town PS', 'Highway', 'active', 'Fictional demo highway entry post'),
  ('cp-4', 'Haveri Link Road Post, Shikaripura', 14.2708, 75.3574, 'Shikaripura Town PS', 'Inter-District', 'active', 'Fictional demo link road post'),
  ('cp-5', 'Anavatti Cross Post, Soraba', 14.3792, 75.0951, 'Soraba PS', 'Border', 'active', 'Fictional demo border surveillance post'),
  ('cp-6', 'Agumbe Ghat Approach, Thirthahalli', 13.6894, 75.2442, 'Thirthahalli PS', 'Static Surveillance', 'active', 'Fictional demo ghat approach post'),
  ('cp-7', 'Kargal Bridge Post, Hosanagara', 14.0836, 74.9182, 'Hosanagara PS', 'Town Entry', 'inactive', 'Fictional demo town entry post')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.vehicles (vehicle_no, vehicle_type, make, color, owner_name, owner_phone, notes)
VALUES
  ('KA14Demo1001', 'SUV', 'Mahindra Bolero', 'White', 'Fictional Owner A', '+91-9000000001', 'Fictional demonstration vehicle'),
  ('KA14Demo2042', 'Car', 'Maruti Swift', 'Silver', 'Fictional Owner B', '+91-9000000002', 'Fictional demonstration vehicle'),
  ('KA14Demo3088', 'Goods Carrier', 'Tata Ace', 'Blue', 'Fictional Owner C', '+91-9000000003', 'Fictional demonstration vehicle')
ON CONFLICT (normalized_vehicle_no) DO NOTHING;

-- Note: To bootstrap your first Administrator account in Supabase:
--   1. Register an account via Supabase Auth / POST /api/auth/register.
--   2. Run the following SQL ONCE in the Supabase SQL Editor (replace EMAIL):
--
--      UPDATE public.profiles
--      SET role = 'admin',
--          status = 'approved',
--          approved_at = timezone('utc', now())
--      WHERE email = 'admin@example.invalid';


-- Verification summary
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;
SELECT id, public, file_size_limit FROM storage.buckets WHERE id IN ('inspection-photos','inspection-videos','inspection-documents') ORDER BY id;
