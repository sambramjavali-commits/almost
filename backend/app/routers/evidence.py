from __future__ import annotations

import base64
from email.parser import BytesParser
from email.policy import default as email_default_policy
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field

from app.config import Settings
from app.models.schemas import EvidenceDownloadResponse, EvidenceKind, EvidenceRecord, UserProfile
from app.security.auth import (
    ensure_check_post_access,
    get_app_settings,
    get_repo,
    require_approved,
    verify_download_token,
)
from app.security.validators import validate_evidence_file

router = APIRouter(prefix="/api/evidence", tags=["Evidence Storage"])


class Base64EvidenceUpload(BaseModel):
    kind: EvidenceKind
    fileName: str = Field(min_length=1, max_length=180)
    mimeType: Optional[str] = None
    contentBase64: str
    durationSec: Optional[float] = None
    vehicleNo: Optional[str] = None
    checkPostId: Optional[str] = None
    inspectionId: Optional[str] = None
    notes: Optional[str] = None


def _parse_multipart_upload(content_type: str, body: bytes) -> Tuple[Dict[str, str], Optional[Tuple[str, Optional[str], bytes]]]:
    """Parse multipart/form-data using Python stdlib (no python-multipart dependency required)."""
    raw_headers = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = BytesParser(policy=email_default_policy).parsebytes(raw_headers + body)
    fields: Dict[str, str] = {}
    file_part: Optional[Tuple[str, Optional[str], bytes]] = None
    if not msg.is_multipart():
        raise HTTPException(status_code=400, detail="Expected multipart/form-data payload.")

    for part in msg.iter_parts():
        disp = part.get_content_disposition()
        if disp != "form-data":
            continue
        name = part.get_param("name", header="content-disposition")
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename:
            file_part = (filename, part.get_content_type(), payload)
        elif name:
            fields[name] = payload.decode("utf-8", errors="replace").strip()
    return fields, file_part


def _authorize_upload_role(actor: UserProfile, kind: EvidenceKind) -> None:
    if actor.role == "admin":
        return
    if kind in ("vehicle_photo", "video") and actor.role in ("videographer", "officer", "supervisor"):
        return
    if kind == "document" and actor.role in ("officer", "supervisor"):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"Role '{actor.role}' is not permitted to upload '{kind}' evidence.",
    )


def _authorize_read_evidence(user: UserProfile, rec: EvidenceRecord) -> None:
    if user.role in ("admin", "supervisor"):
        return
    if rec.uploadedBy == user.id:
        return
    if rec.checkPostId:
        ensure_check_post_access(user, rec.checkPostId)
        return
    raise HTTPException(status_code=403, detail="Not authorized to access this evidence file.")


