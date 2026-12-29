from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.models.schemas import (
    UserProfile,
    Vehicle,
    VehicleCreate,
    VehicleUpdate,
    normalize_vehicle_no,
)
from app.security.auth import get_repo, require_approved, require_roles

router = APIRouter(prefix="/api/vehicles", tags=["Vehicles"])


@router.get("", response_model=List[Vehicle])
def list_vehicles(
    request: Request,
    q: Optional[str] = Query(default=None),
    _user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    return repo.list_vehicles(query=q)


@router.post("", response_model=Vehicle, status_code=status.HTTP_201_CREATED)
def register_vehicle(
    payload: VehicleCreate,
    request: Request,
    actor: UserProfile = Depends(require_roles("officer", "supervisor", "admin")),
):
    repo = get_repo(request)
    return repo.create_vehicle(actor, payload)


@router.get("/{vehicle_no}", response_model=Vehicle)
def get_vehicle(
    vehicle_no: str,
    request: Request,
    _user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    veh = repo.get_vehicle_by_no(vehicle_no)
    if not veh:
        raise HTTPException(status_code=404, detail="Vehicle not found.")
    return veh


@router.patch("/{vehicle_no}", response_model=Vehicle)
def update_vehicle(
    vehicle_no: str,
    patch: VehicleUpdate,
    request: Request,
    actor: UserProfile = Depends(require_roles("officer", "supervisor", "admin")),
):
    repo = get_repo(request)
    return repo.update_vehicle(actor, vehicle_no, patch)


@router.get("/{vehicle_no}/history")
def get_vehicle_history(
    vehicle_no: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    norm = normalize_vehicle_no(vehicle_no)
    repo = get_repo(request)
    inspections = [
        ins
        for ins in repo.list_inspections()
        if normalize_vehicle_no(ins.vehicleNo) == norm
    ]
    incidents = [
        inc
        for inc in repo.list_incidents()
        if any(ins.id == inc.inspectionId for ins in inspections)
    ]
    evidence = repo.list_evidence_by_vehicle(norm)

    if user.role in ("officer", "videographer"):
        assigned = set(user.assignedCheckPostIds or [])
        if user.checkPostId:
            assigned.add(user.checkPostId)
        # Officers see history summary, full incident details only if assigned
        inspections = [i for i in inspections if i.checkPostId in assigned]
        incidents = [i for i in incidents if i.checkPostId in assigned]

    return {
        "normalizedVehicleNo": norm,
        "vehicle": repo.get_vehicle_by_no(norm),
        "totalInspections": len(inspections),
        "inspections": inspections,
        "incidents": incidents,
        "evidence": evidence,
    }
