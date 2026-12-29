import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Car,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileText,
  IndianRupee,
  MessageSquarePlus,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';
import { EvidenceGallery } from '../components/command/EvidenceGallery';
import {
  CATEGORY_LABELS,
  CLOSURE_DISPOSITION_LABELS,
  DOC_TYPE_LABELS,
  INCIDENT_STATUS_META,
  INSPECTION_RESULT_META,
  ISSUE_LABELS,
  formatCurrency,
  formatDateTime,
  parseIncidentReviewSummary,
  type ClosureDisposition,
} from '../components/command/commandUtils';
import { useAppStore } from '../store';
import {
  INCIDENT_STATUSES,
  type IncidentStatus,
} from '../types';

const STATUS_ACTIONS: Record<
  IncidentStatus,
  { next: IncidentStatus; label: string; variant: 'primary' | 'secondary' | 'danger' }[]
> = {
  reported: [
    { next: 'acknowledged', label: 'Acknowledge', variant: 'primary' },
    { next: 'investigating', label: 'Start Investigation', variant: 'secondary' },
  ],
  acknowledged: [
    { next: 'investigating', label: 'Start Investigation', variant: 'primary' },
  ],
  investigating: [],
  closed: [
    { next: 'investigating', label: 'Reopen for Review', variant: 'secondary' },
  ],
};

