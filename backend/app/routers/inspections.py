from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status

from app.models.schemas import (
    Inspection,
    InspectionCreate,
    SubmitInspectionRequest,
    SubmitInspectionResponse,
    UserProfile,
    normalize_vehicle_no,
)
from app.security.auth import ensure_check_post_access, get_repo, require_approved, require_roles

router = APIRouter(prefix="/api/inspections", tags=["Inspections"])


@router.get("", response_model=List[Inspection])
def list_inspections(
    request: Request,
    checkPostId: Optional[str] = Query(default=None),
    vehicleNo: Optional[str] = Query(default=None),
    result: Optional[str] = Query(default=None),
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    items = repo.list_inspections()

    # Enforce duty-assignment scoping server-side for officers/videographers
    if user.role in ("officer", "videographer"):
        assigned = set(user.assignedCheckPostIds or [])
        if user.checkPostId:
            assigned.add(user.checkPostId)
        items = [i for i in items if i.checkPostId in assigned]

    if checkPostId:
        if user.role in ("officer", "videographer"):
            ensure_check_post_access(user, checkPostId)
        items = [i for i in items if i.checkPostId == checkPostId]
    if vehicleNo:
        norm = normalize_vehicle_no(vehicleNo)
        items = [i for i in items if norm in normalize_vehicle_no(i.vehicleNo)]
    if result:
        items = [i for i in items if i.result == result]
    return items


@router.get("/{inspection_id}", response_model=Inspection)
def get_inspection(
    inspection_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    ins = repo.get_inspection(inspection_id)
    if not ins:
        raise HTTPException(status_code=404, detail="Inspection not found.")
    ensure_check_post_access(user, ins.checkPostId)
    return ins


@router.post("", response_model=SubmitInspectionResponse, status_code=status.HTTP_201_CREATED)
def submit_inspection(
    payload: SubmitInspectionRequest,
    request: Request,
    idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    actor: UserProfile = Depends(require_roles("officer", "admin")),
):
    ensure_check_post_access(actor, payload.inspection.checkPostId, allowed_unscoped_roles=("admin",))
    repo = get_repo(request)
    inspection, incident = repo.submit_inspection(
        actor=actor,
        ins_payload=payload.inspection,
        inc_payload=payload.incident,
        idempotency_key=idempotency_key,
    )
    return SubmitInspectionResponse(inspection=inspection, incident=incident)


@router.post("/single", response_model=Inspection, status_code=status.HTTP_201_CREATED)
def create_single_inspection(
    payload: InspectionCreate,
    request: Request,
    idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    actor: UserProfile = Depends(require_roles("officer", "admin")),
):
    ensure_check_post_access(actor, payload.checkPostId, allowed_unscoped_roles=("admin",))
    repo = get_repo(request)
    inspection, _ = repo.submit_inspection(
        actor=actor,
        ins_payload=payload,
        inc_payload=None,
        idempotency_key=idempotency_key,
    )
    return inspection
