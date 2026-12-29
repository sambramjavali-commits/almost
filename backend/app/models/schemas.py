from __future__ import annotations

import re
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

UserRole = Literal["videographer", "officer", "supervisor", "admin"]
AccountStatus = Literal["pending", "approved", "rejected", "suspended"]
CheckPostStatus = Literal["active", "inactive"]
CheckPostCategory = Literal[
    "Static Surveillance",
    "Highway",
    "Inter-District",
    "Border",
    "Town Entry",
]
DocumentType = Literal["licence", "rc", "insurance", "other"]
DocumentStatus = Literal["verified", "missing", "expired", "mismatch"]
VehicleType = Literal[
    "Car",
    "SUV",
    "Two-Wheeler",
    "Auto-Rickshaw",
    "Goods Carrier",
    "Truck",
    "Bus",
    "Other",
]
InspectionResult = Literal["cleared", "document_issue", "suspected"]
IncidentCategory = Literal["cash", "liquor", "drugs", "weapons", "other"]
InspectionIssueType = Literal["document_issue", "cash", "liquor", "drugs", "weapons", "other"]
IncidentStatus = Literal["reported", "acknowledged", "investigating", "closed"]
EvidenceKind = Literal["document", "vehicle_photo", "video"]
ReportType = Literal["checkposts", "vehicles", "issues", "cash", "incidents"]


def normalize_vehicle_no(value: str) -> str:
    return re.sub(r"[\s\-]+", "", (value or "").upper())


# ---------------------------------------------------------------------------
# Auth & User Profiles
# ---------------------------------------------------------------------------
class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=8, max_length=128)
    fullName: str = Field(min_length=2, max_length=120)
    badgeNo: Optional[str] = Field(default=None, max_length=60)
    phone: Optional[str] = Field(default=None, max_length=30)
    requestedRole: Optional[UserRole] = None

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if "@" not in cleaned or "." not in cleaned.split("@")[-1]:
            raise ValueError("Enter a valid email address.")
        return cleaned


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def strip_email(cls, v: str) -> str:
        return v.strip().lower()


class UserProfile(BaseModel):
    id: str
    name: str
    email: Optional[str] = None
    role: Optional[UserRole] = None
    requestedRole: Optional[UserRole] = None
    status: AccountStatus = "pending"
    checkPostId: Optional[str] = None
    assignedCheckPostIds: List[str] = Field(default_factory=list)
    badgeNo: Optional[str] = None
    phone: Optional[str] = None
    rejectionReason: Optional[str] = None
    approvedBy: Optional[str] = None
    approvedAt: Optional[str] = None
    createdAt: Optional[str] = None


class AuthResponse(BaseModel):
    accessToken: str
    tokenType: str = "bearer"
    expiresIn: int
    user: UserProfile
    mode: str


class ProfileSelfUpdate(BaseModel):
    """Fields a user may safely update on their own profile (never role/status/checkPostId)."""

    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=30)
    badgeNo: Optional[str] = Field(default=None, max_length=60)


class AdminApproveRequest(BaseModel):
    role: UserRole
    checkPostId: Optional[str] = None
    shiftLabel: Optional[str] = "General"


class AdminRejectRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class AdminUserUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    role: Optional[UserRole] = None
    status: Optional[AccountStatus] = None
    checkPostId: Optional[str] = None
    badgeNo: Optional[str] = None
    phone: Optional[str] = None


# ---------------------------------------------------------------------------
# Check Posts & Duty Assignments
# ---------------------------------------------------------------------------
class CheckPost(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    policeStation: str
    category: CheckPostCategory
    status: CheckPostStatus
    description: Optional[str] = None
    officerIds: List[str] = Field(default_factory=list)


class CheckPostCreate(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=2, max_length=180)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    policeStation: str = Field(min_length=2, max_length=120)
    category: CheckPostCategory = "Static Surveillance"
    status: CheckPostStatus = "active"
    description: Optional[str] = None
    officerIds: List[str] = Field(default_factory=list)


class CheckPostUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=180)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    policeStation: Optional[str] = Field(default=None, min_length=2, max_length=120)
    category: Optional[CheckPostCategory] = None
    status: Optional[CheckPostStatus] = None
    description: Optional[str] = None
    officerIds: Optional[List[str]] = None


class DutyAssignment(BaseModel):
    id: str
    userId: str
    checkPostId: str
    shiftLabel: str = "General"
    startsAt: str
    endsAt: Optional[str] = None
    isActive: bool = True
    assignedBy: Optional[str] = None


class DutyAssignmentCreate(BaseModel):
    userId: str
    shiftLabel: str = "General"
    startsAt: Optional[str] = None
    endsAt: Optional[str] = None


# ---------------------------------------------------------------------------
# Vehicles
# ---------------------------------------------------------------------------
class Vehicle(BaseModel):
    id: str
    vehicleNo: str
    normalizedVehicleNo: str
    vehicleType: VehicleType
    make: str = ""
    color: Optional[str] = None
    ownerName: Optional[str] = None
    ownerPhone: Optional[str] = None
    notes: Optional[str] = None
    registeredBy: Optional[str] = None
    createdAt: str
    updatedAt: Optional[str] = None


class VehicleCreate(BaseModel):
    vehicleNo: str = Field(min_length=4, max_length=32)
    vehicleType: VehicleType = "Car"
    make: str = ""
    color: Optional[str] = None
    ownerName: Optional[str] = None
    ownerPhone: Optional[str] = None
    notes: Optional[str] = None


