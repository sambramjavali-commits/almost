# Backend Handover — Election Check Post Management System (Field Operations & Admin)

This document describes the frontend data contracts, store integration points, device-local media limitations, and recommended backend API contracts for the **field officer and administration** frontend (`field-operations` branch).

> **Scope note:** No backend services, Supabase SDKs, or real government vehicle/ID API integrations are implemented in this frontend. All persistence currently uses `localStorage`, `sessionStorage`, and `IndexedDB`.

---

## 1. Existing Data Contracts (`src/types.ts`)

All frontend pages reuse the shared interfaces directly from `src/types.ts`:

| Entity | Key Fields | Notes |
| --- | --- | --- |
| `User` | `id`, `name`, `role` (`officer \| supervisor \| admin`), `checkPostId?` | Roles control route access and history scoping. |
| `CheckPost` | `id`, `name`, `lat`, `lng`, `policeStation`, `category`, `status` (`active \| inactive`), `officerIds[]` | Kept bi-directionally synced with `User.checkPostId` in `src/store.ts`. |
| `DocumentCheck` | `type` (`licence \| rc \| insurance \| other`), `number`, `expiryDate?`, `status` (`verified \| missing \| expired \| mismatch`), `remarks?`, `attachmentIds?` | Document checks are currently labeled **Simulated**. |
| `Inspection` | `id`, `refNo`, `checkPostId`, `officerId`, `createdAt`, `vehicleNo`, `vehicleType`, `make`, `driver`, `passengers[]`, `purpose`, `destination`, `documents[]`, `cashAmount`, `cashPurpose?`, `goods`, `photos[]`, `photoIds?`, `videoId?`, `issues?`, `issueDescription?`, `overrideReason?`, `remarks`, `result` (`cleared \| document_issue \| suspected`) | `photos[]` holds legacy inline SVG placeholders from sample data; new uploads use `photoIds[]`, `videoId`, and `documents[].attachmentIds[]`. |
| `Incident` | `id`, `inspectionId`, `checkPostId`, `category`, `description`, `evidence[]`, `status` (`reported \| acknowledged \| investigating \| closed`), `assignedTo?`, `createdAt`, `timeline[]` | Created atomically with an inspection when any non-document issue is selected. |

---

## 2. Store Integration Points (`src/store.ts`)

All API calls should replace the `localStorage` / `sessionStorage` helpers inside `src/store.ts` while preserving the Zustand interface so page components need minimal refactoring:

| Store Method | Current Behavior | Suggested Backend Endpoint |
| --- | --- | --- |
| `login(userId)` | Looks up demo user in `users`, saves to `sessionStorage` | `POST /api/auth/login` (returning JWT / HttpOnly session cookie + `User`) |
| `logout()` | Clears `sessionStorage` | `POST /api/auth/logout` |
| `updateUser(id, patch)` | Updates `users[]` & syncs `checkPosts[].officerIds` in `localStorage` | `PATCH /api/admin/users/:id` (atomic transaction updating user role & check post assignment + audit log) |
| `addInspection(input)` | Prepends to `localStorage.inspections` with client-generated `refNo` | `POST /api/inspections` (server issues unique sequential `refNo` & `createdAt`) |
| `submitInspection({ inspection, incident })` | Atomically saves inspection + optional linked incident in one `localStorage` write | `POST /api/inspections` (single DB transaction creating inspection and, if `incident` present, linked incident + initial timeline event + real-time push event) |
| `addIncident(input)` | Prepends incident to `localStorage.incidents` | `POST /api/incidents` |
| `updateIncident(id, patch, timelineEntry)` | Updates incident & appends timeline entry | `PATCH /api/incidents/:id` (server records authenticated actor ID & timestamp) |
| `addCheckPost(input)` | Creates check post & syncs assigned officers | `POST /api/checkposts` (admin-only) |
| `updateCheckPost(id, patch)` | Updates check post & syncs assigned officers | `PATCH /api/checkposts/:id` (admin-only; transactional officer reassignment) |
| `resetDemoData()` | Reseeds `localStorage` from `sample.ts` | Demo/staging-only endpoint or remove in production |
| `attachCrossTabSync()` | Listens to `window.storage` events | Replace with WebSocket / SSE subscription for live command-centre updates |

---

## 3. Evidence & Media Storage Contract (`src/lib/mediaDb.ts`)

