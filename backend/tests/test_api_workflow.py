from __future__ import annotations

import base64
import struct
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import Settings
from app.main import create_app


def _make_minimal_png() -> bytes:
    # Valid 1x1 PNG
    return base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )


def _make_minimal_pdf() -> bytes:
    return b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


def _make_minimal_mp4(duration_sec: int, timescale: int = 1000) -> bytes:
    ftyp = b"\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom"
    mvhd_body = (
        struct.pack(">B3sIIII", 0, b"\x00\x00\x00", 0, 0, timescale, duration_sec * timescale)
        + b"\x00" * 80
    )
    mvhd_size = 8 + len(mvhd_body)
    mvhd = struct.pack(">I4s", mvhd_size, b"mvhd") + mvhd_body
    return ftyp + mvhd


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    settings = Settings(
        data_backend="memory",
        app_env="test",
        app_jwt_secret="test-secret-key-for-pytest-only-123456",
        local_evidence_dir=tmp_path / "evidence",
    )
    app = create_app(settings_override=settings)
    return TestClient(app)


def _auth_header(client: TestClient, email: str, password: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    token = res.json()["accessToken"]
    return {"Authorization": f"Bearer {token}"}


def test_complete_end_to_end_workflow(client: TestClient) -> None:
    # 0. Health check
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["mode"] == "memory"

    # 1. Register a new user (try to sneak role/status fields -> must stay pending & role=None)
    reg_res = client.post(
        "/api/auth/register",
        json={
            "email": "new.officer@example.invalid",
            "password": "StrongPassword@123",
            "fullName": "Kiran Shetty",
            "badgeNo": "OFF-999",
            "phone": "+91-9000000999",
            "requestedRole": "officer",
            "role": "admin",
            "status": "approved",
        },
    )
    assert reg_res.status_code == 201, reg_res.text
    new_user = reg_res.json()
    assert new_user["status"] == "pending"
    assert new_user["role"] is None
    new_user_id = new_user["id"]

    # Pending user cannot access operational endpoints or self-promote
    pending_headers = _auth_header(client, "new.officer@example.invalid", "StrongPassword@123")
    assert client.get("/api/inspections", headers=pending_headers).status_code == 403
    assert client.get("/api/admin/users", headers=pending_headers).status_code == 403
    assert (
        client.patch(
            "/api/auth/profile",
            headers=pending_headers,
            json={"role": "admin", "status": "approved"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/admin/users/{new_user_id}/approve",
            headers=pending_headers,
            json={"role": "admin"},
        ).status_code
        == 403
    )

    # 2. Admin approves user, 3. assigns role 'officer', 4. assigns to check post 'cp-2'
    admin_headers = _auth_header(client, "admin@demo.invalid", "DemoPass@123")
    pending_list = client.get("/api/admin/users/pending", headers=admin_headers)
    assert pending_list.status_code == 200
    assert any(u["id"] == new_user_id for u in pending_list.json())

    approve_res = client.post(
        f"/api/admin/users/{new_user_id}/approve",
        headers=admin_headers,
        json={"role": "officer", "checkPostId": "cp-2", "shiftLabel": "Morning"},
    )
    assert approve_res.status_code == 200, approve_res.text
    approved = approve_res.json()
    assert approved["status"] == "approved"
    assert approved["role"] == "officer"
    assert approved["checkPostId"] == "cp-2"

    # Admin self-demotion protection
    demote_self = client.patch(
        "/api/admin/users/usr-adm-1",
        headers=admin_headers,
        json={"role": "officer"},
    )
    assert demote_self.status_code == 400

    # 5. Log in with newly approved officer account
    officer_headers = _auth_header(client, "new.officer@example.invalid", "StrongPassword@123")
    me = client.get("/api/auth/me", headers=officer_headers)
    assert me.status_code == 200
    assert me.json()["checkPostId"] == "cp-2"

    # 10a. Officer CANNOT access unassigned check post (cp-1)
    assert client.get("/api/checkposts/cp-1", headers=officer_headers).status_code == 403
    assert client.get("/api/inspections?checkPostId=cp-1", headers=officer_headers).status_code == 403
    assert client.get("/api/dashboard/stats", headers=officer_headers).status_code == 403

    # 7. Upload evidence photo & document (valid) + test invalid uploads
    png_bytes = _make_minimal_png()
    photo_res = client.post(
        "/api/evidence/upload",
        headers=officer_headers,
        files={"file": ("vehicle_front.png", png_bytes, "image/png")},
        data={"kind": "vehicle_photo", "vehicleNo": "KA14XY7788", "checkPostId": "cp-2"},
    )
    assert photo_res.status_code == 201, photo_res.text
    photo_meta = photo_res.json()
    assert photo_meta["bucketName"] == "inspection-photos"
    photo_id = photo_meta["id"]

    pdf_res = client.post(
        "/api/evidence/upload",
        headers=officer_headers,
        files={"file": ("permit.pdf", _make_minimal_pdf(), "application/pdf")},
        data={"kind": "document", "vehicleNo": "KA14XY7788", "checkPostId": "cp-2"},
    )
    assert pdf_res.status_code == 201, pdf_res.text
    assert pdf_res.json()["bucketName"] == "inspection-documents"

    # Valid 10s MP4 video accepted
    vid_ok = client.post(
        "/api/evidence/upload",
        headers=officer_headers,
        files={"file": ("clip10s.mp4", _make_minimal_mp4(10), "video/mp4")},
        data={"kind": "video", "vehicleNo": "KA14XY7788", "checkPostId": "cp-2"},
    )
    assert vid_ok.status_code == 201, vid_ok.text
    assert vid_ok.json()["bucketName"] == "inspection-videos"
    assert vid_ok.json()["durationSec"] == 10.0

    # Video > 15s MUST be rejected
    vid_too_long = client.post(
        "/api/evidence/upload",
        headers=officer_headers,
        files={"file": ("clip20s.mp4", _make_minimal_mp4(20), "video/mp4")},
        data={"kind": "video", "vehicleNo": "KA14XY7788", "checkPostId": "cp-2"},
    )
    assert vid_too_long.status_code == 400

    # Spoofed MIME / bad magic bytes MUST be rejected
    bad_img = client.post(
        "/api/evidence/upload",
        headers=officer_headers,
        files={"file": ("fake.png", b"not-a-real-png", "image/png")},
        data={"kind": "vehicle_photo", "vehicleNo": "KA14XY7788", "checkPostId": "cp-2"},
    )
    assert bad_img.status_code == 400

    # 6. Submit vehicle inspection + atomic incident on assigned cp-2
    submit_payload = {
        "inspection": {
            "checkPostId": "cp-2",
            "vehicleNo": "KA14XY7788",
            "vehicleType": "SUV",
            "make": "Toyota Innova",
            "driver": {"name": "Demo Driver Z", "phone": "+91-9000000888"},
            "passengers": [],
            "purpose": "Transit",
            "destination": "Shivamogga",
            "documents": [
                {"type": "rc", "number": "KA14-RC-7788", "status": "verified", "attachmentIds": [pdf_res.json()["id"]]}
            ],
            "cashAmount": 120000,
            "cashPurpose": "Unverified cash (demo)",
            "goods": "Sealed box",
            "photos": [],
            "photoIds": [photo_id],
            "videoId": vid_ok.json()["id"],
            "issues": ["cash"],
            "issueDescription": "High cash amount awaiting supervisor review",
            "remarks": "Recorded by newly approved officer",
            "result": "suspected",
        },
        "incident": {
            "category": "cash",
            "description": "Suspected undeclared cash exceeding demo threshold",
            "evidence": [photo_id],
        },
    }
    ins_res = client.post(
        "/api/inspections",
        headers={**officer_headers, "Idempotency-Key": "idem-test-001"},
        json=submit_payload,
    )
    assert ins_res.status_code == 201, ins_res.text
    created_ins = ins_res.json()["inspection"]
    created_inc = ins_res.json()["incident"]
    assert created_ins["refNo"].startswith("SHV-")
    assert created_inc is not None

    # Idempotency retry returns same inspection & refNo
    dup_res = client.post(
        "/api/inspections",
        headers={**officer_headers, "Idempotency-Key": "idem-test-001"},
        json=submit_payload,
    )
    assert dup_res.status_code == 201
    assert dup_res.json()["inspection"]["id"] == created_ins["id"]
    assert dup_res.json()["inspection"]["refNo"] == created_ins["refNo"]

    # Officer cannot submit to unassigned cp-1
    bad_cp_payload = {
        "inspection": {**submit_payload["inspection"], "checkPostId": "cp-1"}
    }
    assert (
        client.post("/api/inspections", headers=officer_headers, json=bad_cp_payload).status_code
        == 403
    )

    # 8. Authorized download URL works; tampered token fails; other post officer blocked
    dl_res = client.get(f"/api/evidence/{photo_id}/download", headers=officer_headers)
    assert dl_res.status_code == 200
    dl_url = dl_res.json()["downloadUrl"]
    stream_path = dl_url.split("http://testserver")[-1]
    stream_res = client.get(stream_path)
    assert stream_res.status_code == 200
    assert stream_res.content == png_bytes

    assert client.get(f"/api/evidence/{photo_id}/stream?token=tampered").status_code == 403

    other_officer_headers = _auth_header(client, "officer3@demo.invalid", "DemoPass@123")
    assert (
        client.get(f"/api/evidence/{photo_id}/download", headers=other_officer_headers).status_code
        == 403
    )

    # Videographer role: can upload photos linked to vehicle, cannot access incidents
    vid_headers = _auth_header(client, "videographer1@demo.invalid", "DemoPass@123")
    assert client.get("/api/incidents", headers=vid_headers).status_code == 403
    vid_photo = client.post(
        "/api/evidence/upload",
        headers=vid_headers,
        files={"file": ("plate.png", png_bytes, "image/png")},
        data={"kind": "vehicle_photo", "vehicleNo": "KA14AB1234", "checkPostId": "cp-1"},
    )
    assert vid_photo.status_code == 201

    # 9. Supervisor reviews & closes the incident
    sup_headers = _auth_header(client, "supervisor1@demo.invalid", "DemoPass@123")
    upd_inc = client.patch(
        f"/api/incidents/{created_inc['id']}",
        headers=sup_headers,
        json={
            "status": "investigating",
            "assignedTo": "usr-sup-1",
            "timelineEntry": {"action": "Supervisory review note", "note": "Reviewing receipts"},
        },
    )
    assert upd_inc.status_code == 200
    assert upd_inc.json()["status"] == "investigating"
    assert len(upd_inc.json()["timeline"]) >= 2

    # 9b. Dashboard stats & CSV/PDF report exports
    stats_res = client.get("/api/dashboard/stats", headers=sup_headers)
    assert stats_res.status_code == 200
    assert stats_res.json()["kpis"]["totalInspections"] >= 4

    csv_res = client.get("/api/reports/checkposts/export.csv", headers=sup_headers)
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert "NH-206 Bypass" in csv_res.text

    pdf_res = client.get("/api/reports/vehicles/export.pdf", headers=sup_headers)
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    assert pdf_res.content.startswith(b"%PDF-1.4")

    # 10b. Audit logs captured important actions
    logs_res = client.get("/api/admin/audit-logs?limit=50", headers=admin_headers)
    assert logs_res.status_code == 200
    actions = {entry["action"] for entry in logs_res.json()}
    assert "auth.register" in actions
    assert "admin.user_approved" in actions
    assert "inspection.submitted" in actions
    assert "evidence.uploaded" in actions
    assert "incident.updated" in actions
    assert "report.exported_pdf" in actions
