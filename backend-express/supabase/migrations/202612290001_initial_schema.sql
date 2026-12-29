create extension if not exists pgcrypto;

create type public.app_role as enum ('admin', 'supervisor', 'officer');
create type public.inspection_result as enum ('cleared', 'document_issue', 'suspected');
create type public.incident_status as enum ('reported', 'acknowledged', 'investigating', 'closed');
create type public.checkpost_status as enum ('active', 'inactive');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  role public.app_role not null default 'officer',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.police_stations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  taluk text,
  created_at timestamptz not null default now()
);

create table public.checkposts (
  id uuid primary key default gen_random_uuid(),
  police_station_id uuid references public.police_stations(id),
  name text not null,
  code text not null unique,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  taluk text,
  status public.checkpost_status not null default 'active',
  location_source text not null default 'unverified',
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.officer_assignments (
  id uuid primary key default gen_random_uuid(),
  officer_id uuid not null references public.profiles(id),
  checkpost_id uuid not null references public.checkposts(id),
  assigned_by uuid references public.profiles(id),
  active boolean not null default true,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at >= starts_at)
);
create unique index officer_assignment_active_unique on public.officer_assignments(officer_id, checkpost_id) where active;

create table public.inspections (
  id uuid primary key default gen_random_uuid(),
  reference_number text not null unique,
  checkpost_id uuid not null references public.checkposts(id),
  officer_id uuid not null references public.profiles(id),
  vehicle_registration text not null check (vehicle_registration = upper(regexp_replace(vehicle_registration, '[^A-Z0-9]', '', 'g')) and length(vehicle_registration) between 4 and 20),
  vehicle_type text,
  result public.inspection_result not null,
  notes text,
  officer_reason text,
  latitude double precision,
  longitude double precision,
  inspected_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((latitude is null and longitude is null) or (latitude between -90 and 90 and longitude between -180 and 180))
);
create index inspections_vehicle_time_idx on public.inspections(vehicle_registration, inspected_at desc);
create index inspections_post_time_idx on public.inspections(checkpost_id, inspected_at desc);
create index inspections_result_time_idx on public.inspections(result, inspected_at desc);

create table public.inspection_persons (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections(id) on delete cascade,
  person_role text not null check (person_role in ('driver', 'passenger')),
  display_name text,
  notes text,
  created_at timestamptz not null default now()
);

create table public.document_checks (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections(id) on delete cascade,
  document_type text not null,
  status text not null check (status in ('valid', 'missing', 'expired', 'not_checked')),
  created_at timestamptz not null default now(),
  unique (inspection_id, document_type)
);

create table public.inspection_issues (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections(id) on delete cascade,
  category text not null,
  description text not null,
  created_at timestamptz not null default now()
);

create table public.seizure_items (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections(id) on delete cascade,
  category text not null,
  description text not null,
  quantity text,
  created_at timestamptz not null default now()
);

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null unique references public.inspections(id),
  checkpost_id uuid not null references public.checkposts(id),
  status public.incident_status not null default 'reported',
  assigned_officer_id uuid references public.profiles(id),
  created_by uuid not null references public.profiles(id),
  closed_by uuid references public.profiles(id),
  close_disposition text check (close_disposition is null or close_disposition in ('violation_confirmed', 'not_substantiated', 'duplicate', 'other')),
  close_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((status <> 'closed') or (closed_at is not null and closed_by is not null and close_disposition is not null and length(trim(coalesce(close_reason, ''))) >= 5))
);
create index incidents_status_time_idx on public.incidents(status, created_at desc);
create index incidents_post_status_idx on public.incidents(checkpost_id, status);

create table public.evidence_files (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections(id),
  incident_id uuid references public.incidents(id),
  uploaded_by uuid not null references public.profiles(id),
  storage_path text not null unique,
  original_name text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size > 0 and byte_size <= 20971520),
  sha256 text,
  upload_status text not null default 'pending' check (upload_status in ('pending', 'uploaded', 'failed')),
  created_at timestamptz not null default now(),
  uploaded_at timestamptz
);

create table public.incident_timeline (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  event text not null,
  description text not null,
  created_at timestamptz not null default now()
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  incident_id uuid references public.incidents(id) on delete cascade,
  checkpost_id uuid references public.checkposts(id),
  kind text not null,
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_time_idx on public.notifications(user_id, created_at desc);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id),
  action text not null,
  resource_type text not null,
  resource_id uuid,
  request_id text,
  ip_address inet,
  created_at timestamptz not null default now()
);
create index audit_logs_resource_time_idx on public.audit_logs(resource_type, resource_id, created_at desc);

