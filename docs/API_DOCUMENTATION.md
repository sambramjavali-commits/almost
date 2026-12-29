# API Documentation — Election Check Post Management System (Shivamogga)

Base URL (local development): `http://127.0.0.1:8000`  
Interactive OpenAPI / Swagger UI: `http://127.0.0.1:8000/docs`

All operational endpoints require `Authorization: Bearer <accessToken>` issued by `/api/auth/login`.

## 1. Health
- `GET /api/health` — Returns backend status, active data store mode (`supabase` or `memory`), and whether Supabase credentials are configured.

## 2. Authentication & Profiles
- `POST /api/auth/register` — Registers a new user. Always creates account with `status: "pending"` and `role: null`. Self-assignment of roles or approval is ignored/blocked.
- `POST /api/auth/login` — Authenticates email/password and returns `{ accessToken, tokenType, expiresIn, user, mode }`.
- `POST /api/auth/logout` — Records logout audit event.
- `GET /api/auth/me` — Returns authenticated user's profile and active check post assignments.
- `PATCH /api/auth/profile` — Updates own `name`, `phone`, or `badgeNo`. Rejects `role`, `status`, or `checkPostId`.

## 3. Administration (`admin` / read-only `supervisor`)
- `GET /api/admin/users` — Lists all profiles (optional `?status=pending|approved|rejected|suspended`).
- `GET /api/admin/users/pending` — Lists pending registrations (`admin` only).
- `POST /api/admin/users/{userId}/approve` — Approves pending user, assigns role (`videographer | officer | supervisor | admin`) and optional check post duty (`admin` only).
- `POST /api/admin/users/{userId}/reject` — Rejects pending account with reason (`admin` only).
- `PATCH /api/admin/users/{userId}` — Updates user role/status/check post assignment. Blocks self-demotion and removing the last approved administrator.
- `GET /api/admin/audit-logs?limit=100` — Returns append-only system audit logs.

## 4. Check Posts & Duty Assignments
- `GET /api/checkposts` — Lists all check posts (`admin`/`supervisor`) or only assigned check posts (`officer`/`videographer`).
- `GET /api/checkposts/{checkPostId}` — Retrieves single check post (enforces duty scope).
- `POST /api/checkposts` — Creates check post (`admin` only).
- `PATCH /api/checkposts/{checkPostId}` — Updates check post metadata, status, or assigned officer IDs (`admin` only).
- `GET /api/checkposts/{checkPostId}/assignments` — Lists active duty assignments.
- `POST /api/checkposts/{checkPostId}/assignments` — Assigns approved user to duty shift (`admin` only).

## 5. Vehicles
- `GET /api/vehicles?q=` — Lists or searches registered vehicles.
- `POST /api/vehicles` — Registers or updates a vehicle by normalized registration plate (`officer | supervisor | admin`).
- `GET /api/vehicles/{vehicleNo}` — Fetches vehicle record.
- `PATCH /api/vehicles/{vehicleNo}` — Updates vehicle details.
- `GET /api/vehicles/{vehicleNo}/history` — Returns vehicle inspection history, linked incidents, and uploaded evidence (scoped by duty assignment for field roles).

## 6. Inspections
- `GET /api/inspections` — Lists inspections with optional `checkPostId`, `vehicleNo`, `result` filters (duty-scoped server-side).
- `GET /api/inspections/{inspectionId}` — Fetches single inspection (duty-scoped).
- `POST /api/inspections` — Atomically submits an inspection + optional linked incident. Supports `Idempotency-Key` header. Generates unique sequential `SHV-YYYY-XXXX` reference number server-side.
- `POST /api/inspections/single` — Creates a standalone inspection without an incident.

## 7. Incidents
- `GET /api/incidents` — Lists incidents (blocked for `videographer`; duty-scoped for `officer`).
- `GET /api/incidents/{incidentId}` — Fetches incident detail and audit timeline.
- `POST /api/incidents` — Creates an incident linked to an existing inspection.
- `PATCH /api/incidents/{incidentId}` — Updates status, assigned officer, or appends supervisory timeline entry (`supervisor | admin`).

## 8. Evidence Storage (Private Buckets Only)
Enforced server-side limits:
- `vehicle_photo` -> bucket `inspection-photos`, max **10 MB**, magic-byte verified image.
- `document` -> bucket `inspection-documents`, max **10 MB**, magic-byte verified image or PDF.
- `video` -> bucket `inspection-videos`, max **20 MB**, max **15 seconds**, magic-byte & duration verified.

Endpoints:
- `POST /api/evidence/upload` — `multipart/form-data` upload with `file`, `kind`, `vehicleNo`, `checkPostId`, `inspectionId`, `durationSec`, `notes`.
- `POST /api/evidence/upload-json` — Base64 JSON alternative upload.
- `GET /api/evidence` — Lists authorized evidence records.
- `GET /api/evidence/by-vehicle/{vehicleNo}` — Lists authorized evidence linked to a registration plate.
- `GET /api/evidence/{mediaId}` — Fetches evidence metadata.
- `GET /api/evidence/{mediaId}/download` — Issues a **short-lived signed download URL** after authorization checks. Never returns public URLs.

## 9. Dashboard & Reports
- `GET /api/dashboard/stats` — District KPIs, vehicle-type breakdown, and per-checkpost summary (`supervisor | admin`).
- `GET /api/reports/{type}` — JSON report table for `checkposts | vehicles | issues | cash | incidents`.
- `GET /api/reports/{type}/export.csv` — Formula-safe UTF-8 CSV download (audited).
- `GET /api/reports/{type}/export.pdf` — Server-generated PDF download (audited).
