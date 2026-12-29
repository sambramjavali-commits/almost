from __future__ import annotations

import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status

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
from app.security.auth import (
    create_download_token,
    create_local_access_token,
    decode_local_access_token,
    hash_password,
    verify_password,
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _days_ago_iso(days: int, hour: int, minute: int) -> str:
    dt = datetime.now(timezone.utc) - timedelta(days=days)
    return dt.replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat()


def _short_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


class InMemoryRepository:
    """Thread-safe local demonstration repository enforcing full RBAC and audit rules."""

    mode = "memory"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._lock = threading.RLock()
        self._evidence_dir: Path = settings.local_evidence_dir
        self._evidence_dir.mkdir(parents=True, exist_ok=True)

        self._users: Dict[str, UserProfile] = {}
        self._passwords: Dict[str, str] = {}
        self._email_to_user_id: Dict[str, str] = {}

        self._check_posts: Dict[str, CheckPost] = {}
        self._duty_assignments: Dict[str, DutyAssignment] = {}
        self._vehicles: Dict[str, Vehicle] = {}
        self._inspections: Dict[str, Inspection] = {}
        self._idempotency_map: Dict[str, Tuple[str, Optional[str]]] = {}
        self._incidents: Dict[str, Incident] = {}
        self._evidence: Dict[str, EvidenceRecord] = {}
        self._audit_logs: List[AuditLogEntry] = []
        self._ref_counters: Dict[int, int] = {}

        self._seed_demo_data()

    # ------------------------------------------------------------------
    # Seeding (strictly fictional demonstration data)
    # ------------------------------------------------------------------
    def _seed_demo_data(self) -> None:
        now = _utc_now_iso()
        demo_pw_hash = hash_password("DemoPass@123")

        check_posts = [
            CheckPost(
                id="cp-1",
                name="NH-206 Bypass Check Post, Shivamogga",
                lat=13.9368,
                lng=75.5624,
                policeStation="Shivamogga Rural PS",
                category="Highway",
                status="active",
                officerIds=["usr-off-1", "usr-vid-1"],
            ),
            CheckPost(
                id="cp-2",
                name="Paper Town Junction, Bhadravathi",
                lat=13.8489,
                lng=75.7042,
                policeStation="Bhadravathi Old Town PS",
                category="Inter-District",
                status="active",
                officerIds=["usr-off-2"],
            ),
            CheckPost(
                id="cp-3",
                name="Jog Road Entry Point, Sagara",
                lat=14.1674,
                lng=75.0298,
                policeStation="Sagara Town PS",
                category="Highway",
                status="active",
                officerIds=["usr-off-3"],
            ),
            CheckPost(
                id="cp-4",
                name="Haveri Link Road Post, Shikaripura",
                lat=14.2708,
                lng=75.3574,
                policeStation="Shikaripura Town PS",
                category="Inter-District",
                status="active",
                officerIds=["usr-off-4"],
            ),
            CheckPost(
                id="cp-5",
                name="Anavatti Cross Post, Soraba",
                lat=14.3792,
                lng=75.0951,
                policeStation="Soraba PS",
                category="Border",
                status="active",
                officerIds=["usr-off-5"],
            ),
            CheckPost(
                id="cp-6",
                name="Agumbe Ghat Approach, Thirthahalli",
                lat=13.6894,
                lng=75.2442,
                policeStation="Thirthahalli PS",
                category="Static Surveillance",
                status="active",
                officerIds=["usr-off-6"],
            ),
            CheckPost(
                id="cp-7",
                name="Kargal Bridge Post, Hosanagara",
                lat=14.0836,
                lng=74.9182,
                policeStation="Hosanagara PS",
                category="Town Entry",
                status="inactive",
                officerIds=["usr-off-7"],
            ),
        ]
        for cp in check_posts:
            self._check_posts[cp.id] = cp

        users = [
            UserProfile(id="usr-adm-1", name="Vikram Deshpande", email="admin@demo.invalid", role="admin", status="approved", badgeNo="ADM-001", createdAt=now, approvedAt=now),
            UserProfile(id="usr-sup-1", name="Anand Rao", email="supervisor1@demo.invalid", role="supervisor", status="approved", badgeNo="SUP-101", createdAt=now, approvedAt=now),
            UserProfile(id="usr-sup-2", name="Meenakshi Iyer", email="supervisor2@demo.invalid", role="supervisor", status="approved", badgeNo="SUP-102", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-1", name="Raghavendra Kulkarni", email="officer1@demo.invalid", role="officer", status="approved", checkPostId="cp-1", assignedCheckPostIds=["cp-1"], badgeNo="OFF-201", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-2", name="Manjula Shetty", email="officer2@demo.invalid", role="officer", status="approved", checkPostId="cp-2", assignedCheckPostIds=["cp-2"], badgeNo="OFF-202", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-3", name="Prakash Naik", email="officer3@demo.invalid", role="officer", status="approved", checkPostId="cp-3", assignedCheckPostIds=["cp-3"], badgeNo="OFF-203", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-4", name="Kavitha Gowda", email="officer4@demo.invalid", role="officer", status="approved", checkPostId="cp-4", assignedCheckPostIds=["cp-4"], badgeNo="OFF-204", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-5", name="Santosh Hegde", email="officer5@demo.invalid", role="officer", status="approved", checkPostId="cp-5", assignedCheckPostIds=["cp-5"], badgeNo="OFF-205", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-6", name="Deepa Bhat", email="officer6@demo.invalid", role="officer", status="approved", checkPostId="cp-6", assignedCheckPostIds=["cp-6"], badgeNo="OFF-206", createdAt=now, approvedAt=now),
            UserProfile(id="usr-off-7", name="Harish Patil", email="officer7@demo.invalid", role="officer", status="approved", checkPostId="cp-7", assignedCheckPostIds=["cp-7"], badgeNo="OFF-207", createdAt=now, approvedAt=now),
            UserProfile(id="usr-vid-1", name="Suresh Kamath", email="videographer1@demo.invalid", role="videographer", status="approved", checkPostId="cp-1", assignedCheckPostIds=["cp-1"], badgeNo="VID-301", createdAt=now, approvedAt=now),
        ]
        for u in users:
            self._users[u.id] = u
            self._passwords[u.id] = demo_pw_hash
            if u.email:
                self._email_to_user_id[u.email.lower()] = u.id
            if u.checkPostId:
                da_id = _short_id("da")
                self._duty_assignments[da_id] = DutyAssignment(
                    id=da_id,
                    userId=u.id,
                    checkPostId=u.checkPostId,
                    shiftLabel="General",
                    startsAt=now,
                    isActive=True,
                    assignedBy="usr-adm-1",
                )

        # Sample fictional inspections & incidents
        sample_ins_1 = Inspection(
            id="ins-demo-001",
            refNo=self._next_ref_no_unlocked(),
            checkPostId="cp-1",
            officerId="usr-off-1",
            createdAt=_days_ago_iso(0, 10, 15),
            vehicleNo="KA14MB1001",
            vehicleType="SUV",
            make="Mahindra Bolero",
            driver={"name": "Fictional Driver A", "phone": "+91-9000000011", "idType": "Simulated ID", "idNumber": "SIM-DL-1001"},
            passengers=[],
            purpose="Routine transit",
            destination="Shivamogga City",
            documents=[
                {"type": "rc", "number": "KA14-RC-1001", "status": "verified", "attachmentIds": []},
                {"type": "licence", "number": "KA14-DL-1001", "status": "verified", "attachmentIds": []},
            ],
            cashAmount=0,
            goods="Personal luggage",
            photos=[],
            photoIds=[],
            issues=[],
            remarks="Fictional cleared demonstration record.",
            result="cleared",
        )
        sample_ins_2 = Inspection(
            id="ins-demo-002",
            refNo=self._next_ref_no_unlocked(),
            checkPostId="cp-2",
            officerId="usr-off-2",
            createdAt=_days_ago_iso(0, 11, 30),
            vehicleNo="KA14TR2042",
            vehicleType="Goods Carrier",
            make="Tata Ace",
            driver={"name": "Fictional Driver B", "phone": "+91-9000000022", "idType": "Simulated ID", "idNumber": "SIM-DL-2042"},
            passengers=[{"name": "Fictional Helper B"}],
            purpose="Commercial delivery",
            destination="Bhadravathi",
            documents=[
                {"type": "rc", "number": "KA14-RC-2042", "status": "verified", "attachmentIds": []},
                {"type": "insurance", "number": "INS-SIM-2042", "status": "expired", "remarks": "Expired demo policy", "attachmentIds": []},
            ],
            cashAmount=18000,
            cashPurpose="Freight advance (demo)",
            goods="Hardware cartons",
            photos=[],
            photoIds=[],
            issues=["document_issue"],
            issueDescription="Simulated expired insurance document.",
            remarks="Document issue only; no violation escalated.",
            result="document_issue",
        )
        sample_ins_3 = Inspection(
            id="ins-demo-003",
            refNo=self._next_ref_no_unlocked(),
            checkPostId="cp-1",
            officerId="usr-off-1",
            createdAt=_days_ago_iso(1, 16, 40),
            vehicleNo="KA14CR3088",
            vehicleType="Car",
            make="Maruti Swift",
            driver={"name": "Fictional Driver C", "phone": "+91-9000000033", "idType": "Simulated ID", "idNumber": "SIM-DL-3088"},
            passengers=[],
            purpose="Inter-town travel",
            destination="Sagara",
            documents=[
                {"type": "rc", "number": "KA14-RC-3088", "status": "verified", "attachmentIds": []},
                {"type": "licence", "number": "KA14-DL-3088", "status": "verified", "attachmentIds": []},
            ],
            cashAmount=75000,
            cashPurpose="Unverified cash declaration (demo)",
            goods="Sealed envelope",
            photos=[],
            photoIds=[],
            issues=["cash"],
            issueDescription="Fictional high cash declaration pending supervisory review.",
            remarks="Escalated as suspected violation for human review.",
            result="suspected",
        )
        for ins in (sample_ins_1, sample_ins_2, sample_ins_3):
            self._inspections[ins.id] = ins
            self._upsert_vehicle_unlocked(ins.vehicleNo, ins.vehicleType, ins.make, ins.officerId)

        sample_inc = Incident(
            id="inc-demo-001",
            inspectionId="ins-demo-003",
            checkPostId="cp-1",
            category="cash",
            description="Fictional demonstration incident: cash above threshold awaiting supervisor verification.",
            evidence=["Simulated receipt log #DEMO-01"],
            status="reported",
            assignedTo="usr-sup-1",
            createdAt=_days_ago_iso(1, 16, 42),
            timeline=[
                TimelineEntry(
                    time=_days_ago_iso(1, 16, 42),
                    userId="usr-off-1",
                    action="Incident reported",
                    note="Logged as suspected violation pending authorized review.",
                )
            ],
        )
        self._incidents[sample_inc.id] = sample_inc

        self._record_audit_unlocked(
            actor_id="usr-adm-1",
            actor_role="admin",
            action="system.demo_seeded",
            entity_type="system",
            details={"message": "Initialized fictional demonstration dataset"},
        )

    def _next_ref_no_unlocked(self) -> str:
        year = datetime.now(timezone.utc).year
        next_seq = self._ref_counters.get(year, 0) + 1
        self._ref_counters[year] = next_seq
        return f"SHV-{year}-{next_seq:04d}"

    def _record_audit_unlocked(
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
        entry = AuditLogEntry(
            id=str(uuid.uuid4()),
            actorId=actor_id,
            actorRole=actor_role,
            action=action,
            entityType=entity_type,
            entityId=entity_id,
            checkPostId=check_post_id,
            details=details or {},
            ipAddress=ip_address,
            createdAt=_utc_now_iso(),
        )
        self._audit_logs.insert(0, entry)
        return entry

    def record_audit(self, **kwargs: Any) -> AuditLogEntry:
        with self._lock:
            return self._record_audit_unlocked(**kwargs)

    # ------------------------------------------------------------------
    # Authentication & Profiles
    # ------------------------------------------------------------------
    def register_user(self, payload: RegisterRequest, ip_address: Optional[str] = None) -> UserProfile:
        with self._lock:
            email_key = payload.email.lower()
            if email_key in self._email_to_user_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="An account with this email already exists.",
                )
            user_id = _short_id("usr")
            # SECURITY: Ignore any attempt to self-assign role or auto-approve.
            user = UserProfile(
                id=user_id,
                name=payload.fullName.strip(),
                email=email_key,
                role=None,
                requestedRole=payload.requestedRole,
                status="pending",
                checkPostId=None,
                assignedCheckPostIds=[],
                badgeNo=payload.badgeNo,
                phone=payload.phone,
                createdAt=_utc_now_iso(),
            )
            self._users[user_id] = user
            self._passwords[user_id] = hash_password(payload.password)
            self._email_to_user_id[email_key] = user_id
            self._record_audit_unlocked(
                actor_id=user_id,
                actor_role="pending",
                action="auth.register",
                entity_type="profile",
                entity_id=user_id,
                details={"email": email_key, "requestedRole": payload.requestedRole},
                ip_address=ip_address,
            )
            return user.model_copy(deep=True)

    def authenticate(
        self, email: str, password: str, ip_address: Optional[str] = None
    ) -> Tuple[UserProfile, str]:
        with self._lock:
            user_id = self._email_to_user_id.get(email.strip().lower())
            if not user_id or not verify_password(password, self._passwords.get(user_id, "")):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid email or password.",
                )
            user = self._users[user_id].model_copy(deep=True)
            token = create_local_access_token(user, self.settings)
            self._record_audit_unlocked(
                actor_id=user.id,
                actor_role=user.role or user.status,
                action="auth.login",
                entity_type="profile",
                entity_id=user.id,
                ip_address=ip_address,
            )
            return user, token

    def verify_access_token(self, token: str, settings: Settings) -> Optional[UserProfile]:
        payload = decode_local_access_token(token, settings)
        user_id = payload.get("sub")
        with self._lock:
            user = self._users.get(user_id)
            return user.model_copy(deep=True) if user else None

    def get_user(self, user_id: str) -> Optional[UserProfile]:
        with self._lock:
            u = self._users.get(user_id)
            return u.model_copy(deep=True) if u else None

    def list_users(self, status_filter: Optional[str] = None) -> List[UserProfile]:
        with self._lock:
            users = list(self._users.values())
            if status_filter:
                users = [u for u in users if u.status == status_filter]
            return [u.model_copy(deep=True) for u in users]

    def update_own_profile(self, user_id: str, patch: ProfileSelfUpdate) -> UserProfile:
        with self._lock:
            existing = self._users.get(user_id)
            if not existing:
                raise HTTPException(status_code=404, detail="User profile not found.")
            data = existing.model_dump()
            if patch.name is not None:
                data["name"] = patch.name.strip()
            if patch.phone is not None:
                data["phone"] = patch.phone.strip() or None
            if patch.badgeNo is not None:
                data["badgeNo"] = patch.badgeNo.strip() or None
            updated = UserProfile(**data)
            self._users[user_id] = updated
            self._record_audit_unlocked(
                actor_id=user_id,
                actor_role=updated.role or updated.status,
                action="profile.update_self",
                entity_type="profile",
                entity_id=user_id,
                details=patch.model_dump(exclude_none=True),
            )
            return updated.model_copy(deep=True)

    def _assert_not_removing_last_admin_unlocked(
        self, target: UserProfile, next_role: Optional[UserRole], next_status: str
    ) -> None:
        if target.role == "admin" and target.status == "approved":
            if next_role != "admin" or next_status != "approved":
                other_admins = [
                    u
                    for u in self._users.values()
                    if u.id != target.id and u.role == "admin" and u.status == "approved"
                ]
                if not other_admins:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Cannot demote or suspend the last approved administrator.",
                    )

    def _sync_user_post_unlocked(self, user_id: str, next_post_id: Optional[str], actor_id: str) -> None:
        if next_post_id and next_post_id not in self._check_posts:
            raise HTTPException(status_code=404, detail="Referenced check post does not exist.")

        user = self._users[user_id]
        for cp_id, cp in list(self._check_posts.items()):
            ids = [uid for uid in cp.officerIds if uid != user_id]
            if cp_id == next_post_id:
                ids.append(user_id)
            if ids != cp.officerIds:
                self._check_posts[cp_id] = cp.model_copy(update={"officerIds": ids})

        # Sync duty_assignments
        now = _utc_now_iso()
        for da_id, da in list(self._duty_assignments.items()):
            if da.userId == user_id and da.isActive and da.checkPostId != next_post_id:
                self._duty_assignments[da_id] = da.model_copy(update={"isActive": False, "endsAt": now})

        if next_post_id:
            already_active = any(
                da.userId == user_id and da.checkPostId == next_post_id and da.isActive
                for da in self._duty_assignments.values()
            )
            if not already_active:
                da_id = _short_id("da")
                self._duty_assignments[da_id] = DutyAssignment(
                    id=da_id,
                    userId=user_id,
                    checkPostId=next_post_id,
                    shiftLabel="General",
                    startsAt=now,
                    isActive=True,
                    assignedBy=actor_id,
                )

        self._users[user_id] = user.model_copy(
            update={
                "checkPostId": next_post_id,
                "assignedCheckPostIds": [next_post_id] if next_post_id else [],
            }
        )

    def approve_user(
        self,
        admin: UserProfile,
        target_user_id: str,
        role: UserRole,
        check_post_id: Optional[str] = None,
        shift_label: str = "General",
    ) -> UserProfile:
        with self._lock:
            target = self._users.get(target_user_id)
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")
            if target.id == admin.id and target.status == "pending":
                raise HTTPException(
                    status_code=403, detail="Users cannot approve their own accounts."
                )
            now = _utc_now_iso()
            updated = target.model_copy(
                update={
                    "role": role,
                    "status": "approved",
                    "rejectionReason": None,
                    "approvedBy": admin.id,
                    "approvedAt": now,
                }
            )
            self._users[target_user_id] = updated
            if check_post_id is not None:
                self._sync_user_post_unlocked(target_user_id, check_post_id, admin.id)
                if check_post_id:
                    for da_id, da in self._duty_assignments.items():
                        if da.userId == target_user_id and da.checkPostId == check_post_id and da.isActive:
                            self._duty_assignments[da_id] = da.model_copy(update={"shiftLabel": shift_label})
            self._record_audit_unlocked(
                actor_id=admin.id,
                actor_role=admin.role,
                action="admin.user_approved",
                entity_type="profile",
                entity_id=target_user_id,
                check_post_id=check_post_id,
                details={"role": role, "shiftLabel": shift_label},
            )
            return self._users[target_user_id].model_copy(deep=True)

    def reject_user(self, admin: UserProfile, target_user_id: str, reason: str) -> UserProfile:
        with self._lock:
            target = self._users.get(target_user_id)
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")
            self._assert_not_removing_last_admin_unlocked(target, target.role, "rejected")
            updated = target.model_copy(
                update={"status": "rejected", "rejectionReason": reason.strip()}
            )
            self._users[target_user_id] = updated
            self._record_audit_unlocked(
                actor_id=admin.id,
                actor_role=admin.role,
                action="admin.user_rejected",
                entity_type="profile",
                entity_id=target_user_id,
                details={"reason": reason.strip()},
            )
            return updated.model_copy(deep=True)

    def admin_update_user(
        self, admin: UserProfile, target_user_id: str, patch: AdminUserUpdate
    ) -> UserProfile:
        with self._lock:
            target = self._users.get(target_user_id)
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")
            fields_set = patch.model_fields_set
            next_role = patch.role if "role" in fields_set else target.role
            next_status = patch.status if "status" in fields_set else target.status

            if target.id == admin.id and next_role != "admin":
                raise HTTPException(
                    status_code=400, detail="Administrators cannot demote themselves."
                )
            self._assert_not_removing_last_admin_unlocked(target, next_role, next_status)

            data = target.model_dump()
            if "name" in fields_set and patch.name:
                data["name"] = patch.name.strip()
            if "role" in fields_set:
                data["role"] = patch.role
            if "status" in fields_set and patch.status:
                data["status"] = patch.status
                if patch.status == "approved" and not data.get("approvedAt"):
                    data["approvedAt"] = _utc_now_iso()
                    data["approvedBy"] = admin.id
            if "badgeNo" in fields_set:
                data["badgeNo"] = patch.badgeNo
            if "phone" in fields_set:
                data["phone"] = patch.phone

            self._users[target_user_id] = UserProfile(**data)
            if "checkPostId" in fields_set:
                self._sync_user_post_unlocked(
                    target_user_id, patch.checkPostId or None, admin.id
                )

            self._record_audit_unlocked(
                actor_id=admin.id,
                actor_role=admin.role,
                action="admin.user_updated",
                entity_type="profile",
                entity_id=target_user_id,
                details=patch.model_dump(exclude_unset=True),
            )
            return self._users[target_user_id].model_copy(deep=True)

    # ------------------------------------------------------------------
    # Check Posts & Duty Assignments
    # ------------------------------------------------------------------
    def list_check_posts(self) -> List[CheckPost]:
        with self._lock:
            return [cp.model_copy(deep=True) for cp in self._check_posts.values()]

    def get_check_post(self, cp_id: str) -> Optional[CheckPost]:
        with self._lock:
            cp = self._check_posts.get(cp_id)
            return cp.model_copy(deep=True) if cp else None

    def create_check_post(self, admin: UserProfile, payload: CheckPostCreate) -> CheckPost:
        with self._lock:
            cp_id = payload.id or _short_id("cp")
            if cp_id in self._check_posts:
                raise HTTPException(status_code=409, detail="Check post ID already exists.")
            officer_ids = list(dict.fromkeys(payload.officerIds))
            cp = CheckPost(
                id=cp_id,
                name=payload.name,
                lat=payload.lat,
                lng=payload.lng,
                policeStation=payload.policeStation,
                category=payload.category,
                status=payload.status,
                description=payload.description,
                officerIds=[],
            )
            self._check_posts[cp_id] = cp
            for uid in officer_ids:
                if uid in self._users:
                    self._sync_user_post_unlocked(uid, cp_id, admin.id)
            self._record_audit_unlocked(
                actor_id=admin.id,
                actor_role=admin.role,
                action="checkpost.created",
                entity_type="check_post",
                entity_id=cp_id,
                check_post_id=cp_id,
                details={"name": cp.name, "officerIds": officer_ids},
            )
            return self._check_posts[cp_id].model_copy(deep=True)

    def update_check_post(
        self, admin: UserProfile, cp_id: str, patch: CheckPostUpdate
    ) -> CheckPost:
        with self._lock:
            existing = self._check_posts.get(cp_id)
            if not existing:
                raise HTTPException(status_code=404, detail="Check post not found.")
            fields_set = patch.model_fields_set
            data = existing.model_dump()
            for k in ("name", "lat", "lng", "policeStation", "category", "status", "description"):
                if k in fields_set and getattr(patch, k) is not None:
                    data[k] = getattr(patch, k)
            self._check_posts[cp_id] = CheckPost(**data)

            if "officerIds" in fields_set and patch.officerIds is not None:
                target_ids = set(patch.officerIds)
                for uid in list(existing.officerIds):
                    if uid not in target_ids and uid in self._users:
                        self._sync_user_post_unlocked(uid, None, admin.id)
                for uid in target_ids:
                    if uid in self._users:
                        self._sync_user_post_unlocked(uid, cp_id, admin.id)

            self._record_audit_unlocked(
                actor_id=admin.id,
                actor_role=admin.role,
                action="checkpost.updated",
                entity_type="check_post",
                entity_id=cp_id,
                check_post_id=cp_id,
                details=patch.model_dump(exclude_unset=True),
            )
            return self._check_posts[cp_id].model_copy(deep=True)

    def list_duty_assignments(
        self, check_post_id: Optional[str] = None, active_only: bool = True
    ) -> List[DutyAssignment]:
        with self._lock:
            items = list(self._duty_assignments.values())
            if check_post_id:
                items = [d for d in items if d.checkPostId == check_post_id]
            if active_only:
                items = [d for d in items if d.isActive]
            return [d.model_copy(deep=True) for d in items]

    def assign_duty(
        self, admin: UserProfile, check_post_id: str, payload: DutyAssignmentCreate
    ) -> DutyAssignment:
        with self._lock:
            if check_post_id not in self._check_posts:
                raise HTTPException(status_code=404, detail="Check post not found.")
            target = self._users.get(payload.userId)
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")
            if target.status != "approved":
                raise HTTPException(
                    status_code=400, detail="Only approved users can be assigned to duty."
                )
            self._sync_user_post_unlocked(payload.userId, check_post_id, admin.id)
            for da_id, da in self._duty_assignments.items():
                if da.userId == payload.userId and da.checkPostId == check_post_id and da.isActive:
                    updated = da.model_copy(
                        update={
                            "shiftLabel": payload.shiftLabel,
                            "startsAt": payload.startsAt or da.startsAt,
                            "endsAt": payload.endsAt,
                        }
                    )
                    self._duty_assignments[da_id] = updated
                    self._record_audit_unlocked(
                        actor_id=admin.id,
                        actor_role=admin.role,
                        action="duty.assigned",
                        entity_type="duty_assignment",
                        entity_id=da_id,
                        check_post_id=check_post_id,
                        details={"userId": payload.userId, "shiftLabel": payload.shiftLabel},
                    )
                    return updated.model_copy(deep=True)
            raise HTTPException(status_code=500, detail="Failed to create duty assignment.")

    # ------------------------------------------------------------------
    # Vehicles
    # ------------------------------------------------------------------
    def _upsert_vehicle_unlocked(
        self, vehicle_no: str, vehicle_type: str, make: str, actor_id: Optional[str]
    ) -> Vehicle:
        norm = normalize_vehicle_no(vehicle_no)
        existing = self._vehicles.get(norm)
        now = _utc_now_iso()
        if existing:
            return existing
        veh = Vehicle(
            id=_short_id("veh"),
            vehicleNo=vehicle_no.upper(),
            normalizedVehicleNo=norm,
            vehicleType=vehicle_type,  # type: ignore[arg-type]
            make=make,
            registeredBy=actor_id,
            createdAt=now,
            updatedAt=now,
        )
        self._vehicles[norm] = veh
        return veh

    def list_vehicles(self, query: Optional[str] = None) -> List[Vehicle]:
        with self._lock:
            items = list(self._vehicles.values())
            if query:
                norm_q = normalize_vehicle_no(query)
                items = [
                    v
                    for v in items
                    if norm_q in v.normalizedVehicleNo or query.lower() in v.make.lower()
                ]
            return [v.model_copy(deep=True) for v in items]

    def create_vehicle(self, actor: UserProfile, payload: VehicleCreate) -> Vehicle:
        with self._lock:
            norm = normalize_vehicle_no(payload.vehicleNo)
            now = _utc_now_iso()
            existing = self._vehicles.get(norm)
            if existing:
                updated = existing.model_copy(
                    update={
                        "vehicleType": payload.vehicleType,
                        "make": payload.make or existing.make,
                        "color": payload.color or existing.color,
                        "ownerName": payload.ownerName or existing.ownerName,
                        "ownerPhone": payload.ownerPhone or existing.ownerPhone,
                        "notes": payload.notes or existing.notes,
                        "updatedAt": now,
                    }
                )
                self._vehicles[norm] = updated
                self._record_audit_unlocked(
                    actor_id=actor.id,
                    actor_role=actor.role,
                    action="vehicle.updated",
                    entity_type="vehicle",
                    entity_id=updated.id,
                    details={"vehicleNo": updated.normalizedVehicleNo},
                )
                return updated.model_copy(deep=True)
            veh = Vehicle(
                id=_short_id("veh"),
                vehicleNo=payload.vehicleNo.upper(),
                normalizedVehicleNo=norm,
                vehicleType=payload.vehicleType,
                make=payload.make,
                color=payload.color,
                ownerName=payload.ownerName,
                ownerPhone=payload.ownerPhone,
                notes=payload.notes,
                registeredBy=actor.id,
                createdAt=now,
                updatedAt=now,
            )
            self._vehicles[norm] = veh
            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="vehicle.created",
                entity_type="vehicle",
                entity_id=veh.id,
                details={"vehicleNo": veh.normalizedVehicleNo},
            )
            return veh.model_copy(deep=True)

    def get_vehicle_by_no(self, vehicle_no: str) -> Optional[Vehicle]:
        with self._lock:
            v = self._vehicles.get(normalize_vehicle_no(vehicle_no))
            return v.model_copy(deep=True) if v else None

    def update_vehicle(self, actor: UserProfile, vehicle_no: str, patch: VehicleUpdate) -> Vehicle:
        with self._lock:
            norm = normalize_vehicle_no(vehicle_no)
            existing = self._vehicles.get(norm)
            if not existing:
                raise HTTPException(status_code=404, detail="Vehicle not found.")
            data = existing.model_dump()
            for k, v in patch.model_dump(exclude_unset=True).items():
                data[k] = v
            data["updatedAt"] = _utc_now_iso()
            updated = Vehicle(**data)
            self._vehicles[norm] = updated
            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="vehicle.updated",
                entity_type="vehicle",
                entity_id=updated.id,
                details=patch.model_dump(exclude_unset=True),
            )
            return updated.model_copy(deep=True)

    # ------------------------------------------------------------------
    # Inspections & Incidents
    # ------------------------------------------------------------------
    def list_inspections(self) -> List[Inspection]:
        with self._lock:
            items = sorted(
                self._inspections.values(),
                key=lambda i: i.createdAt,
                reverse=True,
            )
            return [i.model_copy(deep=True) for i in items]

    def get_inspection(self, ins_id: str) -> Optional[Inspection]:
        with self._lock:
            ins = self._inspections.get(ins_id)
            return ins.model_copy(deep=True) if ins else None

    def submit_inspection(
        self,
        actor: UserProfile,
        ins_payload: InspectionCreate,
        inc_payload: Optional[NestedIncidentCreate] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[Inspection, Optional[Incident]]:
        with self._lock:
            if idempotency_key and idempotency_key in self._idempotency_map:
                prev_ins_id, prev_inc_id = self._idempotency_map[idempotency_key]
                return (
                    self._inspections[prev_ins_id].model_copy(deep=True),
                    self._incidents[prev_inc_id].model_copy(deep=True) if prev_inc_id else None,
                )

            if ins_payload.checkPostId not in self._check_posts:
                raise HTTPException(status_code=404, detail="Check post not found.")

            now = _utc_now_iso()
            ins_id = _short_id("ins")
            ref_no = self._next_ref_no_unlocked()

            self._upsert_vehicle_unlocked(
                ins_payload.vehicleNo, ins_payload.vehicleType, ins_payload.make, actor.id
            )

            inspection = Inspection(
                id=ins_id,
                refNo=ref_no,
                checkPostId=ins_payload.checkPostId,
                officerId=actor.id,
                createdAt=now,
                vehicleNo=ins_payload.vehicleNo.upper(),
                vehicleType=ins_payload.vehicleType,
                make=ins_payload.make,
                driver=ins_payload.driver,
                passengers=ins_payload.passengers,
                purpose=ins_payload.purpose,
                destination=ins_payload.destination,
                documents=ins_payload.documents,
                cashAmount=ins_payload.cashAmount,
                cashPurpose=ins_payload.cashPurpose,
                goods=ins_payload.goods,
                photos=ins_payload.photos,
                photoIds=ins_payload.photoIds,
                videoId=ins_payload.videoId,
                issues=ins_payload.issues,
                issueDescription=ins_payload.issueDescription,
                overrideReason=ins_payload.overrideReason,
                remarks=ins_payload.remarks,
                result=ins_payload.result,
            )
            self._inspections[ins_id] = inspection

            incident: Optional[Incident] = None
            if inc_payload is not None:
                inc_id = _short_id("inc")
                incident = Incident(
                    id=inc_id,
                    inspectionId=ins_id,
                    checkPostId=inspection.checkPostId,
                    category=inc_payload.category,
                    description=inc_payload.description,
                    evidence=inc_payload.evidence,
                    status=inc_payload.status,
                    assignedTo=inc_payload.assignedTo,
                    createdAt=now,
                    timeline=[
                        TimelineEntry(
                            time=now,
                            userId=actor.id,
                            action="Incident reported",
                            note="Logged as suspected violation pending officer review.",
                        )
                    ],
                )
                self._incidents[inc_id] = incident

            # Link uploaded evidence IDs to this inspection/incident
            referenced_ids = set(inspection.photoIds)
            if inspection.videoId:
                referenced_ids.add(inspection.videoId)
            for doc in inspection.documents:
                referenced_ids.update(doc.attachmentIds)
            for media_id in referenced_ids:
                if media_id in self._evidence:
                    self._evidence[media_id] = self._evidence[media_id].model_copy(
                        update={
                            "inspectionId": ins_id,
                            "incidentId": incident.id if incident else None,
                            "checkPostId": inspection.checkPostId,
                            "vehicleNo": inspection.vehicleNo,
                            "normalizedVehicleNo": normalize_vehicle_no(inspection.vehicleNo),
                        }
                    )

            if idempotency_key:
                self._idempotency_map[idempotency_key] = (
                    ins_id,
                    incident.id if incident else None,
                )

            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="inspection.submitted",
                entity_type="inspection",
                entity_id=ins_id,
                check_post_id=inspection.checkPostId,
                details={
                    "refNo": ref_no,
                    "vehicleNo": inspection.vehicleNo,
                    "result": inspection.result,
                    "incidentId": incident.id if incident else None,
                },
            )
            return inspection.model_copy(deep=True), (
                incident.model_copy(deep=True) if incident else None
            )

    def list_incidents(self) -> List[Incident]:
        with self._lock:
            items = sorted(
                self._incidents.values(),
                key=lambda i: i.createdAt,
                reverse=True,
            )
            return [i.model_copy(deep=True) for i in items]

    def get_incident(self, inc_id: str) -> Optional[Incident]:
        with self._lock:
            inc = self._incidents.get(inc_id)
            return inc.model_copy(deep=True) if inc else None

    def create_incident(self, actor: UserProfile, payload: IncidentCreate) -> Incident:
        with self._lock:
            if payload.inspectionId not in self._inspections:
                raise HTTPException(status_code=404, detail="Linked inspection not found.")
            if payload.checkPostId not in self._check_posts:
                raise HTTPException(status_code=404, detail="Check post not found.")
            now = _utc_now_iso()
            inc_id = _short_id("inc")
            incident = Incident(
                id=inc_id,
                inspectionId=payload.inspectionId,
                checkPostId=payload.checkPostId,
                category=payload.category,
                description=payload.description,
                evidence=payload.evidence,
                status="reported",
                assignedTo=payload.assignedTo,
                createdAt=now,
                timeline=[
                    TimelineEntry(
                        time=now,
                        userId=actor.id,
                        action="Incident reported",
                        note="Logged as suspected violation pending officer review.",
                    )
                ],
            )
            self._incidents[inc_id] = incident
            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="incident.created",
                entity_type="incident",
                entity_id=inc_id,
                check_post_id=incident.checkPostId,
                details={"category": incident.category, "inspectionId": incident.inspectionId},
            )
            return incident.model_copy(deep=True)

    def update_incident(
        self, actor: UserProfile, inc_id: str, patch: IncidentUpdate
    ) -> Incident:
        with self._lock:
            existing = self._incidents.get(inc_id)
            if not existing:
                raise HTTPException(status_code=404, detail="Incident not found.")
            now = _utc_now_iso()
            fields_set = patch.model_fields_set
            data = existing.model_dump()
            timeline = list(existing.timeline)

            if "assignedTo" in fields_set and patch.assignedTo != existing.assignedTo:
                data["assignedTo"] = patch.assignedTo or None
                if not patch.timelineEntry:
                    assignee_name = (
                        self._users[patch.assignedTo].name
                        if patch.assignedTo and patch.assignedTo in self._users
                        else patch.assignedTo or "Unassigned"
                    )
                    timeline.append(
                        TimelineEntry(
                            time=now,
                            userId=actor.id,
                            action=f"Assigned to {assignee_name}"
                            if patch.assignedTo
                            else "Assignment cleared",
                        )
                    )

            if "status" in fields_set and patch.status and patch.status != existing.status:
                data["status"] = patch.status
                if not patch.timelineEntry:
                    timeline.append(
                        TimelineEntry(
                            time=now,
                            userId=actor.id,
                            action=f"Status changed to {patch.status}",
                            note=patch.closureReason,
                        )
                    )

            if "description" in fields_set and patch.description is not None:
                data["description"] = patch.description
            if "evidence" in fields_set and patch.evidence is not None:
                data["evidence"] = patch.evidence

            if patch.timelineEntry:
                timeline.append(
                    TimelineEntry(
                        time=now,
                        userId=actor.id,
                        action=patch.timelineEntry.action,
                        note=patch.timelineEntry.note,
                    )
                )

            data["timeline"] = [t.model_dump() if isinstance(t, TimelineEntry) else t for t in timeline]
            updated = Incident(**data)
            self._incidents[inc_id] = updated

            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="incident.updated",
                entity_type="incident",
                entity_id=inc_id,
                check_post_id=updated.checkPostId,
                details=patch.model_dump(exclude_unset=True),
            )
            return updated.model_copy(deep=True)

    # ------------------------------------------------------------------
    # Evidence (stored privately on disk, never public URLs)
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
        with self._lock:
            prefix = "doc" if kind == "document" else "pho" if kind == "vehicle_photo" else "vid"
            media_id = f"media-{prefix}-{uuid.uuid4().hex[:12]}"
            date_prefix = datetime.now(timezone.utc).strftime("%Y/%m/%d")
            norm_veh = normalize_vehicle_no(vehicle_no) if vehicle_no else None
            object_path = f"{date_prefix}/{norm_veh or 'unlinked'}/{media_id}_{safe_name}"

            bucket_dir = self._evidence_dir / bucket_name
            target_path = (bucket_dir / object_path).resolve()
            # Path traversal guard
            if not str(target_path).startswith(str(bucket_dir.resolve())):
                raise HTTPException(status_code=400, detail="Invalid storage path.")
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(content)

            rec = EvidenceRecord(
                id=media_id,
                kind=kind,
                bucketName=bucket_name,
                objectPath=object_path,
                fileName=safe_name,
                mimeType=mime_type,
                sizeBytes=len(content),
                durationSec=duration_sec,
                checksumSha256=checksum_sha256,
                vehicleNo=vehicle_no.upper() if vehicle_no else None,
                normalizedVehicleNo=norm_veh,
                checkPostId=check_post_id or actor.checkPostId,
                inspectionId=inspection_id,
                uploadedBy=actor.id,
                notes=notes,
                createdAt=_utc_now_iso(),
            )
            self._evidence[media_id] = rec
            self._record_audit_unlocked(
                actor_id=actor.id,
                actor_role=actor.role,
                action="evidence.uploaded",
                entity_type="evidence",
                entity_id=media_id,
                check_post_id=rec.checkPostId,
                details={
                    "kind": kind,
                    "bucket": bucket_name,
                    "fileName": safe_name,
                    "sizeBytes": len(content),
                    "vehicleNo": norm_veh,
                },
            )
            return rec.model_copy(deep=True)

    def get_evidence(self, media_id: str) -> Optional[EvidenceRecord]:
        with self._lock:
            rec = self._evidence.get(media_id)
            return rec.model_copy(deep=True) if rec else None

    def list_evidence_by_vehicle(self, vehicle_no: str) -> List[EvidenceRecord]:
        norm = normalize_vehicle_no(vehicle_no)
        with self._lock:
            return [
                r.model_copy(deep=True)
                for r in sorted(
                    self._evidence.values(), key=lambda x: x.createdAt, reverse=True
                )
                if r.normalizedVehicleNo == norm
            ]

    def list_evidence(self, uploaded_by: Optional[str] = None) -> List[EvidenceRecord]:
        with self._lock:
            items = sorted(self._evidence.values(), key=lambda x: x.createdAt, reverse=True)
            if uploaded_by:
                items = [i for i in items if i.uploadedBy == uploaded_by]
            return [r.model_copy(deep=True) for r in items]

    def create_evidence_download_url(
        self, actor: UserProfile, rec: EvidenceRecord, base_url: str
    ) -> Tuple[str, int]:
        token = create_download_token(rec.id, actor.id, self.settings)
        url = f"{base_url.rstrip('/')}/api/evidence/{rec.id}/stream?token={token}"
        return url, self.settings.signed_url_ttl_seconds

    def read_evidence_bytes(self, rec: EvidenceRecord) -> bytes:
        bucket_dir = (self._evidence_dir / rec.bucketName).resolve()
        target = (bucket_dir / rec.objectPath).resolve()
        if not str(target).startswith(str(bucket_dir)) or not target.exists():
            raise HTTPException(status_code=404, detail="Evidence file not found.")
        return target.read_bytes()

    # ------------------------------------------------------------------
    # Audit Logs
    # ------------------------------------------------------------------
    def list_audit_logs(self, limit: int = 100) -> List[AuditLogEntry]:
        with self._lock:
            return [a.model_copy(deep=True) for a in self._audit_logs[: max(1, min(limit, 500))]]
