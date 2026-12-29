from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.models.schemas import (
    CheckPost,
    CheckPostCreate,
    CheckPostUpdate,
    DutyAssignment,
    DutyAssignmentCreate,
    UserProfile,
)
from app.security.auth import ensure_check_post_access, get_repo, require_approved, require_roles

router = APIRouter(prefix="/api/checkposts", tags=["Check Posts"])


@router.get("", response_model=List[CheckPost])
def list_check_posts(
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    posts = repo.list_check_posts()
    if user.role in ("admin", "supervisor"):
        return posts
    assigned = set(user.assignedCheckPostIds or [])
    if user.checkPostId:
        assigned.add(user.checkPostId)
    return [cp for cp in posts if cp.id in assigned]


@router.get("/{check_post_id}", response_model=CheckPost)
def get_check_post(
    check_post_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    ensure_check_post_access(user, check_post_id)
    repo = get_repo(request)
    cp = repo.get_check_post(check_post_id)
    if not cp:
        raise HTTPException(status_code=404, detail="Check post not found.")
    return cp


@router.post("", response_model=CheckPost, status_code=status.HTTP_201_CREATED)
def create_check_post(
    payload: CheckPostCreate,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.create_check_post(admin, payload)


@router.patch("/{check_post_id}", response_model=CheckPost)
def update_check_post(
    check_post_id: str,
    patch: CheckPostUpdate,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.update_check_post(admin, check_post_id, patch)


@router.get("/{check_post_id}/assignments", response_model=List[DutyAssignment])
def list_assignments(
    check_post_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    ensure_check_post_access(user, check_post_id)
    repo = get_repo(request)
    return repo.list_duty_assignments(check_post_id=check_post_id, active_only=True)


@router.post(
    "/{check_post_id}/assignments",
    response_model=DutyAssignment,
    status_code=status.HTTP_201_CREATED,
)
def assign_officer_duty(
    check_post_id: str,
    payload: DutyAssignmentCreate,
    request: Request,
    admin: UserProfile = Depends(require_roles("admin")),
):
    repo = get_repo(request)
    return repo.assign_duty(admin, check_post_id, payload)
