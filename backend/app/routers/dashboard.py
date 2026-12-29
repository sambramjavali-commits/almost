from __future__ import annotations

from collections import defaultdict
from typing import Dict

from fastapi import APIRouter, Depends, Request

from app.models.schemas import UserProfile
from app.security.auth import get_repo, require_roles

router = APIRouter(prefix="/api/dashboard", tags=["Dashboard"])


@router.get("/stats")
def get_dashboard_stats(
    request: Request,
    _user: UserProfile = Depends(require_roles("supervisor", "admin")),
):
    repo = get_repo(request)
    check_posts = repo.list_check_posts()
    inspections = repo.list_inspections()
    incidents = repo.list_incidents()
    users = repo.list_users()

    active_posts = sum(1 for cp in check_posts if cp.status == "active")
    cleared_count = sum(1 for i in inspections if i.result == "cleared")
    doc_issue_count = sum(1 for i in inspections if i.result == "document_issue")
    suspected_count = sum(1 for i in inspections if i.result == "suspected")
    total_cash = sum(float(i.cashAmount or 0) for i in inspections)

    status_counts: Dict[str, int] = {
        "reported": 0,
        "acknowledged": 0,
        "investigating": 0,
        "closed": 0,
    }
    for inc in incidents:
        status_counts[inc.status] = status_counts.get(inc.status, 0) + 1
    open_incidents = (
        status_counts["reported"]
        + status_counts["acknowledged"]
        + status_counts["investigating"]
    )

    by_vehicle_type: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"cleared": 0, "document_issue": 0, "suspected": 0}
    )
    for ins in inspections:
        by_vehicle_type[ins.vehicleType][ins.result] += 1

    post_summaries = []
    for cp in check_posts:
        post_ins = [i for i in inspections if i.checkPostId == cp.id]
        post_open_inc = sum(
            1 for inc in incidents if inc.checkPostId == cp.id and inc.status != "closed"
        )
        post_summaries.append(
            {
                "checkPostId": cp.id,
                "name": cp.name,
                "policeStation": cp.policeStation,
                "status": cp.status,
                "totalInspections": len(post_ins),
                "cleared": sum(1 for i in post_ins if i.result == "cleared"),
                "documentIssue": sum(1 for i in post_ins if i.result == "document_issue"),
                "suspected": sum(1 for i in post_ins if i.result == "suspected"),
                "openIncidents": post_open_inc,
                "totalCash": sum(float(i.cashAmount or 0) for i in post_ins),
            }
        )

    pending_users_count = sum(1 for u in users if u.status == "pending")

    return {
        "kpis": {
            "totalPosts": len(check_posts),
            "activePosts": active_posts,
            "inactivePosts": len(check_posts) - active_posts,
            "totalInspections": len(inspections),
            "clearedCount": cleared_count,
            "documentIssueCount": doc_issue_count,
            "suspectedCount": suspected_count,
            "openIncidents": open_incidents,
            "reportedIncidents": status_counts["reported"],
            "acknowledgedIncidents": status_counts["acknowledged"],
            "investigatingIncidents": status_counts["investigating"],
            "closedIncidents": status_counts["closed"],
            "totalCash": total_cash,
            "pendingUsersCount": pending_users_count,
        },
        "byVehicleType": [
            {"vehicleType": vt, **counts, "total": sum(counts.values())}
            for vt, counts in sorted(
                by_vehicle_type.items(), key=lambda kv: sum(kv[1].values()), reverse=True
            )
        ],
        "checkPostSummary": post_summaries,
    }
