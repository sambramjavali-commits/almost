# Backend Integration Checklist (Waiting for Friend's Backend)

## Current Status
- **Frontend:** React 19 + Vite 8 + TypeScript + Tailwind CSS v4 + Zustand 5 + React Router 7 + Leaflet + Recharts.
- **Shared Supabase Project:** `https://sukdeobwbfaosjiuihsb.supabase.co`
  - Live verified `public` tables: `profiles`, `check_posts`, `check_post_officers`, `inspections`, `violations`, `evidence` (all with RLS enabled, plus earlier extended tables untouched).
  - Live verified private Storage buckets (`public = false`): `inspection-photos` (10 MB), `inspection-videos` (20 MB), `inspection-documents` (10 MB).
- **Prepared Frontend Integration Layer (No Invented Endpoints / No Fake Data):**
  - `src/lib/integration/apiConfig.ts` — Centralized `API_BASE_URL` (reads `VITE_API_BASE_URL`), auth token helper, HTTP client, and explicit `BACKEND_ENDPOINTS` map (all currently `null`).
  - `src/lib/integration/dbTypes.ts` — Exact TypeScript types matching the 6 shared Supabase tables.
  - `src/lib/integration/services.ts` — Reusable service functions for Auth, Profiles, Check Posts, Officer Assignments, Inspections, Violations, Evidence, Dashboard Stats, and Reports.

---

## Exact Details Needed From Your Friend
1. **Backend source code OR repo link / OpenAPI spec (`openapi.json` / Swagger `/docs` export)** — plus the deployed or local **`API_BASE_URL`** (e.g. `http://127.0.0.1:8000` or hosted HTTPS URL).
2. **Exact route paths, HTTP methods, request bodies, and response JSON shapes** for:
   - Registration, login, logout, current user (`/me`)
   - Profiles list, approval, role assignment
   - Check posts list/create/update
   - Officer assignments (`check_post_officers`) list/create/update
   - Inspections list/detail/submit
   - Violations list/detail/create/update
   - Evidence upload (`multipart/form-data` vs signed upload URL) & authorized download URL retrieval
   - Dashboard statistics
   - Reports JSON + CSV/PDF export endpoints
3. **Authentication format:**
   - Whether tokens are Supabase Auth JWTs or custom backend JWTs
   - Expected header (`Authorization: Bearer <token>`) or HttpOnly cookie
   - Token response field name (`access_token` vs `accessToken` vs `token`)
4. **Evidence upload contract:**
   - Field names expected for multipart upload (`file`, `inspection_id`, `violation_id`, `storage_bucket`, etc.)
   - Whether video duration (`<= 15s`) is validated on backend and/or client
   - Exact download response shape (short-lived signed URL vs binary stream)
5. **CORS configuration:**
   - Confirm backend allows frontend origins (`http://localhost:5173`, `http://127.0.0.1:5173`, and production domain) with `Authorization` and `Content-Type` headers.
6. **Table / column confirmation:**
   - Confirm their backend queries the exact live columns in `profiles`, `check_posts`, `check_post_officers`, `inspections`, `violations`, and `evidence` (or list any column differences before we change anything).
