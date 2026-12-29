from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import List

from dotenv import load_dotenv
from pydantic import BaseModel, Field

BACKEND_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_ROOT / ".env")
load_dotenv(BACKEND_ROOT.parent / ".env", override=False)


def _split_csv(value: str | None, default: List[str]) -> List[str]:
    if not value:
        return default
    items = [item.strip() for item in value.split(",") if item.strip()]
    return items or default


class Settings(BaseModel):
    app_name: str = "Election Check Post Management System API - Shivamogga"
    app_version: str = "1.0.0"
    app_env: str = Field(default_factory=lambda: os.getenv("APP_ENV", "development"))
    data_backend: str = Field(default_factory=lambda: os.getenv("DATA_BACKEND", "auto").lower())

    # Supabase credentials (server-side only — never returned to clients)
    # Supports both legacy (ANON_KEY / SERVICE_ROLE_KEY) and modern
    # (PUBLISHABLE_KEY / SECRET_KEY) Supabase API key variable names.
    supabase_url: str = Field(default_factory=lambda: os.getenv("SUPABASE_URL", "").strip().rstrip("/"))
    supabase_anon_key: str = Field(
        default_factory=lambda: (
            os.getenv("SUPABASE_ANON_KEY") or os.getenv("SUPABASE_PUBLISHABLE_KEY") or ""
        ).strip()
    )
    supabase_service_role_key: str = Field(
        default_factory=lambda: (
            os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_SECRET_KEY") or ""
        ).strip()
    )
    supabase_jwt_secret: str = Field(default_factory=lambda: os.getenv("SUPABASE_JWT_SECRET", "").strip())

    # Local JWT secret for offline/demo mode
    app_jwt_secret: str = Field(
        default_factory=lambda: os.getenv(
            "APP_JWT_SECRET", "ecpms-dev-only-secret-change-before-production"
        )
    )
    app_jwt_expire_minutes: int = Field(
        default_factory=lambda: int(os.getenv("APP_JWT_EXPIRE_MINUTES", "480"))
    )

    cors_origins: List[str] = Field(
        default_factory=lambda: _split_csv(
            os.getenv("CORS_ORIGINS"),
            ["http://localhost:5173", "http://127.0.0.1:5173"],
        )
    )

    # Private storage buckets
    bucket_photos: str = Field(default_factory=lambda: os.getenv("BUCKET_PHOTOS", "inspection-photos"))
    bucket_videos: str = Field(default_factory=lambda: os.getenv("BUCKET_VIDEOS", "inspection-videos"))
    bucket_documents: str = Field(
        default_factory=lambda: os.getenv("BUCKET_DOCUMENTS", "inspection-documents")
    )
    signed_url_ttl_seconds: int = Field(
        default_factory=lambda: int(os.getenv("SIGNED_URL_TTL_SECONDS", "300"))
    )

    # Evidence limits
    max_photo_size_bytes: int = Field(
        default_factory=lambda: int(os.getenv("MAX_PHOTO_SIZE_BYTES", str(10 * 1024 * 1024)))
    )
    max_document_size_bytes: int = Field(
        default_factory=lambda: int(os.getenv("MAX_DOCUMENT_SIZE_BYTES", str(10 * 1024 * 1024)))
    )
    max_video_size_bytes: int = Field(
        default_factory=lambda: int(os.getenv("MAX_VIDEO_SIZE_BYTES", str(20 * 1024 * 1024)))
    )
    max_video_duration_sec: float = Field(
        default_factory=lambda: float(os.getenv("MAX_VIDEO_DURATION_SEC", "15"))
    )

    local_evidence_dir: Path = Field(
        default_factory=lambda: Path(
            os.getenv("LOCAL_EVIDENCE_DIR", str(BACKEND_ROOT / ".local_evidence"))
        )
    )

    @property
    def supabase_auth_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_anon_key)

    @property
    def supabase_configured(self) -> bool:
        return bool(
            self.supabase_url
            and self.supabase_service_role_key
            and self.supabase_anon_key
        )

    @property
    def active_backend_mode(self) -> str:
        if self.data_backend == "supabase":
            if not self.supabase_configured:
                raise RuntimeError(
                    "DATA_BACKEND=supabase requires SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY "
                    "(or SUPABASE_ANON_KEY), and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) "
                    "in backend/.env."
                )
            return "supabase"
        if self.data_backend == "memory":
            return "memory"
        return "supabase" if self.supabase_configured else "memory"


@lru_cache
def get_settings() -> Settings:
    return Settings()