class VehicleUpdate(BaseModel):
    vehicleType: Optional[VehicleType] = None
    make: Optional[str] = None
    color: Optional[str] = None
    ownerName: Optional[str] = None
    ownerPhone: Optional[str] = None
    notes: Optional[str] = None


# ---------------------------------------------------------------------------
# Inspections & Incidents
# ---------------------------------------------------------------------------
class Person(BaseModel):
    name: str
    phone: Optional[str] = None
    idType: Optional[str] = None
    idNumber: Optional[str] = None


class DocumentCheck(BaseModel):
    type: DocumentType
    number: str = ""
    expiryDate: Optional[str] = None
    status: DocumentStatus = "verified"
    remarks: Optional[str] = None
    attachmentIds: List[str] = Field(default_factory=list)


class TimelineEntry(BaseModel):
    time: str
    userId: str
    action: str
    note: Optional[str] = None


class Inspection(BaseModel):
    id: str
    refNo: str
    checkPostId: str
    officerId: str
    createdAt: str
    vehicleNo: str
    vehicleType: VehicleType
    make: str
    driver: Person
    passengers: List[Person] = Field(default_factory=list)
    purpose: str
    destination: str
    documents: List[DocumentCheck] = Field(default_factory=list)
    cashAmount: float = 0
    cashPurpose: Optional[str] = None
    goods: str = ""
    photos: List[str] = Field(default_factory=list)
    photoIds: List[str] = Field(default_factory=list)
    videoId: Optional[str] = None
    issues: List[InspectionIssueType] = Field(default_factory=list)
    issueDescription: Optional[str] = None
    overrideReason: Optional[str] = None
    remarks: str = ""
    result: InspectionResult = "cleared"


class InspectionCreate(BaseModel):
    checkPostId: str
    vehicleNo: str = Field(min_length=4, max_length=32)
    vehicleType: VehicleType = "Car"
    make: str = ""
    driver: Person
    passengers: List[Person] = Field(default_factory=list)
    purpose: str = ""
    destination: str = ""
    documents: List[DocumentCheck] = Field(default_factory=list)
    cashAmount: float = Field(default=0, ge=0)
    cashPurpose: Optional[str] = None
    goods: str = ""
    photos: List[str] = Field(default_factory=list)
    photoIds: List[str] = Field(default_factory=list)
    videoId: Optional[str] = None
    issues: List[InspectionIssueType] = Field(default_factory=list)
    issueDescription: Optional[str] = None
    overrideReason: Optional[str] = None
    remarks: str = ""
    result: InspectionResult = "cleared"


class Incident(BaseModel):
    id: str
    inspectionId: str
    checkPostId: str
    category: IncidentCategory
    description: str
    evidence: List[str] = Field(default_factory=list)
    status: IncidentStatus = "reported"
    assignedTo: Optional[str] = None
    createdAt: str
    timeline: List[TimelineEntry] = Field(default_factory=list)


class NestedIncidentCreate(BaseModel):
    category: IncidentCategory
    description: str = Field(min_length=3, max_length=2000)
    evidence: List[str] = Field(default_factory=list)
    status: IncidentStatus = "reported"
    assignedTo: Optional[str] = None


class SubmitInspectionRequest(BaseModel):
    inspection: InspectionCreate
    incident: Optional[NestedIncidentCreate] = None


class SubmitInspectionResponse(BaseModel):
    inspection: Inspection
    incident: Optional[Incident] = None


class IncidentCreate(BaseModel):
    inspectionId: str
    checkPostId: str
    category: IncidentCategory
    description: str = Field(min_length=3, max_length=2000)
    evidence: List[str] = Field(default_factory=list)
    assignedTo: Optional[str] = None


class TimelineEntryInput(BaseModel):
    action: str = Field(min_length=2, max_length=200)
    note: Optional[str] = Field(default=None, max_length=2000)


class IncidentUpdate(BaseModel):
    status: Optional[IncidentStatus] = None
    assignedTo: Optional[str] = None
    description: Optional[str] = None
    evidence: Optional[List[str]] = None
    timelineEntry: Optional[TimelineEntryInput] = None
    closureDisposition: Optional[str] = None
    closureReason: Optional[str] = None


# ---------------------------------------------------------------------------
# Evidence & Audit Logs
# ---------------------------------------------------------------------------
class EvidenceRecord(BaseModel):
    id: str
    kind: EvidenceKind
    bucketName: str
    objectPath: str
    fileName: str
    mimeType: str
    sizeBytes: int
    durationSec: Optional[float] = None
    checksumSha256: Optional[str] = None
    vehicleNo: Optional[str] = None
    normalizedVehicleNo: Optional[str] = None
    checkPostId: Optional[str] = None
    inspectionId: Optional[str] = None
    incidentId: Optional[str] = None
    uploadedBy: Optional[str] = None
    notes: Optional[str] = None
    createdAt: str


class EvidenceDownloadResponse(BaseModel):
    id: str
    fileName: str
    mimeType: str
    sizeBytes: int
    durationSec: Optional[float] = None
    downloadUrl: str
    expiresIn: int


class AuditLogEntry(BaseModel):
    id: str
    actorId: Optional[str] = None
    actorRole: Optional[str] = None
    action: str
    entityType: str
    entityId: Optional[str] = None
    checkPostId: Optional[str] = None
    details: Dict[str, Any] = Field(default_factory=dict)
    ipAddress: Optional[str] = None
    createdAt: str
