from __future__ import annotations

from collections import defaultdict
from typing import Any, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from app.models.schemas import ReportType, UserProfile, normalize_vehicle_no
from app.security.auth import get_repo, require_roles
from app.services.reports import build_csv_bytes, build_pdf_bytes

router = APIRouter(prefix="/api/reports", tags=["Reports & Exports"])


def _build_report_table(
    repo,
    report_type: ReportType,
    check_post_id: Optional[str] = None,
) -> Tuple[str, str, List[str], List[List[Any]]]:
    check_posts = repo.list_check_posts()
    cp_map = {cp.id: cp for cp in check_posts}
    inspections = repo.list_inspections()
    incidents = repo.list_incidents()
    users = {u.id: u.name for u in repo.list_users()}

    if check_post_id:
        inspections = [i for i in inspections if i.checkPostId == check_post_id]
        incidents = [i for i in incidents if i.checkPostId == check_post_id]
        check_posts = [cp for cp in check_posts if cp.id == check_post_id]

    if report_type == "checkposts":
        headers = [
            "Check Post",
            "Police Station",
            "Category",
            "Status",
            "Total",
            "Cleared",
            "Doc Issue",
            "Suspected",
            "Open Inc",
            "Cash (INR)",
        ]
        rows = []
        for cp in check_posts:
            p_ins = [i for i in inspections if i.checkPostId == cp.id]
            open_inc = sum(
                1 for inc in incidents if inc.checkPostId == cp.id and inc.status != "closed"
            )
            rows.append(
                [
                    cp.name,
                    cp.policeStation,
                    cp.category,
                    cp.status,
                    len(p_ins),
                    sum(1 for i in p_ins if i.result == "cleared"),
                    sum(1 for i in p_ins if i.result == "document_issue"),
                    sum(1 for i in p_ins if i.result == "suspected"),
                    open_inc,
                    int(sum(float(i.cashAmount or 0) for i in p_ins)),
                ]
            )
        return (
            "Check Post Summary Report",
            "Shivamogga District Election Check Posts",
            headers,
            rows,
        )

    if report_type == "vehicles":
        grouped: dict = defaultdict(
            lambda: {
                "displayNo": "",
                "vehicleType": "",
                "posts": set(),
                "total": 0,
                "cleared": 0,
                "doc": 0,
                "suspected": 0,
                "cash": 0.0,
                "lastVisit": "",
            }
        )
        for ins in inspections:
            key = normalize_vehicle_no(ins.vehicleNo)
            g = grouped[key]
            g["displayNo"] = ins.vehicleNo
            g["vehicleType"] = ins.vehicleType
            g["posts"].add(ins.checkPostId)
            g["total"] += 1
            if ins.result == "cleared":
                g["cleared"] += 1
            elif ins.result == "document_issue":
                g["doc"] += 1
            else:
                g["suspected"] += 1
            g["cash"] += float(ins.cashAmount or 0)
            if ins.createdAt > g["lastVisit"]:
                g["lastVisit"] = ins.createdAt

        headers = [
            "Vehicle No",
            "Type",
            "Visits",
            "Posts",
            "Cleared",
            "Doc Issue",
            "Suspected",
            "Cash (INR)",
            "Last Visit",
        ]
        rows = [
            [
                g["displayNo"],
                g["vehicleType"],
                g["total"],
                len(g["posts"]),
                g["cleared"],
                g["doc"],
                g["suspected"],
                int(g["cash"]),
                g["lastVisit"][:19],
            ]
            for g in sorted(grouped.values(), key=lambda x: x["total"], reverse=True)
        ]
        return (
            "Vehicle-wise Inspection Report",
            "Normalized registration number activity summary",
            headers,
            rows,
        )

    if report_type == "issues":
        inc_by_ins = {inc.inspectionId: inc for inc in incidents}
        headers = ["Ref No", "Vehicle", "Check Post", "Officer", "Result", "Issues", "Description"]
        rows = []
        for ins in inspections:
            if ins.result in ("document_issue", "suspected"):
                inc = inc_by_ins.get(ins.id)
                rows.append(
                    [
                        ins.refNo,
                        ins.vehicleNo,
                        cp_map[ins.checkPostId].name if ins.checkPostId in cp_map else ins.checkPostId,
                        users.get(ins.officerId, ins.officerId),
                        ins.result,
                        "; ".join(ins.issues),
                        ins.issueDescription or (inc.description if inc else ins.remarks),
                    ]
                )
        return (
            "Issues & Suspected Violations Report",
            "Document flags and suspected violation escalations",
            headers,
            rows,
        )

    if report_type == "cash":
        headers = ["Ref No", "Date", "Vehicle", "Driver", "Check Post", "Cash (INR)", "Purpose", "Goods"]
        rows = [
            [
                ins.refNo,
                ins.createdAt[:10],
                ins.vehicleNo,
                ins.driver.name,
                cp_map[ins.checkPostId].name if ins.checkPostId in cp_map else ins.checkPostId,
                int(ins.cashAmount or 0),
                ins.cashPurpose or "",
                ins.goods,
            ]
            for ins in sorted(inspections, key=lambda i: float(i.cashAmount or 0), reverse=True)
        ]
        return (
            "Cash & Goods Declarations Report",
            "Declared cash amounts and cargo observations",
            headers,
            rows,
        )

    if report_type == "incidents":
        headers = ["Incident ID", "Inspection ID", "Check Post", "Category", "Status", "Assigned To", "Created At"]
        rows = [
            [
                inc.id,
                inc.inspectionId,
                cp_map[inc.checkPostId].name if inc.checkPostId in cp_map else inc.checkPostId,
                inc.category,
                inc.status,
                users.get(inc.assignedTo or "", "Unassigned") if inc.assignedTo else "Unassigned",
                inc.createdAt[:19],
            ]
            for inc in incidents
        ]
        return (
            "Incidents Summary Report",
            "Suspected violation queue and review statuses",
            headers,
            rows,
        )

    raise HTTPException(status_code=400, detail="Unsupported report type.")


