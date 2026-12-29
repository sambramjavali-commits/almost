from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import Settings, get_settings
from app.routers import admin, auth, checkposts, dashboard, evidence, incidents, inspections, reports, vehicles
from app.services.repo_factory import build_repository


def create_app(settings_override: Settings | None = None) -> FastAPI:
    settings = settings_override or get_settings()

    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=(
            "FastAPI backend for the GIS-Enabled Election Check Post Management System "
            "(Shivamogga). Supports Supabase Auth, PostgreSQL RLS, private Storage evidence "
            "buckets, RBAC, duty assignments, audit logging, and CSV/PDF reporting."
        ),
    )

    app.state.settings = settings
    app.state.repo = build_repository(settings)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition"],
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, _exc: Exception):
        return JSONResponse(
            status_code=500,
            content={"detail": "An unexpected internal server error occurred."},
        )

    @app.get("/api/health", tags=["Health"])
    def health():
        return {
            "status": "ok",
            "service": settings.app_name,
            "version": settings.app_version,
            "mode": app.state.repo.mode,
            "supabaseConfigured": settings.supabase_configured,
            "supabaseAuthConfigured": settings.supabase_auth_configured,
            "supabaseSecretConfigured": bool(settings.supabase_service_role_key),
        }

    app.include_router(auth.router)
    app.include_router(admin.router)
    app.include_router(checkposts.router)
    app.include_router(vehicles.router)
    app.include_router(inspections.router)
    app.include_router(incidents.router)
    app.include_router(evidence.router)
    app.include_router(dashboard.router)
    app.include_router(reports.router)

    return app


app = create_app()
