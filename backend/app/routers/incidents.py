from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.models.schemas import Incident, IncidentCreate, IncidentUpdate, UserProfile
from app.security.auth import ensure_check_post_access, get_repo, require_approved, require_roles

router = APIRouter(prefix="/api/incidents", tags=["Incidents"])


@router.get("", response_model=List[Incident])
def list_incidents(
    request: Request,
    checkPostId: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    category: Optional[str] = Query(default=None),
    user: UserProfile = Depends(require_approved),
):
    if user.role == "videographer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Videographers do not have access to incident records.",
        )
    repo = get_repo(request)
    items = repo.list_incidents()

    if user.role == "officer":
        assigned = set(user.assignedCheckPostIds or [])
        if user.checkPostId:
            assigned.add(user.checkPostId)
        items = [i for i in items if i.checkPostId in assigned]

    if checkPostId:
        if user.role == "officer":
            ensure_check_post_access(user, checkPostId)
        items = [i for i in items if i.checkPostId == checkPostId]
    if status_filter:
        items = [i for i in items if i.status == status_filter]
    if category:
        items = [i for i in items if i.category == category]
    return items


@router.get("/{incident_id}", response_model=Incident)
def get_incident(
    incident_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    if user.role == "videographer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Videographers do not have access to incident records.",
        )
    repo = get_repo(request)
    inc = repo.get_incident(incident_id)
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")
    ensure_check_post_access(user, inc.checkPostId)
    return inc


@router.post("", response_model=Incident, status_code=status.HTTP_201_CREATED)
def create_incident(
    payload: IncidentCreate,
    request: Request,
    actor: UserProfile = Depends(require_roles("officer", "supervisor", "admin")),
):
    ensure_check_post_access(actor, payload.checkPostId)
    repo = get_repo(request)
    return repo.create_incident(actor, payload)


@router.patch("/{incident_id}", response_model=Incident)
def update_incident(
    incident_id: str,
    patch: IncidentUpdate,
    request: Request,
    actor: UserProfile = Depends(require_roles("supervisor", "admin")),
):
    repo = get_repo(request)
    return repo.update_incident(actor, incident_id, patch)
