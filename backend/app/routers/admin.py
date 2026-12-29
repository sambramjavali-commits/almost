from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, Query, Request

from app.models.schemas import (
    AdminApproveRequest,
    AdminRejectRequest,
    AdminUserUpdate,
    AuditLogEntry,
    UserProfile,
)
from app.security.auth import get_repo, require_roles

router = APIRouter(prefix="/api/admin", tags=["Administration"])


@router.get("/users", response_model=List[UserProfile])
def list_users(
    request: Request,
    status_filter: Optional[str] = Query(default=None, alias="status"),
    _user: UserProfile = Depends(require_roles("admin", "supervisor")),
):
    repo = get_repo(request)
    return repo.list_users(status_filter=status_filter)


@router.get("/users/pending", response_model=List[UserProfile])
def list_pending_users(
    request: Request,
    _admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.list_users(status_filter="pending")


@router.post("/users/{user_id}/approve", response_model=UserProfile)
def approve_user(
    user_id: str,
    payload: AdminApproveRequest,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.approve_user(
        admin=admin,
        target_user_id=user_id,
        role=payload.role,
        check_post_id=payload.checkPostId,
        shift_label=payload.shiftLabel or "General",
    )


@router.post("/users/{user_id}/reject", response_model=UserProfile)
def reject_user(
    user_id: str,
    payload: AdminRejectRequest,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.reject_user(admin=admin, target_user_id=user_id, reason=payload.reason)


@router.patch("/users/{user_id}", response_model=UserProfile)
def update_user(
    user_id: str,
    patch: AdminUserUpdate,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.admin_update_user(admin=admin, target_user_id=user_id, patch=patch)


@router.get("/audit-logs", response_model=List[AuditLogEntry])
def get_audit_logs(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
    _user: UserProfile = Depends(require_roles("admin", "supervisor")),
):
    repo = get_repo(request)
    return repo.list_audit_logs(limit=limit)
