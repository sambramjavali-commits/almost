# Shivamogga Election Check Post Management System — Backend

Node.js / TypeScript / Express API for the PS-04 hackathon project. The frontend is being built separately; the API contract below is the integration baseline and should be reconciled with the frontend teammate's real form/store types once available.

## Current implementation

- Supabase Auth token verification and database-backed active profile/role lookup.
- Default-deny role checks for `admin`, `supervisor`, and `officer`.
- Check-post read/create/update, inspection create/search/detail/history, incident review, summary/reports, notifications, user admin, and private evidence upload/download/delete APIs.
- Atomic inspection/issue/document/person/incident writes through a PostgreSQL function.
- Retry-safe `Idempotency-Key` support for inspection creation.
- SQL constraints, foreign keys, indexes, RLS deny-by-default, and audit events.
- Fictional demo check-post seed rows, explicitly labeled as unverified demo geography.

## Requirements

- Node.js 20+
- A Supabase project with Auth and PostgreSQL
- A private Storage bucket named `evidence-private` (or set `SUPABASE_STORAGE_BUCKET`)

## Setup

1. `npm install`
2. Fill `.env` with the Supabase URL, publishable key, server-only secret key, allowed frontend origin, and port. Legacy `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` names are also accepted. Keep `.env` private.
3. Apply `supabase/migrations/202612290001_initial_schema.sql` using Supabase CLI or SQL editor.
4. Create a **private** storage bucket matching `SUPABASE_STORAGE_BUCKET`.
5. Create users through Supabase Auth, then insert their corresponding `profiles` records and active assignments. Role/account changes should be admin controlled.
6. Optionally run `supabase/seed.sql` for fictional map pins.
7. `npm run dev`

Health check: `GET http://localhost:4000/health`.

## Auth and API conventions

Authenticated API requests use `Authorization: Bearer <Supabase access token>`. JSON responses use `{ "data": ... }`; paginated responses add `{ "pagination": { "page", "limit", "total" } }`. Errors use `{ "error": { "code", "message", "details?" } }`.

### Main endpoints

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/auth/me` | all active roles | trusted server profile |
| GET | `/api/checkposts` | all active roles | current check-post registry |
| POST/PATCH | `/api/checkposts[/:id]` | admin | create/update registry |
| GET | `/api/users` | admin | user profiles |
| PATCH | `/api/users/:id` | admin | role, active, name |
| POST | `/api/inspections` | officer/admin | requires `Idempotency-Key` header |
| GET | `/api/inspections` | all active roles | filters: `page`, `limit`, `checkpostId`, `result`, `from`, `to` |
| GET | `/api/inspections/history?registration=...` | all active roles | exact normalized vehicle registration; scope depends on role |
| GET | `/api/inspections/:id` | all active roles | inspection and related records |
| GET | `/api/incidents` | admin/supervisor | filters: `page`, `limit`, `status` |
| GET | `/api/incidents/:id` | admin/supervisor | timeline included |
| PATCH | `/api/incidents/:id/assign` | admin/supervisor | body `{ "officerId": "uuid" }` |
| PATCH | `/api/incidents/:id/status` | admin/supervisor | body `{ "status": "acknowledged|investigating", "note?": "..." }` |
| POST | `/api/incidents/:id/notes` | admin/supervisor | body `{ "note": "..." }` |
| POST | `/api/incidents/:id/close` | admin/supervisor | disposition and reason required |
| POST | `/api/evidence/upload-url` | officer/admin | returns short-lived signed upload URL |
| POST | `/api/evidence/complete` | uploader/admin | confirms object, size, MIME signature, SHA-256 |
| GET | `/api/evidence/:id/download-url` | authorized user | signed URL expires in 60 seconds |
| DELETE | `/api/evidence/:id` | uploader/admin | removes private object and metadata |
| GET | `/api/dashboard/summary` | all active roles | actual persisted aggregate and map records |
| GET | `/api/reports?from=&to=` | admin/supervisor | stored inspection counts |
| GET | `/api/notifications` | all active roles | per-user notifications |

### Inspection request

```json
{
  "checkpostId": "uuid",
  "vehicleRegistration": "KA-14-AB-1234",
  "vehicleType": "car",
  "result": "cleared",
  "notes": "Optional notes",
  "reason": "Required for suspected unless an issue is supplied",
  "latitude": 13.93,
  "longitude": 75.57,
  "documentChecks": [{ "documentType": "Driving licence", "status": "valid" }],
  "issues": [{ "category": "other", "description": "Officer-reported observation" }],
  "seizureItems": [{ "category": "liquor", "description": "Fictional demo item detail", "quantity": "1 unit" }],
  "persons": [{ "role": "driver", "displayName": "Fictional demo person" }]
}
```

`result` is `cleared`, `document_issue`, or `suspected`. A suspected result creates one reported incident requiring human review. A document-only result does not create an incident. Suspected does not mean confirmed offence.

## Frontend integration note

Because no frontend source exists in this workspace yet, no UI fields, Zustand actions, auth state, mediaDb behavior, or existing API contract could be audited. Treat the request schema above as a provisional integration contract. Before wiring the app, compare these names to the actual form/store types and adjust the adapter/API intentionally. Preserve offline evidence locally until upload completion is confirmed; send the same idempotency key on retries.

## Important limitations for this hackathon build

- No operational police data or verified post coordinates are included. SQL seed pins are fictional.
- Admin provisioning is manual (Supabase Auth account plus `profiles` and assignment rows); no public registration endpoint exists.
- Evidence video duration is **not yet verified**. The API enforces the 20 MB limit, one-video limit, declared MIME signature, and checksum; the 15-second duration requirement still needs a trusted media probe.
- Realtime transport is not wired. Incident creation persists per-user supervisor notification records transactionally; the frontend can poll `/api/notifications`. A Supabase Realtime subscription or authenticated event channel remains to be integrated and tested.
- Evidence access history currently appears in audit logs for issued download URLs; full file-view event confirmation is not possible from a signed URL alone.
- The API uses a private service-role client with explicit server-side scopes and RLS deny policies. Production deployment should review SQL/RLS with the department security owner, use TLS, restrict network access, rotate keys, and set retention policies.
- No automated end-to-end or two-session realtime test can run until Supabase credentials and the frontend are supplied.

## Useful commands

```bash
npm run typecheck
npm run build
npm test
```