export function IncidentDetailPage() {
  const { id } = useParams<{ id: string }>();

  const currentUser = useAppStore((s) => s.currentUser);
  const incidents = useAppStore((s) => s.incidents);
  const inspections = useAppStore((s) => s.inspections);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const users = useAppStore((s) => s.users);
  const updateIncident = useAppStore((s) => s.updateIncident);

  const [reviewNote, setReviewNote] = useState('');
  const [reviewError, setReviewError] = useState('');
  const [actionFeedback, setActionFeedback] = useState<string>('');
  const [timelineOrder, setTimelineOrder] = useState<'asc' | 'desc'>('asc');

  // Closure confirmation modal state
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [closureDisposition, setClosureDisposition] =
    useState<ClosureDisposition>('cleared_on_review');
  const [closureReason, setClosureReason] = useState('');
  const [closureRemarks, setClosureRemarks] = useState('');
  const [closureError, setClosureError] = useState('');

  const incident = useMemo(
    () => incidents.find((item) => item.id === id) ?? null,
    [incidents, id]
  );

  const linkedInspection = useMemo(() => {
    if (!incident) return undefined;
    return inspections.find((ins) => ins.id === incident.inspectionId);
  }, [incident, inspections]);

  const checkPost = useMemo(() => {
    if (!incident) return undefined;
    return checkPosts.find((cp) => cp.id === incident.checkPostId);
  }, [incident, checkPosts]);

  const userMap = useMemo(() => {
    const map = new Map<string, (typeof users)[number]>();
    for (const u of users) map.set(u.id, u);
    return map;
  }, [users]);

  const reviewSummary = useMemo(
    () => (incident ? parseIncidentReviewSummary(incident) : null),
    [incident]
  );

  const orderedTimeline = useMemo(() => {
    if (!incident) return [];
    const copy = [...incident.timeline];
    copy.sort((a, b) => {
      const diff = new Date(a.time).getTime() - new Date(b.time).getTime();
      return timelineOrder === 'asc' ? diff : -diff;
    });
    return copy;
  }, [incident, timelineOrder]);

  const canManage =
    currentUser?.role === 'supervisor' || currentUser?.role === 'admin';

  const backPath = canManage ? '/incidents' : '/history';
  const backLabel = canManage ? 'Back to Incidents' : 'Back to Inspection History';

  if (!incident) {
    return (
      <div className="max-w-xl mx-auto py-12">
        <PageHeader
          title="Incident Not Found"
          subtitle="The requested incident record does not exist in the current store."
          backLink={
            <Link
              to={backPath}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-700 hover:text-navy-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {backLabel}
            </Link>
          }
        />
        <Card>
          <div className="text-center space-y-3 py-6">
            <AlertTriangle className="mx-auto h-8 w-8 text-amber-600" aria-hidden="true" />
            <p className="text-sm font-semibold text-navy-900">
              No incident found with ID{' '}
              <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">
                {id ?? '(empty)'}
              </code>
            </p>
            <p className="text-xs text-slate-600">
              It may have been removed after resetting demo data or the link may be incorrect.
            </p>
            <Link to={backPath} className="inline-block pt-1">
              <Button variant="secondary" size="sm">
                {backLabel}
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const statusMeta = INCIDENT_STATUS_META[incident.status];
  const isConfirmedViolation =
    incident.status === 'closed' &&
    reviewSummary?.latestClosure?.disposition === 'confirmed_violation';
  const isClearedOnReview =
    incident.status === 'closed' &&
    reviewSummary?.latestClosure?.disposition === 'cleared_on_review';
  const assignee = incident.assignedTo
    ? userMap.get(incident.assignedTo)
    : undefined;
  const inspectingOfficer = linkedInspection
    ? userMap.get(linkedInspection.officerId)
    : undefined;

  const showFeedback = (msg: string) => {
    setActionFeedback(msg);
    window.setTimeout(() => {
      setActionFeedback((curr) => (curr === msg ? '' : curr));
    }, 4500);
  };

  const handleAssignOfficer = (nextUserId: string) => {
    const targetId = nextUserId || undefined;
    const targetName = targetId ? userMap.get(targetId)?.name ?? targetId : 'Unassigned';
    updateIncident(
      incident.id,
      { assignedTo: targetId },
      {
        action: targetId ? `Assigned to ${targetName}` : 'Assignment cleared',
        note: `Updated by ${currentUser?.name ?? 'command centre'}.`,
      }
    );
    showFeedback(
      targetId ? `Assigned incident to ${targetName}.` : 'Officer assignment cleared.'
    );
  };

  const handleStatusChange = (nextStatus: IncidentStatus) => {
    if (nextStatus === incident.status) return;
    if (nextStatus === 'closed') {
      setClosureError('');
      setClosureReason('');
      setClosureRemarks('');
      setClosureDisposition('cleared_on_review');
      setCloseModalOpen(true);
      return;
    }

    updateIncident(
      incident.id,
      { status: nextStatus },
      {
        action: `Status changed to ${nextStatus}`,
        note:
          nextStatus === 'investigating' && incident.status === 'closed'
            ? 'Incident reopened for additional supervisory review.'
            : `Updated by ${currentUser?.name ?? 'command centre'}.`,
      }
    );
    showFeedback(`Status updated to ${INCIDENT_STATUS_META[nextStatus].label}.`);
  };

  const handleConfirmClose = (e: React.FormEvent) => {
    e.preventDefault();
    if (!closureReason.trim()) {
      setClosureError('Enter a closure reason before closing this incident.');
      return;
    }

    const dispositionLabel = CLOSURE_DISPOSITION_LABELS[closureDisposition];
    const parts = [
      `Outcome: ${dispositionLabel}.`,
      `Closure reason: ${closureReason.trim()}.`,
    ];
    if (closureRemarks.trim()) {
      parts.push(`Supervisory review remarks: ${closureRemarks.trim()}.`);
    }

    updateIncident(
      incident.id,
      { status: 'closed' },
      {
        action: 'Status changed to closed',
        note: parts.join(' '),
      }
    );
    setCloseModalOpen(false);
    setClosureError('');
    setClosureReason('');
    setClosureRemarks('');
    showFeedback('Incident closed and recorded in the audit timeline.');
  };

  const handleAddSupervisoryNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewNote.trim()) {
      setReviewError('Enter a supervisory review remark before saving.');
      return;
    }
    setReviewError('');
    updateIncident(
      incident.id,
      {},
      {
        action: 'Supervisory review note',
        note: reviewNote.trim(),
      }
    );
    setReviewNote('');
    showFeedback('Supervisory review remark added to the timeline.');
  };

  const assignableUsers = users.filter(
    (u) => u.role === 'supervisor' || u.role === 'admin' || u.role === 'officer'
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Incident ${incident.id}`}
        subtitle={`${CATEGORY_LABELS[incident.category]} • ${
          checkPost?.name ?? incident.checkPostId
        } • Reported ${formatDateTime(incident.createdAt)}`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            {isConfirmedViolation ? (
              <Badge variant="red">Confirmed violation</Badge>
            ) : isClearedOnReview ? (
              <Badge variant="cleared">Not confirmed (Cleared)</Badge>
            ) : (
              <Badge variant="suspected">Suspected violation</Badge>
            )}
            <Badge variant="navy" dot={false}>
              {CATEGORY_LABELS[incident.category]}
            </Badge>
            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
          </div>
        }
        backLink={
          <Link
            to={backPath}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-700 hover:text-navy-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {backLabel}
          </Link>
        }
        actions={
          canManage && (
            <div className="flex flex-wrap items-center gap-2">
              {STATUS_ACTIONS[incident.status].map((action) => (
                <Button
                  key={action.next}
                  variant={action.variant}
                  size="sm"
                  onClick={() => handleStatusChange(action.next)}
                >
                  {action.label}
                </Button>
              ))}
              {incident.status !== 'closed' && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => handleStatusChange('closed')}
                >
                  Close incident
                </Button>
              )}
            </div>
          )
        }
      />

      {actionFeedback && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>{actionFeedback}</span>
        </div>
      )}

      {/* Human-decision / Suspected vs Confirmed notice */}
      <div
        role="note"
        className={[
          'flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs',
          isConfirmedViolation
            ? 'border-red-300 bg-red-50 text-red-950'
            : isClearedOnReview
              ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
              : 'border-amber-300 bg-amber-50 text-amber-950',
        ].join(' ')}
      >
        {isConfirmedViolation ? (
          <ShieldAlert className="h-4 w-4 shrink-0 text-red-700 mt-0.5" aria-hidden="true" />
        ) : isClearedOnReview ? (
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" aria-hidden="true" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
        )}
        <div className="space-y-0.5">
          <p className="font-semibold">
            {isConfirmedViolation
              ? 'Finding status: Confirmed violation by authorized officer'
              : isClearedOnReview
                ? 'Finding status: Not confirmed — cleared on supervisory review'
                : 'Finding status: Suspected violation — human review required'}
          </p>
          <p>
            {isConfirmedViolation
              ? `Recorded on ${formatDateTime(reviewSummary!.latestClosure!.time)}. The automated system never confirms violations on its own.`
              : isClearedOnReview
                ? `Closed on ${formatDateTime(reviewSummary!.latestClosure!.time)}. No violation was confirmed.`
                : 'This record reflects a field-officer report, not a confirmed legal violation. Only an authorized officer can confirm a violation or close this case with a recorded reason.'}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Main Left Column */}
        <div className="xl:col-span-8 space-y-6">
          {/* Incident Summary & Selected Issues */}
          <Card
            title="Incident Report Summary"
            subtitle="Escalated description, selected issues, and officer remarks"
          >
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Reported Incident Description
                </p>
                <p className="text-sm text-slate-900 leading-relaxed">
                  {incident.description}
                </p>
              </div>

              {linkedInspection?.issues && linkedInspection.issues.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Selected Issues from Inspection
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {linkedInspection.issues.map((issue) => (
                      <Badge
                        key={issue}
                        variant={issue === 'document_issue' ? 'amber' : 'suspected'}
                      >
                        {ISSUE_LABELS[issue] ?? issue}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {linkedInspection?.issueDescription && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Field Officer Problem Description
                  </p>
                  <p className="text-sm text-slate-800">
                    {linkedInspection.issueDescription}
                  </p>
                </div>
              )}

              {linkedInspection?.remarks && (
                <div className="space-y-1 pt-2 border-t border-slate-200">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    General Officer Remarks
                  </p>
                  <p className="text-sm text-slate-700">{linkedInspection.remarks}</p>
                </div>
              )}

              {linkedInspection?.overrideReason && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-semibold">Override Reason Recorded</p>
                  <p className="mt-0.5">{linkedInspection.overrideReason}</p>
                </div>
              )}
            </div>
          </Card>

          {/* Evidence Gallery */}
          <Card
            title="Evidence Gallery"
            subtitle="Private Supabase Storage evidence (short-lived signed URLs) with local demo fallback"
          >
            <EvidenceGallery incident={incident} inspection={linkedInspection} />
          </Card>

          {/* Linked Inspection Details */}
          <Card
            title="Linked Vehicle Inspection"
            subtitle={
              linkedInspection
                ? `${linkedInspection.refNo} • ${formatDateTime(linkedInspection.createdAt)}`
                : `Inspection ID ${incident.inspectionId} not found`
            }
            action={
              linkedInspection ? (
                <Badge variant={INSPECTION_RESULT_META[linkedInspection.result].variant}>
                  {INSPECTION_RESULT_META[linkedInspection.result].label}
                </Badge>
              ) : undefined
            }
          >
            {!linkedInspection ? (
              <p className="text-sm text-slate-500">
                The linked inspection record ({incident.inspectionId}) is not present in the shared store.
              </p>
            ) : (
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
                  <div className="space-y-0.5">
                    <p className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <Car className="h-3.5 w-3.5" aria-hidden="true" />
                      Vehicle
                    </p>
                    <p className="font-mono font-bold text-navy-900">
                      {linkedInspection.vehicleNo}
                    </p>
                    <p className="text-xs text-slate-600">
                      {linkedInspection.vehicleType} • {linkedInspection.make}
                    </p>
                  </div>

                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Driver
                    </p>
                    <p className="font-semibold text-slate-900">
                      {linkedInspection.driver.name}
                    </p>
                    <p className="text-xs text-slate-600">
                      {linkedInspection.driver.phone ?? 'No phone'}
                      {linkedInspection.driver.idNumber
                        ? ` • ${linkedInspection.driver.idType ?? 'ID'}: ${linkedInspection.driver.idNumber}`
                        : ''}
                    </p>
                  </div>

                  <div className="space-y-0.5">
                    <p className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Inspecting Officer
                    </p>
                    <p className="font-semibold text-slate-900">
                      {inspectingOfficer?.name ?? linkedInspection.officerId}
                    </p>
                    <p className="text-xs text-slate-600">
                      {checkPost?.name ?? linkedInspection.checkPostId}
                    </p>
                  </div>

                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Trip Purpose & Destination
                    </p>
                    <p className="text-slate-900">{linkedInspection.purpose}</p>
                    <p className="text-xs text-slate-600">
                      To: {linkedInspection.destination}
                    </p>
                  </div>

                  <div className="space-y-0.5">
                    <p className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <IndianRupee className="h-3.5 w-3.5" aria-hidden="true" />
                      Cash Declared
                    </p>
                    <p className="font-semibold text-navy-900">
                      {formatCurrency(linkedInspection.cashAmount)}
                    </p>
                    <p className="text-xs text-slate-600">
                      {linkedInspection.cashPurpose ?? 'No purpose noted'}
                    </p>
                  </div>

                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Goods / Cargo
                    </p>
                    <p className="text-slate-800 text-xs leading-relaxed">
                      {linkedInspection.goods || 'None declared'}
                    </p>
                  </div>
                </div>

                {linkedInspection.passengers.length > 0 && (
                  <div className="pt-3 border-t border-slate-200 space-y-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      Passengers ({linkedInspection.passengers.length})
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {linkedInspection.passengers.map((p, idx) => (
                        <Badge key={idx} variant="neutral" dot={false}>
                          {p.name}
                          {p.phone ? ` (${p.phone})` : ''}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Document Checklist */}
                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      Document Checks
                    </p>
                    <Badge variant="amber" dot={false}>
                      Simulated Verification
                    </Badge>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold uppercase tracking-wide text-slate-600">
                            Document
                          </th>
                          <th className="px-3 py-2 text-left font-semibold uppercase tracking-wide text-slate-600">
                            Number
                          </th>
                          <th className="px-3 py-2 text-left font-semibold uppercase tracking-wide text-slate-600">
                            Expiry
                          </th>
                          <th className="px-3 py-2 text-left font-semibold uppercase tracking-wide text-slate-600">
                            Status
                          </th>
                          <th className="px-3 py-2 text-left font-semibold uppercase tracking-wide text-slate-600">
                            Remarks / Files
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 bg-white">
                        {linkedInspection.documents.map((doc) => (
                          <tr key={doc.type}>
                            <td className="px-3 py-2.5 font-semibold text-navy-900 whitespace-nowrap">
                              {DOC_TYPE_LABELS[doc.type] ?? doc.type}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                              {doc.number}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                              {doc.expiryDate ?? '—'}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <Badge variant={doc.status}>
                                {doc.status.charAt(0).toUpperCase() + doc.status.slice(1)}
                              </Badge>
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              <span>{doc.remarks ?? '—'}</span>
                              {doc.attachmentIds && doc.attachmentIds.length > 0 && (
                                <span className="ml-2 inline-block font-semibold text-navy-700">
                                  ({doc.attachmentIds.length} file
                                  {doc.attachmentIds.length === 1 ? '' : 's'})
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </Card>
        </div>

        {/* Right Column: Controls, Supervisory Review & Timeline */}
        <div className="xl:col-span-4 space-y-6">
          {/* Assignment & Workflow Controls */}
          <Card
            title="Assignment & Status"
            subtitle={
              canManage
                ? 'Update handling officer and workflow status'
                : 'Read-only view (supervisor/admin role required to modify)'
            }
          >
            <div className="space-y-4">
              {canManage ? (
                <>
                  <Select
                    label="Assigned Officer"
                    value={incident.assignedTo ?? ''}
                    onChange={(e) => handleAssignOfficer(e.target.value)}
                    options={[
                      { value: '', label: 'Unassigned' },
                      ...assignableUsers.map((u) => ({
                        value: u.id,
                        label: `${u.name} (${u.role})`,
                      })),
                    ]}
                  />
                  <Select
                    label="Workflow Status"
                    value={incident.status}
                    onChange={(e) =>
                      handleStatusChange(e.target.value as IncidentStatus)
                    }
                    options={INCIDENT_STATUSES.map((st) => ({
                      value: st.value,
                      label: st.label,
                    }))}
                  />
                  {incident.status !== 'closed' && (
                    <Button
                      variant="danger"
                      size="sm"
                      fullWidth
                      onClick={() => handleStatusChange('closed')}
                    >
                      Close incident with reason…
                    </Button>
                  )}
                </>
              ) : (
                <div className="space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase text-slate-500">
                      Assigned Officer
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-900">
                      <UserCheck className="h-4 w-4 text-navy-700" aria-hidden="true" />
                      {assignee?.name ?? 'Unassigned'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase text-slate-500">
                      Status
                    </span>
                    <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                  </div>
                </div>
              )}
            </div>
          </Card>

          {/* Closure / Supervisory Review Summary */}
          {reviewSummary &&
            (reviewSummary.latestClosure || reviewSummary.supervisoryNotes.length > 0) && (
              <Card
                title="Supervisory Review Summary"
                subtitle="Recorded from incident audit entries"
              >
                <div className="space-y-3 text-xs">
                  {reviewSummary.latestClosure && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <p className="font-semibold text-navy-900">
                        Latest Closure Record
                      </p>
                      <p className="text-slate-700">
                        {reviewSummary.latestClosure.note ?? reviewSummary.latestClosure.action}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {userMap.get(reviewSummary.latestClosure.userId)?.name ??
                          reviewSummary.latestClosure.userId}{' '}
                        • {formatDateTime(reviewSummary.latestClosure.time)}
                      </p>
                    </div>
                  )}

                  {reviewSummary.supervisoryNotes.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-semibold uppercase tracking-wide text-slate-600 text-[11px]">
                        Supervisory Notes ({reviewSummary.supervisoryNotes.length})
                      </p>
                      {reviewSummary.supervisoryNotes.map((entry, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-navy-100 bg-navy-50/60 p-2.5 space-y-1"
                        >
                          <p className="text-slate-800">{entry.note}</p>
                          <p className="text-[11px] text-slate-500">
                            {userMap.get(entry.userId)?.name ?? entry.userId} •{' '}
                            {formatDateTime(entry.time)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            )}

          {/* Add Supervisory Review Remark */}
          {canManage && (
            <Card
              title="Add Supervisory Review Remark"
              subtitle="Appended to the immutable audit timeline"
            >
              <form onSubmit={handleAddSupervisoryNote} className="space-y-3">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="supervisory-note"
                    className="text-xs font-semibold text-slate-800 tracking-wide uppercase"
                  >
                    Review Remarks
                  </label>
                  <textarea
                    id="supervisory-note"
                    rows={3}
                    value={reviewNote}
                    onChange={(e) => {
                      setReviewNote(e.target.value);
                      if (reviewError) setReviewError('');
                    }}
                    placeholder="Record supervisory verification findings, follow-up instructions, or receipt checks..."
                    className={[
                      'w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400',
                      reviewError
                        ? 'border-red-600 focus:border-red-700'
                        : 'border-slate-300 focus:border-navy-700',
                    ].join(' ')}
                  />
                  {reviewError && (
                    <p role="alert" className="text-xs font-medium text-red-700">
                      {reviewError}
                    </p>
                  )}
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  fullWidth
                  leftIcon={<MessageSquarePlus className="h-4 w-4" />}
                >
                  Save review remark
                </Button>
              </form>
            </Card>
          )}

          {/* Chronological Timeline */}
          <Card
            title={`Incident Timeline (${incident.timeline.length})`}
            subtitle={
              timelineOrder === 'asc' ? 'Oldest to newest' : 'Newest to oldest'
            }
            action={
              <button
                type="button"
                onClick={() =>
                  setTimelineOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                }
                className="text-xs font-semibold text-navy-700 hover:text-navy-900 cursor-pointer"
              >
                {timelineOrder === 'asc' ? 'Show newest first' : 'Show oldest first'}
              </button>
            }
          >
            {orderedTimeline.length === 0 ? (
              <p className="text-xs text-slate-500">No timeline entries recorded.</p>
            ) : (
              <ol className="relative space-y-4 border-l-2 border-slate-200 pl-4 ml-1.5">
                {orderedTimeline.map((entry, idx) => {
                  const actor = userMap.get(entry.userId)?.name ?? entry.userId;
                  return (
                    <li key={`${entry.time}-${idx}`} className="relative space-y-1">
                      <span
                        className="absolute -left-[22px] top-1 h-2.5 w-2.5 rounded-full border-2 border-white bg-navy-800"
                        aria-hidden="true"
                      />
                      <p className="text-xs font-semibold text-navy-900 leading-snug">
                        {entry.action}
                      </p>
                      {entry.note && (
                        <p className="text-xs text-slate-700 leading-relaxed">
                          {entry.note}
                        </p>
                      )}
                      <p className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        {formatDateTime(entry.time)} • {actor}
                      </p>
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        </div>
      </div>

      {/* Confirmation Modal before closing an incident */}
      <Modal
        open={closeModalOpen}
        onClose={() => setCloseModalOpen(false)}
        title="Confirm Incident Closure"
        description={`Closing ${incident.id} requires recording the authorized finding and closure reason.`}
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCloseModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              type="submit"
              form="close-incident-form"
            >
              Confirm & close incident
            </Button>
          </>
        }
      >
        <form
          id="close-incident-form"
          onSubmit={handleConfirmClose}
          className="space-y-4"
        >
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <strong>Authorized decision required:</strong> Clearly distinguish whether this report was cleared without confirmation, referred for further action, or confirmed as a violation by an authorized officer.
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-slate-800 tracking-wide uppercase">
              Finding Disposition <span className="text-red-700">*</span>
            </legend>
            {(
              [
                'cleared_on_review',
                'referred_action',
                'confirmed_violation',
              ] as ClosureDisposition[]
            ).map((opt) => (
              <label
                key={opt}
                className={[
                  'flex items-start gap-2.5 rounded-lg border p-3 text-xs cursor-pointer transition-colors',
                  closureDisposition === opt
                    ? 'border-navy-700 bg-navy-50 text-navy-900 font-semibold'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                ].join(' ')}
              >
                <input
                  type="radio"
                  name="closure-disposition"
                  checked={closureDisposition === opt}
                  onChange={() => setClosureDisposition(opt)}
                  className="mt-0.5 accent-navy-800"
                />
                <span>{CLOSURE_DISPOSITION_LABELS[opt]}</span>
              </label>
            ))}
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="closure-reason"
              className="text-xs font-semibold text-slate-800 tracking-wide uppercase"
            >
              Closure Reason <span className="text-red-700">*</span>
            </label>
            <textarea
              id="closure-reason"
              rows={3}
              required
              value={closureReason}
              onChange={(e) => {
                setClosureReason(e.target.value);
                if (closureError) setClosureError('');
              }}
              placeholder="Summarize the verification evidence or rationale supporting closure..."
              className={[
                'w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400',
                closureError
                  ? 'border-red-600 focus:border-red-700'
                  : 'border-slate-300 focus:border-navy-700',
              ].join(' ')}
            />
            {closureError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {closureError}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="closure-remarks"
              className="text-xs font-semibold text-slate-800 tracking-wide uppercase"
            >
              Additional Supervisory Remarks (Optional)
            </label>
            <textarea
              id="closure-remarks"
              rows={2}
              value={closureRemarks}
              onChange={(e) => setClosureRemarks(e.target.value)}
              placeholder="Reference voucher, station diary number, or follow-up note..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-navy-700"
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
