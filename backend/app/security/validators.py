from __future__ import annotations

import hashlib
import mimetypes
import re
import struct
from pathlib import Path
from typing import Optional, Tuple

from fastapi import HTTPException, status

from app.config import Settings
from app.models.schemas import EvidenceKind

ALLOWED_PHOTO_MIMES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/bmp",
}
ALLOWED_DOC_MIMES = ALLOWED_PHOTO_MIMES | {"application/pdf"}
ALLOWED_VIDEO_MIMES = {
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/ogg",
    "video/x-m4v",
}

BUCKET_BY_KIND = {
    "vehicle_photo": lambda s: s.bucket_photos,
    "document": lambda s: s.bucket_documents,
    "video": lambda s: s.bucket_videos,
}

SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_filename(name: str) -> str:
    base = Path(name or "evidence").name
    cleaned = SAFE_NAME_RE.sub("_", base).strip("._")
    return cleaned[:100] or "evidence"


def resolve_mime(file_name: str, declared_mime: Optional[str]) -> str:
    if declared_mime and declared_mime != "application/octet-stream":
        mime = declared_mime.split(";")[0].strip().lower()
        if mime == "image/jpg":
            return "image/jpeg"
        return mime
    guessed, _ = mimetypes.guess_type(file_name)
    if guessed:
        return guessed.lower()
    lower = (file_name or "").lower()
    if lower.endswith(".webm"):
        return "video/webm"
    if lower.endswith((".mp4", ".m4v")):
        return "video/mp4"
    if lower.endswith(".mov"):
        return "video/quicktime"
    if lower.endswith(".pdf"):
        return "application/pdf"
    if lower.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if lower.endswith(".png"):
        return "image/png"
    if lower.endswith(".webp"):
        return "image/webp"
    return "application/octet-stream"


def _matches_magic_bytes(data: bytes, mime: str) -> bool:
    if not data:
        return False
    if mime == "image/jpeg":
        return data[:3] == b"\xff\xd8\xff"
    if mime == "image/png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if mime == "image/gif":
        return data[:6] in (b"GIF87a", b"GIF89a")
    if mime == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if mime == "image/bmp":
        return data[:2] == b"BM"
    if mime == "application/pdf":
        return data[:5] == b"%PDF-"
    if mime in ("video/mp4", "video/quicktime", "video/x-m4v"):
        return len(data) >= 12 and data[4:8] == b"ftyp"
    if mime == "video/webm":
        return data[:4] == b"\x1a\x45\xdf\xa3"
    if mime == "video/ogg":
        return data[:4] == b"OggS"
    return False


def _parse_mp4_duration(data: bytes) -> Optional[float]:
    """Parse MP4/MOV mvhd atom duration in seconds without external binaries."""
    idx = data.find(b"mvhd")
    if idx == -1 or idx + 28 > len(data):
        return None
    version = data[idx + 4]
    if version == 0 and idx + 24 <= len(data):
        timescale, duration = struct.unpack(">II", data[idx + 16 : idx + 24])
        if timescale > 0:
            return round(duration / timescale, 2)
    elif version == 1 and idx + 36 <= len(data):
        timescale, duration = struct.unpack(">IQ", data[idx + 24 : idx + 36])
        if timescale > 0:
            return round(duration / timescale, 2)
    return None


def _read_ebml_vint(data: bytes, pos: int) -> Tuple[Optional[int], int]:
    if pos >= len(data):
        return None, pos
    first = data[pos]
    mask = 0x80
    length = 1
    while length <= 8 and (first & mask) == 0:
        mask >>= 1
        length += 1
    if length > 8 or pos + length > len(data):
        return None, pos
    val = first & (mask - 1)
    for i in range(1, length):
        val = (val << 8) | data[pos + i]
    return val, pos + length


def _parse_webm_duration(data: bytes) -> Optional[float]:
    """Lightweight WebM EBML duration extractor (best-effort)."""
    scale_idx = data.find(b"\x2a\xd7\xb1")
    dur_idx = data.find(b"\x44\x89")
    if scale_idx == -1 or dur_idx == -1:
        return None
    scale_len, scale_pos = _read_ebml_vint(data, scale_idx + 3)
    dur_len, dur_pos = _read_ebml_vint(data, dur_idx + 2)
    if not scale_len or not dur_len or scale_pos + scale_len > len(data) or dur_pos + dur_len > len(data):
        return None
    timescale_ns = int.from_bytes(data[scale_pos : scale_pos + scale_len], "big")
    if dur_len == 4:
        raw_dur = struct.unpack(">f", data[dur_pos : dur_pos + 4])[0]
    elif dur_len == 8:
        raw_dur = struct.unpack(">d", data[dur_pos : dur_pos + 8])[0]
    else:
        return None
    if timescale_ns <= 0 or raw_dur <= 0:
        return None
    return round((raw_dur * timescale_ns) / 1_000_000_000, 2)


def detect_video_duration(data: bytes, mime: str) -> Optional[float]:
    if mime in ("video/mp4", "video/quicktime", "video/x-m4v"):
        return _parse_mp4_duration(data)
    if mime == "video/webm":
        return _parse_webm_duration(data)
    return None


def validate_evidence_file(
    *,
    kind: EvidenceKind,
    file_name: str,
    declared_mime: Optional[str],
    content: bytes,
    declared_duration_sec: Optional[float],
    settings: Settings,
) -> dict:
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    mime = resolve_mime(file_name, declared_mime)
    size_bytes = len(content)

    if kind == "vehicle_photo":
        if mime not in ALLOWED_PHOTO_MIMES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only image files (JPG, PNG, WebP, GIF, BMP) are allowed for vehicle photos.",
            )
        if size_bytes > settings.max_photo_size_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Photo exceeds maximum allowed size of {settings.max_photo_size_bytes // (1024 * 1024)} MB.",
            )
    elif kind == "document":
        if mime not in ALLOWED_DOC_MIMES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only image files or PDF documents are allowed.",
            )
        if size_bytes > settings.max_document_size_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Document exceeds maximum allowed size of {settings.max_document_size_bytes // (1024 * 1024)} MB.",
            )
    elif kind == "video":
        if mime not in ALLOWED_VIDEO_MIMES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only MP4, WebM, MOV, or OGG video clips are allowed.",
            )
        if size_bytes > settings.max_video_size_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Video exceeds maximum allowed size of {settings.max_video_size_bytes // (1024 * 1024)} MB.",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported evidence kind.",
        )

    if not _matches_magic_bytes(content, mime):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File content does not match the declared file type.",
        )

    duration_sec: Optional[float] = None
    if kind == "video":
        parsed_duration = detect_video_duration(content, mime)
        duration_sec = parsed_duration if parsed_duration is not None else declared_duration_sec
        if duration_sec is None or duration_sec <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to verify video duration. Please upload a valid video of 15 seconds or less.",
            )
        if duration_sec > settings.max_video_duration_sec:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Video is {duration_sec:.1f}s long. Maximum allowed duration is {int(settings.max_video_duration_sec)} seconds.",
            )

    safe_name = sanitize_filename(file_name)
    checksum = hashlib.sha256(content).hexdigest()
    bucket_name = BUCKET_BY_KIND[kind](settings)
    return {
        "safe_name": safe_name,
        "mime_type": mime,
        "size_bytes": size_bytes,
        "duration_sec": duration_sec,
        "checksum_sha256": checksum,
        "bucket_name": bucket_name,
    }