### Current Device-Local Limitation
- Uploaded document photos/PDFs, vehicle photos, and inspection videos (max 1 video, 15s, 20 MB) are stored in the uploader's browser **IndexedDB** (`ecpms_media_db_v1`).
- Only opaque media IDs (`media-doc-*`, `media-pho-*`, `media-vid-*`) are written into `localStorage`.
- Consequently, another browser, incognito window, or device **cannot view those files** — `/history` gracefully displays a `"File not available on this device"` notice with the ID.

### Expected Backend Upload / Download Flow
1. **Request presigned upload URL**:
   - `POST /api/media/upload-url`
   - Body: `{ kind: 'document' | 'vehicle_photo' | 'video', fileName, mimeType, sizeBytes, durationSec?, checksumSha256? }`
   - Server enforces MIME allowlist, size caps (10 MB images/PDFs, 20 MB video), video duration (<= 15s), and role auth.
   - Response: `{ mediaId, uploadUrl, expiresAt }`.
2. **Client uploads binary directly** to object storage (`PUT uploadUrl`).
3. **Inspection references `mediaId`s** in `documents[].attachmentIds`, `photoIds`, and `videoId` inside `POST /api/inspections`.
4. **Authorized viewing/downloading**:
   - `GET /api/media/:mediaId/url` (checks user role + check post scope)
   - Response: `{ downloadUrl, mimeType, name, sizeBytes, durationSec?, expiresAt }` (short-lived signed URL).
5. **Orphan cleanup**:
   - Run a periodic server job deleting uploaded media objects not attached to a submitted inspection after 24 hours.

---

## 4. Drafts & Duplicate Guard

- **Device-local drafts**: `/inspect` stores unsubmitted drafts per user under `localStorage["ecpms_inspect_draft_v1:<userId>"]` with IndexedDB media ID references. Drafts are cleared on submit or discarded via confirmation modal. No backend sync is required for drafts unless cross-device draft handoff is added later.
- **Duplicate submission protection**: `/inspect` currently blocks accidental double-clicks via an in-flight lock and warns if the same normalized vehicle plate (`normalizeVehicleNo`) was logged at the same check post within 5 minutes. On the backend, add an **idempotency key** header (`Idempotency-Key`) on `POST /api/inspections` to prevent retries from creating duplicates.

---

## 5. Number Plate OCR (`src/components/field/PlateOcrPanel.tsx`)

- Runs purely client-side with lazy-loaded **Tesseract.js** (`import('tesseract.js')`), so main bundle startup is unaffected.
- Applies grayscale + contrast canvas preprocessing, extracts normalized Indian plate candidates, and **requires explicit officer confirmation** before filling the Vehicle Number input.
- Does **not** call Vahan or any government vehicle registration API.
- **Deployment note**: Tesseract.js fetches language data (`eng.traineddata`) and WASM assets at runtime unless self-hosted. For offline/low-connectivity field posts, copy the worker + `eng.traineddata` into `public/ocr/` and pass explicit `workerPath`/`langPath` options.

---

## 6. Recommended Shared Contract Additions (Not Modified in This Branch)

To avoid conflicting with other branches, shared files (`src/types.ts`, `src/store.ts`, `src/config/routes.ts`, `src/components/layout/AppLayout.tsx`) were **not** edited here. For backend integration, consider adding:

1. **User fields**: `badgeNo?`, `phone?`, `isActive` (soft-deactivation), `passwordHash` (server-side only).
2. **Audit metadata**: `updatedAt`, `updatedBy`, and server-generated `auditLogs` table for role changes, check post edits, and `All clear` overrides.
3. **Structured media descriptors**: Optionally add `mediaMeta?: Record<string, { name, mimeType, size, durationSec?, signedUrl? }>` or expand attachment IDs into objects from the API so `/history` does not need N+1 metadata lookups.
4. **Backend-enforced officer scoping**: Enforce `checkPostId` filtering server-side for `role === 'officer'` on `GET /api/inspections` (currently filtered in `HistoryPage.tsx`).
5. **Admin safety guards server-side**: Enforce preventing self-demotion and removing the last active administrator inside `PATCH /api/admin/users/:id` (currently enforced in `AdminPage.tsx`).
6. **Optional vehicle registration API**: If an authorized government API becomes available post-hackathon, invoke it solely via a backend proxy and replace the **Simulated** badges on document checks.