@router.get("", response_model=List[EvidenceRecord])
def list_evidence(
    request: Request,
    vehicleNo: Optional[str] = Query(default=None),
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    if vehicleNo:
        items = repo.list_evidence_by_vehicle(vehicleNo)
    elif user.role in ("admin", "supervisor"):
        items = repo.list_evidence()
    else:
        items = repo.list_evidence(uploaded_by=user.id)

    authorized: List[EvidenceRecord] = []
    for item in items:
        try:
            _authorize_read_evidence(user, item)
            authorized.append(item)
        except HTTPException:
            continue
    return authorized


@router.get("/by-vehicle/{vehicle_no}", response_model=List[EvidenceRecord])
def list_vehicle_evidence(
    vehicle_no: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    items = repo.list_evidence_by_vehicle(vehicle_no)
    out: List[EvidenceRecord] = []
    for rec in items:
        try:
            _authorize_read_evidence(user, rec)
            out.append(rec)
        except HTTPException:
            continue
    return out


@router.post("/upload", response_model=EvidenceRecord, status_code=status.HTTP_201_CREATED)
async def upload_evidence_multipart(
    request: Request,
    actor: UserProfile = Depends(require_approved),
    settings: Settings = Depends(get_app_settings),
):
    content_type = request.headers.get("content-type", "")
    body = await request.body()
    fields, file_part = _parse_multipart_upload(content_type, body)
    if not file_part:
        raise HTTPException(status_code=400, detail="Missing 'file' field in upload.")
    raw_kind = fields.get("kind", "vehicle_photo")
    if raw_kind not in ("vehicle_photo", "video", "document"):
        raise HTTPException(status_code=400, detail="Invalid evidence kind.")
    kind: EvidenceKind = raw_kind  # type: ignore[assignment]
    _authorize_upload_role(actor, kind)

    check_post_id = fields.get("checkPostId") or actor.checkPostId
    if check_post_id and actor.role in ("officer", "videographer"):
        ensure_check_post_access(actor, check_post_id)

    duration_sec: Optional[float] = None
    if fields.get("durationSec"):
        try:
            duration_sec = float(fields["durationSec"])
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid durationSec value.") from exc

    file_name, declared_mime, content = file_part
    validated = validate_evidence_file(
        kind=kind,
        file_name=file_name,
        declared_mime=declared_mime,
        content=content,
        declared_duration_sec=duration_sec,
        settings=settings,
    )
    repo = get_repo(request)
    return repo.save_evidence(
        actor=actor,
        kind=kind,
        bucket_name=validated["bucket_name"],
        safe_name=validated["safe_name"],
        mime_type=validated["mime_type"],
        content=content,
        duration_sec=validated["duration_sec"],
        checksum_sha256=validated["checksum_sha256"],
        vehicle_no=fields.get("vehicleNo") or None,
        check_post_id=check_post_id,
        inspection_id=fields.get("inspectionId") or None,
        notes=fields.get("notes") or None,
    )


@router.post("/upload-json", response_model=EvidenceRecord, status_code=status.HTTP_201_CREATED)
def upload_evidence_base64(
    payload: Base64EvidenceUpload,
    request: Request,
    actor: UserProfile = Depends(require_approved),
    settings: Settings = Depends(get_app_settings),
):
    _authorize_upload_role(actor, payload.kind)
    check_post_id = payload.checkPostId or actor.checkPostId
    if check_post_id and actor.role in ("officer", "videographer"):
        ensure_check_post_access(actor, check_post_id)

    try:
        content = base64.b64decode(payload.contentBase64, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 file content.") from exc

    validated = validate_evidence_file(
        kind=payload.kind,
        file_name=payload.fileName,
        declared_mime=payload.mimeType,
        content=content,
        declared_duration_sec=payload.durationSec,
        settings=settings,
    )
    repo = get_repo(request)
    return repo.save_evidence(
        actor=actor,
        kind=payload.kind,
        bucket_name=validated["bucket_name"],
        safe_name=validated["safe_name"],
        mime_type=validated["mime_type"],
        content=content,
        duration_sec=validated["duration_sec"],
        checksum_sha256=validated["checksum_sha256"],
        vehicle_no=payload.vehicleNo,
        check_post_id=check_post_id,
        inspection_id=payload.inspectionId,
        notes=payload.notes,
    )


@router.get("/{media_id}", response_model=EvidenceRecord)
def get_evidence_metadata(
    media_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    repo = get_repo(request)
    rec = repo.get_evidence(media_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Evidence file not found.")
    _authorize_read_evidence(user, rec)
    return rec


@router.get("/{media_id}/download", response_model=EvidenceDownloadResponse)
def get_authorized_download_url(
    media_id: str,
    request: Request,
    user: UserProfile = Depends(require_approved),
):
    """Return a short-lived signed URL after authorization (never public URLs)."""
    repo = get_repo(request)
    rec = repo.get_evidence(media_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Evidence file not found.")
    _authorize_read_evidence(user, rec)

    base_url = str(request.base_url)
    download_url, expires_in = repo.create_evidence_download_url(user, rec, base_url)
    repo.record_audit(
        actor_id=user.id,
        actor_role=user.role,
        action="evidence.download_url_issued",
        entity_type="evidence",
        entity_id=media_id,
        check_post_id=rec.checkPostId,
        details={"expiresIn": expires_in},
    )
    return EvidenceDownloadResponse(
        id=rec.id,
        fileName=rec.fileName,
        mimeType=rec.mimeType,
        sizeBytes=rec.sizeBytes,
        durationSec=rec.durationSec,
        downloadUrl=download_url,
        expiresIn=expires_in,
    )


@router.get("/{media_id}/stream")
def stream_evidence(
    media_id: str,
    request: Request,
    token: str = Query(...),
    settings: Settings = Depends(get_app_settings),
):
    """Stream private evidence bytes using a short-lived signed token (local/memory mode)."""
    verify_download_token(token, media_id, settings)
    repo = get_repo(request)
    rec = repo.get_evidence(media_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Evidence file not found.")
    content = repo.read_evidence_bytes(rec)
    return Response(
        content=content,
        media_type=rec.mimeType,
        headers={
            "Content-Disposition": f'inline; filename="{rec.fileName}"',
            "Cache-Control": "private, max-age=60",
            "X-Content-Type-Options": "nosniff",
        },
    )
