# Setup & Deployment Guide — Election Check Post Management System (Shivamogga)

## 1. Prerequisites
- **Node.js** 20+ and `npm`
- **Python** 3.11+
- (For persistent cloud deployment) A **Supabase** project

## 2. Database Setup (Supabase PostgreSQL)
Run the migration scripts in order inside your Supabase project's **SQL Editor** (or via Supabase CLI `supabase db push`):

1. `supabase/migrations/001_initial_database.sql` — Core tables, enums, triggers (`handle_new_user`, privilege protection, last-admin protection), sequential `SHV-YYYY-XXXX` generator, and indexes.
2. `supabase/migrations/002_rls_and_storage_policies.sql` — Row-Level Security policies and **private** Storage buckets (`inspection-photos`, `inspection-videos`, `inspection-documents`).
3. `supabase/migrations/003_seed_demo_data.sql` — Optional fictional Shivamogga demo check posts & vehicles.

### Bootstrap the first Administrator
1. Register a user account via the app or `POST /api/auth/register`.
2. Promote that account **once** in the Supabase SQL Editor:
```sql
UPDATE public.profiles
SET role = 'admin',
    status = 'approved',
    approved_at = timezone('utc', now())
WHERE email = 'your-admin-email@example.invalid';
```

## 3. Configure Environment Variables
1. Copy `backend/.env.example` to `backend/.env`:
   - Fill `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and optionally `SUPABASE_JWT_SECRET` for Supabase mode (`DATA_BACKEND=supabase`).
   - Leave Supabase vars blank for local offline demonstration mode (`DATA_BACKEND=auto` or `memory`).
   - Set a strong random `APP_JWT_SECRET`.
2. Copy `.env.example` to `.env.local` if you need a custom `VITE_API_BASE_URL` (leave blank during local Vite dev to use the built-in `/api` proxy).

> **Security:** Never commit `.env` or `backend/.env`, and never place `SUPABASE_SERVICE_ROLE_KEY` or `DATABASE_URL` in frontend env files.

## 4. Run the FastAPI Backend
```powershell
cd backend
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000
```
API health check: `http://127.0.0.1:8000/api/health`  
Swagger docs: `http://127.0.0.1:8000/docs`

## 5. Run the Frontend
```powershell
npm install
npm run dev
```
Open `http://localhost:5173`.

## 6. Fictional Demo Accounts (Memory / Local Mode Only)
When running without Supabase credentials (`mode: "memory"`), these fictional accounts are pre-seeded with password `DemoPass@123`:
- Administrator: `admin@demo.invalid`
- Supervisor: `supervisor1@demo.invalid`
- Check Post Officer (`cp-1`): `officer1@demo.invalid`
- Videographer (`cp-1`): `videographer1@demo.invalid`

## 7. Run Automated Tests
```powershell
python -m pytest backend/tests -v
npm run typecheck
npm run build
```
