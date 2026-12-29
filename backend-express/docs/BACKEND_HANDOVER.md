# Backend handover / provisional frontend contract

## Integration status

Backend scaffold is available; frontend is developed separately and was not present during implementation. This contract is therefore provisional, not a claim that it matches existing components. The frontend owner should compare inspection field names and response shapes before integration.

## Suggested frontend adapter

- Keep Supabase Auth on the frontend for login/session management.
- Send the current access token as a Bearer token to this API.
- Do not use the Supabase service-role key in the browser.
- Keep offline submissions and evidence in the existing IndexedDB layer until API acknowledgement.
- Generate one UUID idempotency key per new inspection; persist it across retries.
- On successful create, use the returned `id`, `referenceNumber`, and `inspectedAt` as server truth.
- Treat local-only, pending, synced, and failed records as distinct states in the store/UI.
- Map the backend `result` enum and incident `status` enum independently.

## Backend response contract

Success: `{ "data": <object|array>, "pagination?": { "page": number, "limit": number, "total": number } }`.

Error: `{ "error": { "code": string, "message": string, "details?": unknown } }`.

## Access scope

- Officer inspection lists/history and evidence are restricted to actively assigned check posts.
- Supervisor incidents are restricted to actively assigned check posts.
- Admin routes are district-wide.
- Browser-provided role, officer ID, and assignment are ignored; the API reads profile/assignment rows.

## To reconcile when frontend arrives

Inspect its TS types, Zustand actions, auth guards, `mediaDb`, and API client. Update only the adapter/contract mapping necessary to preserve its components and UX. Confirm allowed vehicle and document fields, seizure capture shape, person data minimization, offline retry semantics, and evidence metadata before production use.