create table public.idempotency_keys (
  user_id uuid not null references public.profiles(id) on delete cascade,
  key text not null check (length(key) between 8 and 128),
  request_hash text not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- Atomic inspection creation: details and the suspected-incident workflow commit together.
create or replace function public.create_inspection(
  p_user_id uuid,
  p_checkpost_id uuid,
  p_vehicle_registration text,
  p_vehicle_type text,
  p_result public.inspection_result,
  p_notes text,
  p_reason text,
  p_latitude double precision,
  p_longitude double precision,
  p_document_checks jsonb,
  p_issues jsonb,
  p_seizure_items jsonb,
  p_persons jsonb,
  p_idempotency_key text,
  p_request_hash text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_inspection public.inspections%rowtype;
  v_incident_id uuid;
  v_item jsonb;
  v_existing public.idempotency_keys%rowtype;
  v_response jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_idempotency_key, 0));
  select * into v_existing from idempotency_keys where user_id = p_user_id and key = p_idempotency_key;
  if found then
    if v_existing.request_hash <> p_request_hash then raise exception 'idempotency key conflict'; end if;
    return jsonb_build_object('replayed', true, 'data', v_existing.response_body->'data');
  end if;

  if not exists (select 1 from profiles where id = p_user_id and active) then raise exception 'inactive profile'; end if;
  if not exists (select 1 from checkposts where id = p_checkpost_id and status = 'active') then raise exception 'inactive checkpost'; end if;
  if not exists (select 1 from officer_assignments where officer_id = p_user_id and checkpost_id = p_checkpost_id and active) then
    if not exists (select 1 from profiles where id = p_user_id and role = 'admin') then raise exception 'officer assignment required'; end if;
  end if;
  if p_result = 'suspected' and length(trim(coalesce(p_reason, ''))) = 0 and jsonb_array_length(coalesce(p_issues, '[]'::jsonb)) = 0 then raise exception 'suspected result requires reason or issue'; end if;

  insert into inspections(reference_number, checkpost_id, officer_id, vehicle_registration, vehicle_type, result, notes, officer_reason, latitude, longitude)
  values ('SVM-' || to_char(now() at time zone 'utc', 'YYMMDD') || '-' || upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 8)), p_checkpost_id, p_user_id, upper(regexp_replace(p_vehicle_registration, '[^A-Za-z0-9]', '', 'g')), p_vehicle_type, p_result, p_notes, p_reason, p_latitude, p_longitude)
  returning * into v_inspection;

  for v_item in select value from jsonb_array_elements(coalesce(p_document_checks, '[]'::jsonb)) loop
    insert into document_checks(inspection_id, document_type, status) values (v_inspection.id, v_item->>'documentType', v_item->>'status');
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_issues, '[]'::jsonb)) loop
    insert into inspection_issues(inspection_id, category, description) values (v_inspection.id, v_item->>'category', v_item->>'description');
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_seizure_items, '[]'::jsonb)) loop
    insert into seizure_items(inspection_id, category, description, quantity) values (v_inspection.id, v_item->>'category', v_item->>'description', v_item->>'quantity');
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_persons, '[]'::jsonb)) loop
    insert into inspection_persons(inspection_id, person_role, display_name, notes) values (v_inspection.id, v_item->>'role', v_item->>'displayName', v_item->>'notes');
  end loop;

  if p_result = 'suspected' then
    insert into incidents(inspection_id, checkpost_id, created_by) values (v_inspection.id, p_checkpost_id, p_user_id) returning id into v_incident_id;
    insert into incident_timeline(incident_id, actor_id, event, description) values (v_incident_id, p_user_id, 'reported', 'Incident created from suspected inspection; requires human review.');
    insert into notifications(user_id, incident_id, checkpost_id, kind, title, body)
      select oa.officer_id, v_incident_id, p_checkpost_id, 'incident_reported', 'New incident reported', 'A check-post incident requires review.'
      from officer_assignments oa join profiles p on p.id = oa.officer_id
      where oa.checkpost_id = p_checkpost_id and oa.active and p.active and p.role = 'supervisor';
  end if;

  insert into audit_logs(actor_id, action, resource_type, resource_id) values (p_user_id, 'inspection.created', 'inspection', v_inspection.id);
  v_response := jsonb_build_object('id', v_inspection.id, 'referenceNumber', v_inspection.reference_number, 'checkpostId', v_inspection.checkpost_id, 'result', v_inspection.result, 'inspectedAt', v_inspection.inspected_at, 'incidentId', v_incident_id);
  insert into idempotency_keys(user_id, key, request_hash, response_body) values (p_user_id, p_idempotency_key, p_request_hash, jsonb_build_object('data', v_response));
  return jsonb_build_object('replayed', false, 'data', v_response);
end;
$$;

-- Browser clients cannot access tables directly in the MVP; the server validates identity and
-- permissions before using its private service-role connection. RLS remains enabled as defense in depth.
do $$ declare t text; begin
  foreach t in array array['profiles','police_stations','checkposts','officer_assignments','inspections','inspection_persons','document_checks','inspection_issues','seizure_items','incidents','evidence_files','incident_timeline','notifications','audit_logs','idempotency_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (false) with check (false)', t || '_deny_direct_access', t);
  end loop;
end $$;

revoke all on function public.create_inspection(uuid, uuid, text, text, public.inspection_result, text, text, double precision, double precision, jsonb, jsonb, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.create_inspection(uuid, uuid, text, text, public.inspection_result, text, text, double precision, double precision, jsonb, jsonb, jsonb, jsonb, text, text) to service_role;