@router.get("/{report_type}")
def get_report_json(
    report_type: ReportType,
    request: Request,
    checkPostId: Optional[str] = Query(default=None),
    _user: UserProfile = Depends(require_roles("supervisor", "admin")),
):
    repo = get_repo(request)
    title, subtitle, headers, rows = _build_report_table(repo, report_type, checkPostId)
    return {
        "reportType": report_type,
        "title": title,
        "subtitle": subtitle,
        "headers": headers,
        "rows": rows,
        "rowCount": len(rows),
    }


@router.get("/{report_type}/export.csv")
def export_report_csv(
    report_type: ReportType,
    request: Request,
    checkPostId: Optional[str] = Query(default=None),
    actor: UserProfile = Depends(require_roles("supervisor", "admin")),
):
    repo = get_repo(request)
    title, _subtitle, headers, rows = _build_report_table(repo, report_type, checkPostId)
    repo.record_audit(
        actor_id=actor.id,
        actor_role=actor.role,
        action="report.exported_csv",
        entity_type="report",
        entity_id=report_type,
        check_post_id=checkPostId,
        details={"title": title, "rowCount": len(rows)},
    )
    csv_bytes = build_csv_bytes(headers, rows)
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="ecpms-{report_type}-report.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/{report_type}/export.pdf")
def export_report_pdf(
    report_type: ReportType,
    request: Request,
    checkPostId: Optional[str] = Query(default=None),
    actor: UserProfile = Depends(require_roles("supervisor", "admin")),
):
    repo = get_repo(request)
    title, subtitle, headers, rows = _build_report_table(repo, report_type, checkPostId)
    repo.record_audit(
        actor_id=actor.id,
        actor_role=actor.role,
        action="report.exported_pdf",
        entity_type="report",
        entity_id=report_type,
        check_post_id=checkPostId,
        details={"title": title, "rowCount": len(rows)},
    )
    pdf_bytes = build_pdf_bytes(title, subtitle, headers, rows)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="ecpms-{report_type}-report.pdf"',
            "X-Content-Type-Options": "nosniff",
        },
    )
