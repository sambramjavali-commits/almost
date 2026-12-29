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
