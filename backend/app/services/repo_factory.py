from __future__ import annotations

from app.config import Settings
from app.services.memory_repo import InMemoryRepository


def build_repository(settings: Settings):
    mode = settings.active_backend_mode
    if mode == "supabase":
        from app.services.supabase_repo import SupabaseRepository

        return SupabaseRepository(settings)
    return InMemoryRepository(settings)
