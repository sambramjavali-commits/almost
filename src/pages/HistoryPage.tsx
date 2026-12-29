import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  ExternalLink,
  Eye,
  FileText,
  History,
  IndianRupee,
  RotateCcw,
  Search,
} from 'lucide-react';
import { MediaEvidenceList } from '../components/field/MediaEvidenceList';
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  PageHeader,
  Select,
  Table,
  type BadgeVariant,
  type TableColumn,
} from '../components/ui';
import {
  getVehicleHistory,
  normalizeVehicleNo,
  useAppStore,
} from '../store';
import {
  DOCUMENT_TYPES,
  INCIDENT_CATEGORIES,
  INSPECTION_ISSUE_TYPES,
  VEHICLE_TYPES,
  type CheckPost,
  type DocumentType,
  type Incident,
  type IncidentCategory,
  type Inspection,
  type InspectionIssueType,
  type InspectionResult,
} from '../types';

const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

const DOC_LABEL_MAP = new Map<DocumentType, string>(
  DOCUMENT_TYPES.map((d) => [d.value, d.label])
);

const ISSUE_LABEL_MAP = new Map<InspectionIssueType, string>(
  INSPECTION_ISSUE_TYPES.map((i) => [i.value, i.label])
);

const INCIDENT_CATEGORY_MAP = new Map<IncidentCategory, string>(
  INCIDENT_CATEGORIES.map((c) => [c.value, c.label])
);

