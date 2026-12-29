"""Quick connectivity & schema verification script for Supabase.

Reads credentials strictly from backend/.env (never prints secret values).
Run:
    python backend/scripts/verify_supabase.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings

EXPECTED_TABLES = [
    "profiles",
    "check_posts",
    "duty_assignments",
    "vehicles",
    "inspections",
    "inspection_documents",
    "incidents",
    "incident_timeline",
    "evidence_files",
    "audit_logs",
]
EXPECTED_BUCKETS = [
    "inspection-photos",
    "inspection-videos",
    "inspection-documents",
]


def main() -> int:
    s = get_settings()
    print(f"Supabase URL configured: {bool(s.supabase_url)}")
    print(f"Publishable/Anon key configured: {bool(s.supabase_anon_key)}")
    print(f"Secret/Service-Role key configured: {bool(s.supabase_service_role_key)}")
    print(f"Active backend mode: {s.active_backend_mode}")

    if not s.supabase_url or not s.supabase_anon_key:
        print("FAIL: Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in backend/.env")
        return 1

    # 1. Public Auth health check
    r_health = httpx.get(
        f"{s.supabase_url}/auth/v1/health",
        headers={"apikey": s.supabase_anon_key},
        timeout=15,
    )
    print(f"\n[Auth Health] HTTP {r_health.status_code}: {r_health.text}")

    # 2. Check tables using secret key if present, else publishable key
    api_key = s.supabase_service_role_key or s.supabase_anon_key
    headers = {"apikey": api_key}
    if api_key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {api_key}"

    print("\n[Tables Check]")
    missing_tables = []
    for table in EXPECTED_TABLES:
        res = httpx.get(
            f"{s.supabase_url}/rest/v1/{table}?select=*&limit=1",
            headers=headers,
            timeout=15,
        )
        ok = res.status_code == 200
        if not ok:
            missing_tables.append(table)
        print(f"  - {table}: HTTP {res.status_code} {'OK' if ok else 'MISSING/DENIED'}")

    if missing_tables:
        print(
            "\nAction required: Run supabase/migrations/001_initial_database.sql "
            "and 002_rls_and_storage_policies.sql in Supabase SQL Editor."
        )

    # 3. Check private storage buckets
    print("\n[Storage Buckets Check]")
    res_b = httpx.get(f"{s.supabase_url}/storage/v1/bucket", headers=headers, timeout=15)
    if res_b.status_code == 200:
        buckets = {b.get("id"): b for b in (res_b.json() or [])}
        for name in EXPECTED_BUCKETS:
            b = buckets.get(name)
            if not b:
                print(f"  - {name}: MISSING (requires migration 002 or secret key to view)")
            else:
                print(f"  - {name}: EXISTS | public={b.get('public')} | limit={b.get('file_size_limit')}")
    else:
        print(f"  - Bucket list HTTP {res_b.status_code}: {res_b.text[:200]}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
