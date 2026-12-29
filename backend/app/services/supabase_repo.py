from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import jwt
from fastapi import HTTPException, status
from supabase import Client, create_client

from app.config import Settings
from app.models.schemas import (
    AdminUserUpdate,
    AuditLogEntry,
    CheckPost,
    CheckPostCreate,
    CheckPostUpdate,
    DutyAssignment,
    DutyAssignmentCreate,
    EvidenceKind,
    EvidenceRecord,
    Incident,
    IncidentCreate,
    IncidentUpdate,
    Inspection,
    InspectionCreate,
    NestedIncidentCreate,
    ProfileSelfUpdate,
    RegisterRequest,
    TimelineEntry,
    UserProfile,
    UserRole,
    Vehicle,
    VehicleCreate,
    VehicleUpdate,
    normalize_vehicle_no,
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _short_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


class SupabaseRepository:
    """Production Supabase adapter (Auth, PostgREST, private Storage signed URLs)."""

    mode = "supabase"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        # Service-role client stays strictly on the backend!
        self.admin_client: Client = create_client(
            settings.supabase_url, settings.supabase_service_role_key
        )
        self.anon_client: Client = create_client(
            settings.supabase_url, settings.supabase_anon_key
        )

    # ------------------------------------------------------------------
    # Mappers
    # ------------------------------------------------------------------
    def _row_to_profile(self, row: Dict[str, Any], active_post_ids: Optional[List[str]] = None) -> UserProfile:
        primary_cp = row.get("check_post_id")
        assigned = list(active_post_ids or [])
        if primary_cp and primary_cp not in assigned:
            assigned.append(primary_cp)
        return UserProfile(
            id=str(row["id"]),
            name=row.get("full_name") or "",
            email=row.get("email"),
            role=row.get("role"),
            requestedRole=row.get("requested_role"),
            status=row.get("status") or "pending",
            checkPostId=primary_cp,
            assignedCheckPostIds=assigned,
            badgeNo=row.get("badge_no"),
            phone=row.get("phone"),
            rejectionReason=row.get("rejection_reason"),
            approvedBy=str(row["approved_by"]) if row.get("approved_by") else None,
            approvedAt=row.get("approved_at"),
            createdAt=row.get("created_at"),
        )

    def _active_assignments_map(self) -> Dict[str, List[str]]:
        res = (
            self.admin_client.table("duty_assignments")
            .select("user_id, check_post_id, is_active, ends_at")
            .eq("is_active", True)
            .execute()
        )
        now_iso = _utc_now_iso()
        mapping: Dict[str, List[str]] = {}
        for row in res.data or []:
            ends_at = row.get("ends_at")
            if ends_at and ends_at <= now_iso:
                continue
            uid = str(row["user_id"])
            mapping.setdefault(uid, []).append(str(row["check_post_id"]))
        return mapping

    def _row_to_check_post(
        self, row: Dict[str, Any], officers_by_post: Dict[str, List[str]]
    ) -> CheckPost:
        cp_id = str(row["id"])
        return CheckPost(
            id=cp_id,
            name=row["name"],
            lat=float(row["lat"]),
            lng=float(row["lng"]),
            policeStation=row["police_station"],
            category=row["category"],
            status=row["status"],
            description=row.get("description"),
            officerIds=officers_by_post.get(cp_id, []),
        )

    def _row_to_vehicle(self, row: Dict[str, Any]) -> Vehicle:
        return Vehicle(
            id=str(row["id"]),
            vehicleNo=row["vehicle_no"],
            normalizedVehicleNo=row.get("normalized_vehicle_no")
            or normalize_vehicle_no(row["vehicle_no"]),
            vehicleType=row["vehicle_type"],
            make=row.get("make") or "",
            color=row.get("color"),
            ownerName=row.get("owner_name"),
            ownerPhone=row.get("owner_phone"),
            notes=row.get("notes"),
            registeredBy=str(row["registered_by"]) if row.get("registered_by") else None,
            createdAt=row["created_at"],
            updatedAt=row.get("updated_at"),
        )

    def _row_to_inspection(
        self, row: Dict[str, Any], docs: List[Dict[str, Any]]
    ) -> Inspection:
        formatted_docs = [
            {
                "type": d["doc_type"],
                "number": d.get("doc_number") or "",
                "expiryDate": d.get("expiry_date"),
                "status": d["status"],
                "remarks": d.get("remarks"),
                "attachmentIds": d.get("attachment_ids") or [],
            }
            for d in docs
        ]
        return Inspection(
            id=str(row["id"]),
            refNo=row["ref_no"],
            checkPostId=row["check_post_id"],
            officerId=str(row.get("officer_id") or ""),
            createdAt=row["created_at"],
            vehicleNo=row["vehicle_no"],
            vehicleType=row["vehicle_type"],
            make=row.get("make") or "",
            driver=row.get("driver") or {"name": ""},
            passengers=row.get("passengers") or [],
            purpose=row.get("purpose") or "",
            destination=row.get("destination") or "",
            documents=formatted_docs,
            cashAmount=float(row.get("cash_amount") or 0),
            cashPurpose=row.get("cash_purpose"),
            goods=row.get("goods") or "",
            photos=row.get("photos") or [],
            photoIds=row.get("photo_ids") or [],
            videoId=row.get("video_id"),
            issues=row.get("issues") or [],
            issueDescription=row.get("issue_description"),
            overrideReason=row.get("override_reason"),
            remarks=row.get("remarks") or "",
            result=row["result"],
        )

    def _row_to_incident(
        self, row: Dict[str, Any], timeline_rows: List[Dict[str, Any]]
    ) -> Incident:
        timeline = [
            TimelineEntry(
                time=t["event_time"],
                userId=str(t.get("user_id") or t.get("actor_label") or "system"),
                action=t["action"],
                note=t.get("note"),
            )
            for t in timeline_rows
        ]
        return Incident(
            id=str(row["id"]),
            inspectionId=row["inspection_id"],
            checkPostId=row["check_post_id"],
            category=row["category"],
            description=row["description"],
            evidence=row.get("evidence") or [],
            status=row["status"],
            assignedTo=str(row["assigned_to"]) if row.get("assigned_to") else None,
            createdAt=row["created_at"],
            timeline=timeline,
        )

    def _row_to_evidence(self, row: Dict[str, Any]) -> EvidenceRecord:
        return EvidenceRecord(
            id=str(row["id"]),
            kind=row["kind"],
            bucketName=row["bucket_name"],
            objectPath=row["object_path"],
            fileName=row["file_name"],
            mimeType=row["mime_type"],
            sizeBytes=int(row["size_bytes"]),
            durationSec=float(row["duration_sec"]) if row.get("duration_sec") is not None else None,
            checksumSha256=row.get("checksum_sha256"),
            vehicleNo=row.get("vehicle_no"),
            normalizedVehicleNo=row.get("normalized_vehicle_no"),
            checkPostId=row.get("check_post_id"),
            inspectionId=row.get("inspection_id"),
            incidentId=row.get("incident_id"),
            uploadedBy=str(row["uploaded_by"]) if row.get("uploaded_by") else None,
            notes=row.get("notes"),
            createdAt=row["created_at"],
        )

    # ------------------------------------------------------------------
    # Audit logs
    # ------------------------------------------------------------------
    def record_audit(
        self,
        *,
        actor_id: Optional[str],
        actor_role: Optional[str],
        action: str,
        entity_type: str,
        entity_id: Optional[str] = None,
        check_post_id: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
        ip_address: Optional[str] = None,
    ) -> AuditLogEntry:
        row = {
            "actor_id": actor_id,
            "actor_role": actor_role,
            "action": action,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "check_post_id": check_post_id,
            "details": details or {},
            "ip_address": ip_address,
        }
        res = self.admin_client.table("audit_logs").insert(row).execute()
        created = (res.data or [row])[0]
        return AuditLogEntry(
            id=str(created.get("id", uuid.uuid4())),
            actorId=str(created["actor_id"]) if created.get("actor_id") else None,
            actorRole=created.get("actor_role"),
            action=created["action"],
            entityType=created["entity_type"],
            entityId=created.get("entity_id"),
            checkPostId=created.get("check_post_id"),
            details=created.get("details") or {},
            ipAddress=created.get("ip_address"),
            createdAt=created.get("created_at") or _utc_now_iso(),
        )

    def list_audit_logs(self, limit: int = 100) -> List[AuditLogEntry]:
        capped = max(1, min(limit, 500))
        res = (
            self.admin_client.table("audit_logs")
            .select("*")
            .order("created_at", desc=True)
            .limit(capped)
            .execute()
        )
        return [
            AuditLogEntry(
                id=str(r["id"]),
                actorId=str(r["actor_id"]) if r.get("actor_id") else None,
                actorRole=r.get("actor_role"),
                action=r["action"],
                entityType=r["entity_type"],
                entityId=r.get("entity_id"),
                checkPostId=r.get("check_post_id"),
                details=r.get("details") or {},
                ipAddress=r.get("ip_address"),
                createdAt=r["created_at"],
            )
            for r in (res.data or [])
        ]

    # ------------------------------------------------------------------
    # Auth & Profiles
    # ------------------------------------------------------------------
    def register_user(self, payload: RegisterRequest, ip_address: Optional[str] = None) -> UserProfile:
        try:
            auth_res = self.anon_client.auth.sign_up(
                {
                    "email": payload.email,
                    "password": payload.password,
                    "options": {
                        "data": {
                            "full_name": payload.fullName.strip(),
                            "badge_no": payload.badgeNo,
                            "phone": payload.phone,
                        }
                    },
                }
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Registration failed: {exc}",
            ) from exc

        auth_user = getattr(auth_res, "user", None)
        if not auth_user:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to register user account.",
            )
        user_id = str(auth_user.id)

        # Ensure profile row exists and strictly stays pending with no self-assigned role
        self.admin_client.table("profiles").upsert(
            {
                "id": user_id,
                "email": payload.email,
                "full_name": payload.fullName.strip(),
                "requested_role": payload.requestedRole,
                "badge_no": payload.badgeNo,
                "phone": payload.phone,
                "role": None,
                "status": "pending",
            },
            on_conflict="id",
        ).execute()

        self.record_audit(
            actor_id=user_id,
            actor_role="pending",
            action="auth.register",
            entity_type="profile",
            entity_id=user_id,
            details={"email": payload.email, "requestedRole": payload.requestedRole},
            ip_address=ip_address,
        )
        profile = self.get_user(user_id)
        assert profile is not None
        return profile

    def authenticate(
        self, email: str, password: str, ip_address: Optional[str] = None
    ) -> Tuple[UserProfile, str]:
        try:
            res = self.anon_client.auth.sign_in_with_password(
                {"email": email, "password": password}
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            ) from exc
        if not res.session or not res.user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )
        user_id = str(res.user.id)
        profile = self.get_user(user_id)
        if not profile:
            raise HTTPException(status_code=404, detail="User profile not initialized.")
        self.record_audit(
            actor_id=user_id,
            actor_role=profile.role or profile.status,
            action="auth.login",
            entity_type="profile",
            entity_id=user_id,
            ip_address=ip_address,
        )
        return profile, res.session.access_token

    def verify_access_token(self, token: str, settings: Settings) -> Optional[UserProfile]:
        user_id: Optional[str] = None
        if settings.supabase_jwt_secret:
            try:
                decoded = jwt.decode(
                    token,
                    settings.supabase_jwt_secret,
                    algorithms=["HS256"],
                    options={"verify_aud": False},
                )
                user_id = decoded.get("sub")
            except jwt.PyJWTError:
                # Fall through to Supabase Auth API verification (handles ES256/RS256 tokens)
                user_id = None
        if not user_id:
            try:
                res = self.admin_client.auth.get_user(token)
                if res and res.user:
                    user_id = str(res.user.id)
            except Exception:
                try:
                    res = self.anon_client.auth.get_user(token)
                    if res and res.user:
                        user_id = str(res.user.id)
                except Exception:
                    return None
        if not user_id:
            return None
        return self.get_user(user_id)

    def get_user(self, user_id: str) -> Optional[UserProfile]:
        res = self.admin_client.table("profiles").select("*").eq("id", user_id).execute()
        if not res.data:
            return None
        assignments = self._active_assignments_map()
        return self._row_to_profile(res.data[0], assignments.get(user_id, []))

    def list_users(self, status_filter: Optional[str] = None) -> List[UserProfile]:
        query = self.admin_client.table("profiles").select("*").order("created_at", desc=True)
        if status_filter:
            query = query.eq("status", status_filter)
        res = query.execute()
        assignments = self._active_assignments_map()
        return [
            self._row_to_profile(r, assignments.get(str(r["id"]), []))
            for r in (res.data or [])
        ]

    def update_own_profile(self, user_id: str, patch: ProfileSelfUpdate) -> UserProfile:
        update_data: Dict[str, Any] = {}
        if patch.name is not None:
            update_data["full_name"] = patch.name.strip()
        if patch.phone is not None:
            update_data["phone"] = patch.phone.strip() or None
        if patch.badgeNo is not None:
            update_data["badge_no"] = patch.badgeNo.strip() or None
        if update_data:
            self.admin_client.table("profiles").update(update_data).eq("id", user_id).execute()
        profile = self.get_user(user_id)
        if not profile:
            raise HTTPException(status_code=404, detail="User not found.")
        self.record_audit(
            actor_id=user_id,
            actor_role=profile.role or profile.status,
            action="profile.update_self",
            entity_type="profile",
            entity_id=user_id,
            details=update_data,
        )
        return profile

    def _assert_not_last_admin(
        self, target: UserProfile, next_role: Optional[UserRole], next_status: str
    ) -> None:
        if target.role == "admin" and target.status == "approved":
            if next_role != "admin" or next_status != "approved":
                res = (
                    self.admin_client.table("profiles")
                    .select("id")
                    .eq("role", "admin")
                    .eq("status", "approved")
                    .neq("id", target.id)
                    .execute()
                )
                if not res.data:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot demote or suspend the last approved administrator.",
                    )

    def _sync_user_post(self, user_id: str, next_post_id: Optional[str], actor_id: str, shift_label: str = "General") -> None:
        now = _utc_now_iso()
        self.admin_client.table("duty_assignments").update(
            {"is_active": False, "ends_at": now}
        ).eq("user_id", user_id).eq("is_active", True).execute()

        self.admin_client.table("profiles").update(
            {"check_post_id": next_post_id}
        ).eq("id", user_id).execute()

        if next_post_id:
            self.admin_client.table("duty_assignments").insert(
                {
                    "user_id": user_id,
                    "check_post_id": next_post_id,
                    "shift_label": shift_label,
                    "starts_at": now,
                    "is_active": True,
                    "assigned_by": actor_id,
                }
            ).execute()

    def approve_user(
        self,
        admin: UserProfile,
        target_user_id: str,
        role: UserRole,
        check_post_id: Optional[str] = None,
        shift_label: str = "General",
    ) -> UserProfile:
        target = self.get_user(target_user_id)
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        if target.id == admin.id and target.status == "pending":
            raise HTTPException(status_code=403, detail="Users cannot approve their own accounts.")
        self.admin_client.table("profiles").update(
            {
                "role": role,
                "status": "approved",
                "rejection_reason": None,
                "approved_by": admin.id,
                "approved_at": _utc_now_iso(),
            }
        ).eq("id", target_user_id).execute()
        if check_post_id is not None:
            self._sync_user_post(target_user_id, check_post_id or None, admin.id, shift_label)
        self.record_audit(
            actor_id=admin.id,
            actor_role=admin.role,
            action="admin.user_approved",
            entity_type="profile",
            entity_id=target_user_id,
            check_post_id=check_post_id,
            details={"role": role, "shiftLabel": shift_label},
        )
        updated = self.get_user(target_user_id)
        assert updated is not None
        return updated

    def reject_user(self, admin: UserProfile, target_user_id: str, reason: str) -> UserProfile:
        target = self.get_user(target_user_id)
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        self._assert_not_last_admin(target, target.role, "rejected")
        self.admin_client.table("profiles").update(
            {"status": "rejected", "rejection_reason": reason.strip()}
        ).eq("id", target_user_id).execute()
        self.record_audit(
            actor_id=admin.id,
            actor_role=admin.role,
            action="admin.user_rejected",
            entity_type="profile",
            entity_id=target_user_id,
            details={"reason": reason.strip()},
        )
        updated = self.get_user(target_user_id)
        assert updated is not None
        return updated

    def admin_update_user(
        self, admin: UserProfile, target_user_id: str, patch: AdminUserUpdate
    ) -> UserProfile:
        target = self.get_user(target_user_id)
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        fields_set = patch.model_fields_set
        next_role = patch.role if "role" in fields_set else target.role
        next_status = patch.status if "status" in fields_set else target.status
        if target.id == admin.id and next_role != "admin":
            raise HTTPException(status_code=400, detail="Administrators cannot demote themselves.")
        self._assert_not_last_admin(target, next_role, next_status)

        update_data: Dict[str, Any] = {}
        if "name" in fields_set and patch.name:
            update_data["full_name"] = patch.name.strip()
        if "role" in fields_set:
            update_data["role"] = patch.role
        if "status" in fields_set and patch.status:
            update_data["status"] = patch.status
        if "badgeNo" in fields_set:
            update_data["badge_no"] = patch.badgeNo
        if "phone" in fields_set:
            update_data["phone"] = patch.phone
        if update_data:
            self.admin_client.table("profiles").update(update_data).eq("id", target_user_id).execute()
        if "checkPostId" in fields_set:
            self._sync_user_post(target_user_id, patch.checkPostId or None, admin.id)

        self.record_audit(
            actor_id=admin.id,
            actor_role=admin.role,
            action="admin.user_updated",
            entity_type="profile",
            entity_id=target_user_id,
            details=patch.model_dump(exclude_unset=True),
        )
        updated = self.get_user(target_user_id)
        assert updated is not None
        return updated

    # ------------------------------------------------------------------
    # Check Posts & Duty Assignments
    # ------------------------------------------------------------------
    def _officers_by_post_map(self) -> Dict[str, List[str]]:
        res = (
            self.admin_client.table("duty_assignments")
            .select("user_id, check_post_id, is_active")
            .eq("is_active", True)
            .execute()
        )
        mapping: Dict[str, List[str]] = {}
        for r in res.data or []:
            cp_id = str(r["check_post_id"])
            uid = str(r["user_id"])
            lst = mapping.setdefault(cp_id, [])
            if uid not in lst:
                lst.append(uid)
        return mapping

    def list_check_posts(self) -> List[CheckPost]:
        res = self.admin_client.table("check_posts").select("*").order("name").execute()
        officers = self._officers_by_post_map()
        return [self._row_to_check_post(r, officers) for r in (res.data or [])]

    def get_check_post(self, cp_id: str) -> Optional[CheckPost]:
        res = self.admin_client.table("check_posts").select("*").eq("id", cp_id).execute()
        if not res.data:
            return None
        officers = self._officers_by_post_map()
        return self._row_to_check_post(res.data[0], officers)

    def create_check_post(self, admin: UserProfile, payload: CheckPostCreate) -> CheckPost:
        cp_id = payload.id or _short_id("cp")
        self.admin_client.table("check_posts").insert(
            {
                "id": cp_id,
                "name": payload.name,
                "lat": payload.lat,
                "lng": payload.lng,
                "police_station": payload.policeStation,
                "category": payload.category,
                "status": payload.status,
                "description": payload.description,
                "created_by": admin.id,
            }
        ).execute()
        for uid in dict.fromkeys(payload.officerIds):
            self._sync_user_post(uid, cp_id, admin.id)
        self.record_audit(
            actor_id=admin.id,
            actor_role=admin.role,
            action="checkpost.created",
            entity_type="check_post",
            entity_id=cp_id,
            check_post_id=cp_id,
            details={"name": payload.name},
        )
        cp = self.get_check_post(cp_id)
        assert cp is not None
        return cp

    def update_check_post(
        self, admin: UserProfile, cp_id: str, patch: CheckPostUpdate
    ) -> CheckPost:
        existing = self.get_check_post(cp_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Check post not found.")
        fields_set = patch.model_fields_set
        update_data: Dict[str, Any] = {}
        mapping = {
            "name": "name",
            "lat": "lat",
            "lng": "lng",
            "policeStation": "police_station",
            "category": "category",
            "status": "status",
            "description": "description",
        }
        for py_key, db_key in mapping.items():
            if py_key in fields_set:
                update_data[db_key] = getattr(patch, py_key)
        if update_data:
            self.admin_client.table("check_posts").update(update_data).eq("id", cp_id).execute()
        if "officerIds" in fields_set and patch.officerIds is not None:
            new_set = set(patch.officerIds)
            for uid in existing.officerIds:
                if uid not in new_set:
                    self._sync_user_post(uid, None, admin.id)
            for uid in new_set:
                self._sync_user_post(uid, cp_id, admin.id)
        self.record_audit(
            actor_id=admin.id,
            actor_role=admin.role,
            action="checkpost.updated",
            entity_type="check_post",
            entity_id=cp_id,
            check_post_id=cp_id,
            details=patch.model_dump(exclude_unset=True),
        )
        updated = self.get_check_post(cp_id)
        assert updated is not None
        return updated

    def list_duty_assignments(
        self, check_post_id: Optional[str] = None, active_only: bool = True
    ) -> List[DutyAssignment]:
        q = self.admin_client.table("duty_assignments").select("*")
        if check_post_id:
            q = q.eq("check_post_id", check_post_id)
        if active_only:
            q = q.eq("is_active", True)
        res = q.execute()
        return [
            DutyAssignment(
                id=str(r["id"]),
                userId=str(r["user_id"]),
                checkPostId=str(r["check_post_id"]),
                shiftLabel=r.get("shift_label") or "General",
                startsAt=r["starts_at"],
                endsAt=r.get("ends_at"),
                isActive=bool(r.get("is_active", True)),
                assignedBy=str(r["assigned_by"]) if r.get("assigned_by") else None,
            )
            for r in (res.data or [])
        ]

    def assign_duty(
        self, admin: UserProfile, check_post_id: str, payload: DutyAssignmentCreate
    ) -> DutyAssignment:
        self._sync_user_post(payload.userId, check_post_id, admin.id, payload.shiftLabel)
        assignments = self.list_duty_assignments(check_post_id=check_post_id, active_only=True)
        for da in assignments:
            if da.userId == payload.userId:
                self.record_audit(
                    actor_id=admin.id,
                    actor_role=admin.role,
                    action="duty.assigned",
                    entity_type="duty_assignment",
                    entity_id=da.id,
                    check_post_id=check_post_id,
                    details={"userId": payload.userId, "shiftLabel": payload.shiftLabel},
                )
                return da
        raise HTTPException(status_code=500, detail="Failed to record duty assignment.")

    # ------------------------------------------------------------------
    # Vehicles
    # ------------------------------------------------------------------
    def list_vehicles(self, query: Optional[str] = None) -> List[Vehicle]:
        res = self.admin_client.table("vehicles").select("*").order("created_at", desc=True).execute()
        items = [self._row_to_vehicle(r) for r in (res.data or [])]
        if query:
            norm_q = normalize_vehicle_no(query)
            items = [
                v
                for v in items
                if norm_q in v.normalizedVehicleNo or query.lower() in v.make.lower()
            ]
        return items

    def get_vehicle_by_no(self, vehicle_no: str) -> Optional[Vehicle]:
        norm = normalize_vehicle_no(vehicle_no)
        res = (
            self.admin_client.table("vehicles")
            .select("*")
            .eq("normalized_vehicle_no", norm)
            .execute()
        )
        return self._row_to_vehicle(res.data[0]) if res.data else None

    def create_vehicle(self, actor: UserProfile, payload: VehicleCreate) -> Vehicle:
        norm = normalize_vehicle_no(payload.vehicleNo)
        existing = self.get_vehicle_by_no(norm)
        if existing:
            return self.update_vehicle(
                actor,
                norm,
                VehicleUpdate(
                    vehicleType=payload.vehicleType,
                    make=payload.make or existing.make,
                    color=payload.color or existing.color,
                    ownerName=payload.ownerName or existing.ownerName,
                    ownerPhone=payload.ownerPhone or existing.ownerPhone,
                    notes=payload.notes or existing.notes,
                ),
            )
        res = self.admin_client.table("vehicles").insert(
            {
                "vehicle_no": payload.vehicleNo.upper(),
                "vehicle_type": payload.vehicleType,
                "make": payload.make,
                "color": payload.color,
                "owner_name": payload.ownerName,
                "owner_phone": payload.ownerPhone,
                "notes": payload.notes,
                "registered_by": actor.id,
            }
        ).execute()
        veh = self._row_to_vehicle(res.data[0])
        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="vehicle.created",
            entity_type="vehicle",
            entity_id=veh.id,
            details={"vehicleNo": veh.normalizedVehicleNo},
        )
        return veh

    def update_vehicle(self, actor: UserProfile, vehicle_no: str, patch: VehicleUpdate) -> Vehicle:
        norm = normalize_vehicle_no(vehicle_no)
        existing = self.get_vehicle_by_no(norm)
        if not existing:
            raise HTTPException(status_code=404, detail="Vehicle not found.")
        mapping = {
            "vehicleType": "vehicle_type",
            "make": "make",
            "color": "color",
            "ownerName": "owner_name",
            "ownerPhone": "owner_phone",
            "notes": "notes",
        }
        update_data = {
            mapping[k]: v
            for k, v in patch.model_dump(exclude_unset=True).items()
            if k in mapping
        }
        res = (
            self.admin_client.table("vehicles")
            .update(update_data)
            .eq("normalized_vehicle_no", norm)
            .execute()
        )
        updated = self._row_to_vehicle(res.data[0])
        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="vehicle.updated",
            entity_type="vehicle",
            entity_id=updated.id,
            details=update_data,
        )
        return updated

    # ------------------------------------------------------------------
    # Inspections & Incidents
    # ------------------------------------------------------------------
    def list_inspections(self) -> List[Inspection]:
        ins_res = (
            self.admin_client.table("inspections")
            .select("*")
            .order("created_at", desc=True)
            .execute()
        )
        docs_res = self.admin_client.table("inspection_documents").select("*").execute()
        docs_by_ins: Dict[str, List[Dict[str, Any]]] = {}
        for d in docs_res.data or []:
            docs_by_ins.setdefault(str(d["inspection_id"]), []).append(d)
        return [
            self._row_to_inspection(r, docs_by_ins.get(str(r["id"]), []))
            for r in (ins_res.data or [])
        ]

    def get_inspection(self, ins_id: str) -> Optional[Inspection]:
        ins_res = self.admin_client.table("inspections").select("*").eq("id", ins_id).execute()
        if not ins_res.data:
            return None
        docs_res = (
            self.admin_client.table("inspection_documents")
            .select("*")
            .eq("inspection_id", ins_id)
            .execute()
        )
        return self._row_to_inspection(ins_res.data[0], docs_res.data or [])

    def submit_inspection(
        self,
        actor: UserProfile,
        ins_payload: InspectionCreate,
        inc_payload: Optional[NestedIncidentCreate] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[Inspection, Optional[Incident]]:
        if idempotency_key:
            dup = (
                self.admin_client.table("inspections")
                .select("id")
                .eq("idempotency_key", idempotency_key)
                .execute()
            )
            if dup.data:
                ins = self.get_inspection(str(dup.data[0]["id"]))
                assert ins is not None
                inc_res = (
                    self.admin_client.table("incidents")
                    .select("id")
                    .eq("inspection_id", ins.id)
                    .limit(1)
                    .execute()
                )
                inc = self.get_incident(str(inc_res.data[0]["id"])) if inc_res.data else None
                return ins, inc

        veh = self.get_vehicle_by_no(ins_payload.vehicleNo)
        if not veh:
            veh = self.create_vehicle(
                actor,
                VehicleCreate(
                    vehicleNo=ins_payload.vehicleNo,
                    vehicleType=ins_payload.vehicleType,
                    make=ins_payload.make,
                ),
            )

        ref_res = self.admin_client.rpc("next_inspection_ref_no", {}).execute()
        ref_no = str(ref_res.data)
        ins_id = _short_id("ins")

        self.admin_client.table("inspections").insert(
            {
                "id": ins_id,
                "ref_no": ref_no,
                "idempotency_key": idempotency_key,
                "check_post_id": ins_payload.checkPostId,
                "officer_id": actor.id,
                "vehicle_id": veh.id,
                "vehicle_no": ins_payload.vehicleNo.upper(),
                "vehicle_type": ins_payload.vehicleType,
                "make": ins_payload.make,
                "driver": ins_payload.driver.model_dump(),
                "passengers": [p.model_dump() for p in ins_payload.passengers],
                "purpose": ins_payload.purpose,
                "destination": ins_payload.destination,
                "cash_amount": ins_payload.cashAmount,
                "cash_purpose": ins_payload.cashPurpose,
                "goods": ins_payload.goods,
                "photos": ins_payload.photos,
                "photo_ids": ins_payload.photoIds,
                "video_id": ins_payload.videoId,
                "issues": ins_payload.issues,
                "issue_description": ins_payload.issueDescription,
                "override_reason": ins_payload.overrideReason,
                "remarks": ins_payload.remarks,
                "result": ins_payload.result,
            }
        ).execute()

        if ins_payload.documents:
            self.admin_client.table("inspection_documents").insert(
                [
                    {
                        "inspection_id": ins_id,
                        "doc_type": d.type,
                        "doc_number": d.number,
                        "expiry_date": d.expiryDate or None,
                        "status": d.status,
                        "remarks": d.remarks,
                        "attachment_ids": d.attachmentIds,
                    }
                    for d in ins_payload.documents
                ]
            ).execute()

        incident: Optional[Incident] = None
        if inc_payload is not None:
            inc_id = _short_id("inc")
            self.admin_client.table("incidents").insert(
                {
                    "id": inc_id,
                    "inspection_id": ins_id,
                    "check_post_id": ins_payload.checkPostId,
                    "category": inc_payload.category,
                    "description": inc_payload.description,
                    "evidence": inc_payload.evidence,
                    "status": inc_payload.status,
                    "assigned_to": inc_payload.assignedTo,
                    "reported_by": actor.id,
                }
            ).execute()
            self.admin_client.table("incident_timeline").insert(
                {
                    "incident_id": inc_id,
                    "user_id": actor.id,
                    "actor_label": actor.name,
                    "action": "Incident reported",
                    "note": "Logged as suspected violation pending officer review.",
                }
            ).execute()
            incident = self.get_incident(inc_id)

        # Link evidence files to inspection/incident
        referenced = set(ins_payload.photoIds)
        if ins_payload.videoId:
            referenced.add(ins_payload.videoId)
        for doc in ins_payload.documents:
            referenced.update(doc.attachmentIds)
        if referenced:
            self.admin_client.table("evidence_files").update(
                {
                    "inspection_id": ins_id,
                    "incident_id": incident.id if incident else None,
                    "check_post_id": ins_payload.checkPostId,
                    "vehicle_no": ins_payload.vehicleNo.upper(),
                }
            ).in_("id", list(referenced)).execute()

        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="inspection.submitted",
            entity_type="inspection",
            entity_id=ins_id,
            check_post_id=ins_payload.checkPostId,
            details={"refNo": ref_no, "result": ins_payload.result},
        )
        created_ins = self.get_inspection(ins_id)
        assert created_ins is not None
        return created_ins, incident

    def list_incidents(self) -> List[Incident]:
        inc_res = (
            self.admin_client.table("incidents")
            .select("*")
            .order("created_at", desc=True)
            .execute()
        )
        tl_res = (
            self.admin_client.table("incident_timeline")
            .select("*")
            .order("event_time", desc=False)
            .execute()
        )
        tl_by_inc: Dict[str, List[Dict[str, Any]]] = {}
        for t in tl_res.data or []:
            tl_by_inc.setdefault(str(t["incident_id"]), []).append(t)
        return [
            self._row_to_incident(r, tl_by_inc.get(str(r["id"]), []))
            for r in (inc_res.data or [])
        ]

    def get_incident(self, inc_id: str) -> Optional[Incident]:
        inc_res = self.admin_client.table("incidents").select("*").eq("id", inc_id).execute()
        if not inc_res.data:
            return None
        tl_res = (
            self.admin_client.table("incident_timeline")
            .select("*")
            .eq("incident_id", inc_id)
            .order("event_time", desc=False)
            .execute()
        )
        return self._row_to_incident(inc_res.data[0], tl_res.data or [])

    def create_incident(self, actor: UserProfile, payload: IncidentCreate) -> Incident:
        inc_id = _short_id("inc")
        self.admin_client.table("incidents").insert(
            {
                "id": inc_id,
                "inspection_id": payload.inspectionId,
                "check_post_id": payload.checkPostId,
                "category": payload.category,
                "description": payload.description,
                "evidence": payload.evidence,
                "status": "reported",
                "assigned_to": payload.assignedTo,
                "reported_by": actor.id,
            }
        ).execute()
        self.admin_client.table("incident_timeline").insert(
            {
                "incident_id": inc_id,
                "user_id": actor.id,
                "actor_label": actor.name,
                "action": "Incident reported",
                "note": "Logged as suspected violation pending officer review.",
            }
        ).execute()
        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="incident.created",
            entity_type="incident",
            entity_id=inc_id,
            check_post_id=payload.checkPostId,
            details={"category": payload.category},
        )
        inc = self.get_incident(inc_id)
        assert inc is not None
        return inc

    def update_incident(
        self, actor: UserProfile, inc_id: str, patch: IncidentUpdate
    ) -> Incident:
        existing = self.get_incident(inc_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Incident not found.")
        fields_set = patch.model_fields_set
        update_data: Dict[str, Any] = {}
        if "status" in fields_set and patch.status:
            update_data["status"] = patch.status
            if patch.status == "closed":
                update_data["closed_at"] = _utc_now_iso()
                update_data["closed_by"] = actor.id
                if patch.closureDisposition:
                    update_data["closure_disposition"] = patch.closureDisposition
                if patch.closureReason:
                    update_data["closure_reason"] = patch.closureReason
        if "assignedTo" in fields_set:
            update_data["assigned_to"] = patch.assignedTo or None
        if "description" in fields_set and patch.description is not None:
            update_data["description"] = patch.description
        if "evidence" in fields_set and patch.evidence is not None:
            update_data["evidence"] = patch.evidence
        if update_data:
            self.admin_client.table("incidents").update(update_data).eq("id", inc_id).execute()

        if patch.timelineEntry:
            self.admin_client.table("incident_timeline").insert(
                {
                    "incident_id": inc_id,
                    "user_id": actor.id,
                    "actor_label": actor.name,
                    "action": patch.timelineEntry.action,
                    "note": patch.timelineEntry.note,
                }
            ).execute()
        elif "status" in fields_set and patch.status and patch.status != existing.status:
            self.admin_client.table("incident_timeline").insert(
                {
                    "incident_id": inc_id,
                    "user_id": actor.id,
                    "actor_label": actor.name,
                    "action": f"Status changed to {patch.status}",
                    "note": patch.closureReason,
                }
            ).execute()

        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="incident.updated",
            entity_type="incident",
            entity_id=inc_id,
            check_post_id=existing.checkPostId,
            details=update_data,
        )
        updated = self.get_incident(inc_id)
        assert updated is not None
        return updated

    # ------------------------------------------------------------------
    # Private Evidence Storage (Supabase Storage)
    # ------------------------------------------------------------------
    def save_evidence(
        self,
        *,
        actor: UserProfile,
        kind: EvidenceKind,
        bucket_name: str,
        safe_name: str,
        mime_type: str,
        content: bytes,
        duration_sec: Optional[float],
        checksum_sha256: str,
        vehicle_no: Optional[str],
        check_post_id: Optional[str],
        inspection_id: Optional[str],
        notes: Optional[str],
    ) -> EvidenceRecord:
        prefix = "doc" if kind == "document" else "pho" if kind == "vehicle_photo" else "vid"
        media_id = f"media-{prefix}-{uuid.uuid4().hex[:12]}"
        date_prefix = datetime.now(timezone.utc).strftime("%Y/%m/%d")
        norm_veh = normalize_vehicle_no(vehicle_no) if vehicle_no else None
        object_path = f"{date_prefix}/{norm_veh or 'unlinked'}/{media_id}_{safe_name}"

        self.admin_client.storage.from_(bucket_name).upload(
            path=object_path,
            file=content,
            file_options={"content-type": mime_type, "upsert": "false"},
        )

        res = self.admin_client.table("evidence_files").insert(
            {
                "id": media_id,
                "kind": kind,
                "bucket_name": bucket_name,
                "object_path": object_path,
                "file_name": safe_name,
                "mime_type": mime_type,
                "size_bytes": len(content),
                "duration_sec": duration_sec,
                "checksum_sha256": checksum_sha256,
                "vehicle_no": vehicle_no.upper() if vehicle_no else None,
                "check_post_id": check_post_id or actor.checkPostId,
                "inspection_id": inspection_id,
                "uploaded_by": actor.id,
                "notes": notes,
            }
        ).execute()
        rec = self._row_to_evidence(res.data[0])
        self.record_audit(
            actor_id=actor.id,
            actor_role=actor.role,
            action="evidence.uploaded",
            entity_type="evidence",
            entity_id=media_id,
            check_post_id=rec.checkPostId,
            details={"kind": kind, "bucket": bucket_name, "sizeBytes": len(content)},
        )
        return rec

    def get_evidence(self, media_id: str) -> Optional[EvidenceRecord]:
        res = (
            self.admin_client.table("evidence_files")
            .select("*")
            .eq("id", media_id)
            .execute()
        )
        return self._row_to_evidence(res.data[0]) if res.data else None

    def list_evidence_by_vehicle(self, vehicle_no: str) -> List[EvidenceRecord]:
        norm = normalize_vehicle_no(vehicle_no)
        res = (
            self.admin_client.table("evidence_files")
            .select("*")
            .eq("normalized_vehicle_no", norm)
            .order("created_at", desc=True)
            .execute()
        )
        return [self._row_to_evidence(r) for r in (res.data or [])]

    def list_evidence(self, uploaded_by: Optional[str] = None) -> List[EvidenceRecord]:
        q = self.admin_client.table("evidence_files").select("*").order("created_at", desc=True)
        if uploaded_by:
            q = q.eq("uploaded_by", uploaded_by)
        res = q.execute()
        return [self._row_to_evidence(r) for r in (res.data or [])]

    def create_evidence_download_url(
        self, actor: UserProfile, rec: EvidenceRecord, base_url: str
    ) -> Tuple[str, int]:
        ttl = self.settings.signed_url_ttl_seconds
        signed = self.admin_client.storage.from_(rec.bucketName).create_signed_url(
            rec.objectPath, ttl
        )
        url = signed.get("signedURL") or signed.get("signedUrl") or ""
        if not url:
            raise HTTPException(
                status_code=500, detail="Could not generate authorized download URL."
            )
        return url, ttl

    def read_evidence_bytes(self, rec: EvidenceRecord) -> bytes:
        return self.admin_client.storage.from_(rec.bucketName).download(rec.objectPath)