function resultMeta(result: InspectionResult): {
  label: string;
  variant: BadgeVariant;
} {
  if (result === 'suspected') {
    return { label: 'Suspected violation', variant: 'suspected' };
  }
  if (result === 'document_issue') {
    return { label: 'Document issue', variant: 'amber' };
  }
  return { label: 'Cleared', variant: 'cleared' };
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function dateDaysAgoInput(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

export function HistoryPage() {
  const currentUser = useAppStore((s) => s.currentUser);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const users = useAppStore((s) => s.users);
  const inspections = useAppStore((s) => s.inspections);
  const incidents = useAppStore((s) => s.incidents);

  const isOfficer = currentUser?.role === 'officer';
  const assignedPostId = currentUser?.checkPostId;

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPostId, setSelectedPostId] = useState('all');
  const [selectedVehicleType, setSelectedVehicleType] = useState('all');
  const [selectedResult, setSelectedResult] = useState<'all' | InspectionResult>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [selectedInspection, setSelectedInspection] = useState<Inspection | null>(null);

  const checkPostMap = useMemo(() => {
    const map = new Map<string, CheckPost>();
    for (const cp of checkPosts) map.set(cp.id, cp);
    return map;
  }, [checkPosts]);

  const userNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) map.set(u.id, u.name);
    return map;
  }, [users]);

  const incidentsByInspection = useMemo(() => {
    const map = new Map<string, Incident[]>();
    for (const inc of incidents) {
      const list = map.get(inc.inspectionId) ?? [];
      list.push(inc);
      map.set(inc.inspectionId, list);
    }
    return map;
  }, [incidents]);

  // Role scoping: officers only see inspections for their assigned check post
  const scopedInspections = useMemo(() => {
    const sorted = [...inspections].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    if (isOfficer) {
      if (!assignedPostId) return [];
      return sorted.filter((ins) => ins.checkPostId === assignedPostId);
    }
    return sorted;
  }, [inspections, isOfficer, assignedPostId]);

  const filteredInspections = useMemo(() => {
    const normalizedQuery = normalizeVehicleNo(searchQuery);
    const plainQuery = searchQuery.trim().toLowerCase();

    const fromMs = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : null;
    const toMs = toDate ? new Date(`${toDate}T23:59:59.999`).getTime() : null;

    return scopedInspections.filter((ins) => {
      if (!isOfficer && selectedPostId !== 'all' && ins.checkPostId !== selectedPostId) {
        return false;
      }
      if (selectedVehicleType !== 'all' && ins.vehicleType !== selectedVehicleType) {
        return false;
      }
      if (selectedResult !== 'all' && ins.result !== selectedResult) {
        return false;
      }
      const insMs = new Date(ins.createdAt).getTime();
      if (fromMs !== null && insMs < fromMs) return false;
      if (toMs !== null && insMs > toMs) return false;

      if (normalizedQuery || plainQuery) {
        const plateMatch =
          normalizedQuery.length > 0 &&
          normalizeVehicleNo(ins.vehicleNo).includes(normalizedQuery);
        const refMatch = ins.refNo.toLowerCase().includes(plainQuery);
        const driverMatch = ins.driver.name.toLowerCase().includes(plainQuery);
        if (!plateMatch && !refMatch && !driverMatch) return false;
      }
      return true;
    });
  }, [
    scopedInspections,
    isOfficer,
    selectedPostId,
    selectedVehicleType,
    selectedResult,
    fromDate,
    toDate,
    searchQuery,
  ]);

  const summary = useMemo(() => {
    let cleared = 0;
    let documentIssue = 0;
    let suspected = 0;
    let totalCash = 0;
    for (const ins of filteredInspections) {
      totalCash += Number(ins.cashAmount) || 0;
      if (ins.result === 'document_issue') documentIssue += 1;
      else if (ins.result === 'suspected') suspected += 1;
      else cleared += 1;
    }
    return { total: filteredInspections.length, cleared, documentIssue, suspected, totalCash };
  }, [filteredInspections]);

  const selectedVehicleHistory = useMemo(() => {
    if (!selectedInspection) return null;
    return getVehicleHistory(
      inspections,
      incidents,
      checkPosts,
      selectedInspection.vehicleNo
    );
  }, [selectedInspection, inspections, incidents, checkPosts]);

  const selectedIncidents = selectedInspection
    ? incidentsByInspection.get(selectedInspection.id) ?? []
    : [];

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedPostId('all');
    setSelectedVehicleType('all');
    setSelectedResult('all');
    setFromDate('');
    setToDate('');
  };

  const applyDatePreset = (preset: 'all' | 'today' | '7d' | '30d') => {
    if (preset === 'all') {
      setFromDate('');
      setToDate('');
      return;
    }
    const today = dateDaysAgoInput(0);
    setToDate(today);
    if (preset === 'today') setFromDate(today);
    else if (preset === '7d') setFromDate(dateDaysAgoInput(6));
    else setFromDate(dateDaysAgoInput(29));
  };

  const columns: TableColumn<Inspection>[] = [
    {
      key: 'refNo',
      header: 'Reference & Time',
      render: (ins) => (
        <div className="min-w-[140px]">
          <p className="font-mono text-xs font-semibold text-navy-900">{ins.refNo}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">{formatDateTime(ins.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'vehicleNo',
      header: 'Vehicle',
      render: (ins) => (
        <div className="min-w-[130px]">
          <p className="font-mono text-sm font-semibold text-slate-900">{ins.vehicleNo}</p>
          <p className="text-xs text-slate-600">{ins.vehicleType} • {ins.make}</p>
        </div>
      ),
    },
    {
      key: 'checkPost',
      header: 'Check Post',
      render: (ins) => {
        const cp = checkPostMap.get(ins.checkPostId);
        return (
          <div className="min-w-[170px]">
            <p className="text-xs font-medium text-slate-900">{cp?.name ?? ins.checkPostId}</p>
            <p className="text-[11px] text-slate-500">{userNameMap.get(ins.officerId) ?? ins.officerId}</p>
          </div>
        );
      },
    },
    {
      key: 'driver',
      header: 'Driver',
      render: (ins) => (
        <div>
          <p className="text-xs font-medium text-slate-900">{ins.driver.name}</p>
          {ins.passengers.length > 0 && (
            <p className="text-[11px] text-slate-500">
              +{ins.passengers.length} passenger(s)
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'cashAmount',
      header: 'Cash',
      align: 'right',
      render: (ins) => (
        <span className="font-medium text-slate-900 tabular-nums whitespace-nowrap text-xs">
          {INR_FORMATTER.format(Number(ins.cashAmount) || 0)}
        </span>
      ),
    },
    {
      key: 'result',
      header: 'Outcome',
      render: (ins) => {
        const meta = resultMeta(ins.result);
        const linked = incidentsByInspection.get(ins.id) ?? [];
        return (
          <div className="flex flex-col items-start gap-1">
            <Badge variant={meta.variant}>{meta.label}</Badge>
            {linked.length > 0 && (
              <span className="text-[11px] font-mono text-red-700">
                Incident: {linked[0].id}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (ins) => (
        <Button
          variant="secondary"
          size="sm"
          className="min-h-[38px]"
          leftIcon={<Eye className="h-3.5 w-3.5" />}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedInspection(ins);
          }}
        >
          View
        </Button>
      ),
    },
  ];

  const officerAssignedPostName = assignedPostId
    ? checkPostMap.get(assignedPostId)?.name ?? assignedPostId
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inspection History"
        subtitle={
          isOfficer
            ? officerAssignedPostName
              ? `Showing records restricted to your assigned check post: ${officerAssignedPostName}.`
              : 'No check post is currently assigned to your account.'
            : 'Search and audit inspections across all Shivamogga district check posts.'
        }
        badge={
          <div className="flex flex-wrap gap-2">
            <Badge variant="navy">
              {isOfficer ? 'Assigned Post Scope' : 'District-Wide'}
            </Badge>
            <Badge variant="neutral" dot={false}>
              Simulated Checks
            </Badge>
          </div>
        }
        actions={
          <Link to="/inspect">
            <Button size="sm" className="min-h-[44px] sm:min-h-[38px]">
              New Inspection
            </Button>
          </Link>
        }
      />

      {isOfficer && !assignedPostId && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">No check post assigned</p>
            <p className="text-xs text-amber-900 mt-0.5">
              Officer history views are restricted to an assigned check post. Ask an administrator to assign your account on <code className="font-mono">/admin</code> or <code className="font-mono">/checkposts</code>.
            </p>
          </div>
        </div>
      )}

      {/* Outcome summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Matching Records
          </p>
          <p className="mt-1 text-2xl font-bold text-navy-900 tabular-nums">
            {summary.total}
          </p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
            Cleared
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-2xl font-bold text-emerald-800 tabular-nums">
              {summary.cleared}
            </span>
            <Badge variant="cleared" className="hidden sm:inline-flex">Green</Badge>
          </div>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
            Document Issue
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-2xl font-bold text-amber-800 tabular-nums">
              {summary.documentIssue}
            </span>
            <Badge variant="amber" className="hidden sm:inline-flex">Amber</Badge>
          </div>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-red-800">
            Suspected Violation
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-2xl font-bold text-red-800 tabular-nums">
              {summary.suspected}
            </span>
            <Badge variant="suspected" className="hidden sm:inline-flex">Red</Badge>
          </div>
        </Card>
        <Card padding="sm" className="col-span-2 sm:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 inline-flex items-center gap-1">
            <IndianRupee className="h-3 w-3" aria-hidden="true" />
            Cash Recorded
          </p>
          <p className="mt-1 text-xl font-bold text-navy-900 tabular-nums truncate">
            {INR_FORMATTER.format(summary.totalCash)}
          </p>
        </Card>
      </div>

      {/* Filters */}
      <Card
        title="Search & Filters"
        subtitle="Vehicle number search ignores spaces, hyphens, and letter case."
        action={
          <Button
            variant="ghost"
            size="sm"
            className="min-h-[40px]"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            onClick={handleResetFilters}
          >
            Reset filters
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            <Input
              label="Vehicle No / Ref / Driver"
              placeholder="e.g. ka14mc4821"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leftIcon={<Search className="h-4 w-4" />}
              className="min-h-[44px]"
            />

            {isOfficer ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-slate-800 tracking-wide uppercase">
                  Check Post (Locked to Role)
                </span>
                <div className="flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-slate-100 px-3 text-sm text-slate-700">
                  {officerAssignedPostName ?? 'Unassigned'}
                </div>
              </div>
            ) : (
              <Select
                label="Check Post"
                value={selectedPostId}
                onChange={(e) => setSelectedPostId(e.target.value)}
                className="min-h-[44px]"
                options={[
                  { value: 'all', label: 'All check posts' },
                  ...checkPosts.map((cp) => ({ value: cp.id, label: cp.name })),
                ]}
              />
            )}

            <Select
              label="Vehicle Type"
              value={selectedVehicleType}
              onChange={(e) => setSelectedVehicleType(e.target.value)}
              className="min-h-[44px]"
              options={[
                { value: 'all', label: 'All vehicle types' },
                ...VEHICLE_TYPES.map((vt) => ({ value: vt, label: vt })),
              ]}
            />

            <Select
              label="Inspection Outcome"
              value={selectedResult}
              onChange={(e) =>
                setSelectedResult(e.target.value as 'all' | InspectionResult)
              }
              className="min-h-[44px]"
              options={[
                { value: 'all', label: 'All outcomes' },
                { value: 'cleared', label: 'Cleared' },
                { value: 'document_issue', label: 'Document issue' },
                { value: 'suspected', label: 'Suspected violation' },
              ]}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-end">
            <Input
              label="From Date"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="min-h-[44px]"
            />
            <Input
              label="To Date"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="min-h-[44px]"
            />
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'all', label: 'All time' },
                  { id: 'today', label: 'Today' },
                  { id: '7d', label: 'Last 7d' },
                  { id: '30d', label: 'Last 30d' },
                ] as const
              ).map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-[44px]"
                  leftIcon={preset.id === 'all' ? undefined : <Calendar className="h-3.5 w-3.5" />}
                  onClick={() => applyDatePreset(preset.id)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </Card>

      {/* Desktop table + mobile cards */}
      <Card
        title="Inspection Records"
        subtitle={`${filteredInspections.length} record(s) found • Tap any record for full evidence and details`}
        padding="none"
      >
        <div className="hidden md:block">
          <Table
            columns={columns}
            data={filteredInspections}
            keyExtractor={(ins) => ins.id}
            onRowClick={(ins) => setSelectedInspection(ins)}
            emptyMessage="No inspections match your current filters."
          />
        </div>

        <div className="md:hidden divide-y divide-slate-200">
          {filteredInspections.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-500">
              No inspections match your current filters.
            </p>
          ) : (
            filteredInspections.map((ins) => {
              const meta = resultMeta(ins.result);
              const cp = checkPostMap.get(ins.checkPostId);
              const linked = incidentsByInspection.get(ins.id) ?? [];
              return (
                <button
                  key={ins.id}
                  type="button"
                  onClick={() => setSelectedInspection(ins)}
                  className="w-full p-4 text-left space-y-2 hover:bg-navy-50/50 transition-colors cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-bold text-navy-900">
                        {ins.vehicleNo}
                      </p>
                      <p className="text-xs text-slate-600">
                        {ins.vehicleType} • {ins.make}
                      </p>
                    </div>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                  </div>
                  <div className="text-xs text-slate-700 space-y-0.5">
                    <p className="truncate font-medium">{cp?.name ?? ins.checkPostId}</p>
                    <p>
                      Driver: {ins.driver.name} • Cash:{' '}
                      {INR_FORMATTER.format(Number(ins.cashAmount) || 0)}
                    </p>
                    <p className="text-slate-500 font-mono">
                      {ins.refNo} • {formatDateTime(ins.createdAt)}
                    </p>
                  </div>
                  {linked.length > 0 && (
                    <Badge variant="reported" dot={false}>
                      Linked incident: {linked[0].id}
                    </Badge>
                  )}
                </button>
              );
            })
          )}
        </div>
      </Card>

      {/* Detailed inspection modal */}
      <Modal
        open={Boolean(selectedInspection)}
        onClose={() => setSelectedInspection(null)}
        size="xl"
        title={
          selectedInspection
            ? `${selectedInspection.vehicleNo} — ${selectedInspection.refNo}`
            : undefined
        }
        description={
          selectedInspection
            ? `${checkPostMap.get(selectedInspection.checkPostId)?.name ?? selectedInspection.checkPostId} • ${formatDateTime(selectedInspection.createdAt)}`
            : undefined
        }
        footer={
          selectedInspection && (
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div className="flex flex-wrap items-center gap-2">
                {selectedIncidents.map((inc) => (
                  <Link
                    key={inc.id}
                    to={`/incidents/${inc.id}`}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-900 hover:bg-red-100"
                  >
                    Open incident {inc.id}
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                ))}
              </div>
              <Button
                variant="secondary"
                className="min-h-[44px]"
                onClick={() => setSelectedInspection(null)}
              >
                Close
              </Button>
            </div>
          )
        }
      >
        {selectedInspection && (
          <div className="space-y-6">
            {/* Status + prior visits header */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={resultMeta(selectedInspection.result).variant}>
                  {resultMeta(selectedInspection.result).label}
                </Badge>
                <Badge variant="navy" dot={false}>
                  Centrally synced record
                </Badge>
                <Badge variant="neutral" dot={false}>
                  Simulated document checks
                </Badge>
              </div>
              {selectedVehicleHistory && selectedVehicleHistory.totalInspections > 1 && (
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-900">
                  <History className="h-3.5 w-3.5 text-navy-700" aria-hidden="true" />
                  <span>
                    Inspected {selectedVehicleHistory.totalInspections} times across{' '}
                    {selectedVehicleHistory.checkPostCount} post(s)
                  </span>
                </div>
              )}
            </div>

            {/* Vehicle & trip details */}
            <section className="space-y-2.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Vehicle & Trip Details
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
                {[
                  { label: 'Registration No', value: selectedInspection.vehicleNo, mono: true },
                  { label: 'Vehicle Type', value: selectedInspection.vehicleType },
                  { label: 'Make / Model', value: selectedInspection.make },
                  { label: 'Purpose', value: selectedInspection.purpose },
                  { label: 'Destination', value: selectedInspection.destination },
                  {
                    label: 'Inspecting Officer',
                    value:
                      userNameMap.get(selectedInspection.officerId) ??
                      selectedInspection.officerId,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      {item.label}
                    </p>
                    <p
                      className={`mt-0.5 text-sm font-medium text-navy-900 ${
                        item.mono ? 'font-mono' : ''
                      }`}
                    >
                      {item.value || '—'}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Driver & passengers */}
            <section className="space-y-2.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Driver & Passengers
              </h4>
              <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                      Driver Name
                    </p>
                    <p className="font-semibold text-navy-900">
                      {selectedInspection.driver.name}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                      Phone
                    </p>
                    <p className="text-slate-800">
                      {selectedInspection.driver.phone || 'Not provided'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                      ID Proof
                    </p>
                    <p className="text-slate-800">
                      {selectedInspection.driver.idType
                        ? `${selectedInspection.driver.idType}${
                            selectedInspection.driver.idNumber
                              ? ` (${selectedInspection.driver.idNumber})`
                              : ''
                          }`
                        : 'Not provided'}
                    </p>
                  </div>
                </div>

                {selectedInspection.passengers.length > 0 && (
                  <div className="border-t border-slate-200 pt-2.5">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold mb-1.5">
                      Passengers ({selectedInspection.passengers.length})
                    </p>
                    <ul className="flex flex-wrap gap-2">
                      {selectedInspection.passengers.map((p, idx) => (
                        <li
                          key={`${p.name}-${idx}`}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800"
                        >
                          {p.name}
                          {p.phone ? ` • ${p.phone}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </section>

            {/* Recorded issues, override reason & remarks */}
            {(selectedInspection.issues?.length ||
              selectedInspection.issueDescription ||
              selectedInspection.overrideReason ||
              selectedInspection.remarks) && (
              <section className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Recorded Issues, Override Reason & Remarks
                </h4>
                <div className="space-y-2.5">
                  {selectedInspection.issues && selectedInspection.issues.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {selectedInspection.issues.map((issue) => (
                        <Badge
                          key={issue}
                          variant={issue === 'document_issue' ? 'amber' : 'red'}
                        >
                          {ISSUE_LABEL_MAP.get(issue) ?? issue}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {selectedInspection.issueDescription && (
                    <div
                      className={`rounded-lg border p-3 text-sm ${
                        selectedInspection.result === 'document_issue'
                          ? 'border-amber-300 bg-amber-50 text-amber-950'
                          : 'border-red-200 bg-red-50 text-red-950'
                      }`}
                    >
                      <p className="text-xs font-semibold uppercase tracking-wide">
                        Issue Description
                      </p>
                      <p className="mt-1">{selectedInspection.issueDescription}</p>
                    </div>
                  )}

                  {selectedInspection.overrideReason && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                      <p className="text-xs font-semibold uppercase tracking-wide">
                        All Clear Override Reason
                      </p>
                      <p className="mt-1">{selectedInspection.overrideReason}</p>
                    </div>
                  )}

                  {selectedInspection.remarks && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                        Officer Remarks
                      </p>
                      <p className="mt-1">{selectedInspection.remarks}</p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Cash & Goods */}
            <section className="space-y-2.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Cash & Goods Declared
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                    Cash Amount
                  </p>
                  <p className="mt-0.5 font-bold text-navy-900">
                    {INR_FORMATTER.format(Number(selectedInspection.cashAmount) || 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                    Cash Purpose
                  </p>
                  <p className="mt-0.5 text-slate-800">
                    {selectedInspection.cashPurpose || 'Not specified'}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                    Goods Carried
                  </p>
                  <p className="mt-0.5 text-slate-800">
                    {selectedInspection.goods || 'None declared'}
                  </p>
                </div>
              </div>
            </section>

            {/* Documents + per-document IndexedDB attachment previews */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Document Checks
                </h4>
                <Badge variant="amber" dot={false}>
                  Simulated
                </Badge>
              </div>
              <div className="space-y-2.5">
                {selectedInspection.documents.map((doc, idx) => (
                  <div
                    key={`${doc.type}-${idx}`}
                    className={`rounded-lg border p-3 space-y-2 ${
                      doc.status === 'verified'
                        ? 'border-slate-200 bg-white'
                        : doc.status === 'missing'
                          ? 'border-red-200 bg-red-50/40'
                          : 'border-amber-200 bg-amber-50/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-2">
                        <FileText className="h-4 w-4 text-navy-700" aria-hidden="true" />
                        <span className="text-sm font-semibold text-navy-900">
                          {DOC_LABEL_MAP.get(doc.type) ?? doc.type}
                        </span>
                        <span className="font-mono text-xs text-slate-600">
                          {doc.number}
                        </span>
                      </div>
                      <Badge variant={doc.status}>
                        {doc.status.charAt(0).toUpperCase() + doc.status.slice(1)}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span>Expiry: {doc.expiryDate || 'Not recorded'}</span>
                      {doc.remarks && <span>Note: {doc.remarks}</span>}
                    </div>
                    {doc.attachmentIds && doc.attachmentIds.length > 0 && (
                      <MediaEvidenceList
                        mediaIds={doc.attachmentIds}
                        kindHint="document"
                      />
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Vehicle photos & video evidence */}
            {(selectedInspection.photos.length > 0 ||
              (selectedInspection.photoIds?.length ?? 0) > 0 ||
              selectedInspection.videoId) && (
              <section className="space-y-4">
                <MediaEvidenceList
                  title="Vehicle Photos"
                  mediaIds={selectedInspection.photoIds}
                  legacyDataUrls={selectedInspection.photos}
                  kindHint="vehicle_photo"
                />
                {selectedInspection.videoId && (
                  <MediaEvidenceList
                    title="Inspection Video"
                    mediaIds={[selectedInspection.videoId]}
                    kindHint="video"
                  />
                )}
              </section>
            )}

            {/* Linked Incidents */}
            {selectedIncidents.length > 0 && (
              <section className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Linked Suspected Violation Incident(s)
                </h4>
                <div className="space-y-2">
                  {selectedIncidents.map((inc) => (
                    <div
                      key={inc.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3.5"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-red-900">
                            {inc.id}
                          </span>
                          <Badge variant={inc.status}>
                            {inc.status.charAt(0).toUpperCase() + inc.status.slice(1)}
                          </Badge>
                          <Badge variant="navy" dot={false}>
                            {INCIDENT_CATEGORY_MAP.get(inc.category) ?? inc.category}
                          </Badge>
                        </div>
                        <p className="text-xs text-red-900">{inc.description}</p>
                      </div>
                      <Link
                        to={`/incidents/${inc.id}`}
                        className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100 shrink-0"
                      >
                        View incident
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
