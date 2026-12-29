from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.config import Settings
from app.models.schemas import (
    AuthResponse,
    LoginRequest,
    ProfileSelfUpdate,
    RegisterRequest,
    UserProfile,
)
from app.security.auth import get_app_settings, get_current_user, get_repo

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


@router.post("/register", response_model=UserProfile, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest, request: Request):
    """Register a new account. Always created as pending with no role assigned."""
    repo = get_repo(request)
    ip = request.client.host if request.client else None
    return repo.register_user(payload, ip_address=ip)


@router.post("/login", response_model=AuthResponse)
def login(
    payload: LoginRequest,
    request: Request,
    settings: Settings = Depends(get_app_settings),
):
    repo = get_repo(request)
    ip = request.client.host if request.client else None
    user, token = repo.authenticate(payload.email, payload.password, ip_address=ip)
    return AuthResponse(
        accessToken=token,
        expiresIn=settings.app_jwt_expire_minutes * 60,
        user=user,
        mode=repo.mode,
    )


@router.post("/logout")
def logout(
    request: Request,
    current_user: UserProfile = Depends(get_current_user),
):
    repo = get_repo(request)
    repo.record_audit(
        actor_id=current_user.id,
        actor_role=current_user.role or current_user.status,
        action="auth.logout",
        entity_type="profile",
        entity_id=current_user.id,
        ip_address=request.client.host if request.client else None,
    )
    return {"ok": True}


@router.get("/me", response_model=UserProfile)
def get_me(current_user: UserProfile = Depends(get_current_user)):
    return current_user


@router.patch("/profile", response_model=UserProfile)
def update_profile(
    patch: ProfileSelfUpdate,
    request: Request,
    current_user: UserProfile = Depends(get_current_user),
):
    """Users may only edit name, phone, and badgeNo. Role/approval fields are forbidden."""
    repo = get_repo(request)
    try:
        return repo.update_own_profile(current_user.id, patch)
    except HTTPException:
        raise
