import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Map as MapIcon,
  MapPin,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Search,
  Users,
} from 'lucide-react';
import {
  CheckPostLocationPicker,
  CheckPostOverviewMap,
  SHIVAMOGGA_CENTER,
} from '../components/field/CheckPostLocationMap';
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  PageHeader,
  Select,
  Table,
  type TableColumn,
} from '../components/ui';
import { useAppStore } from '../store';
import {
  CHECK_POST_CATEGORIES,
  type CheckPost,
  type CheckPostCategory,
  type CheckPostStatus,
} from '../types';

interface CheckPostFormState {
  name: string;
  policeStation: string;
  category: CheckPostCategory;
  status: CheckPostStatus;
  lat: string;
  lng: string;
  officerIds: string[];
}

interface CheckPostRow {
  post: CheckPost;
  totalInspections: number;
  cleared: number;
  docIssues: number;
  suspected: number;
  openIncidents: number;
  officerNames: string[];
}

const DEFAULT_FORM: CheckPostFormState = {
  name: '',
  policeStation: '',
  category: 'Highway',
  status: 'active',
  lat: SHIVAMOGGA_CENTER[0].toFixed(6),
  lng: SHIVAMOGGA_CENTER[1].toFixed(6),
  officerIds: [],
};

function isOutsideShivamoggaArea(lat: number, lng: number): boolean {
  return lat < 13.1 || lat > 14.9 || lng < 74.4 || lng > 76.4;
}

export function CheckPostsPage() {
  const currentUser = useAppStore((s) => s.currentUser);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const users = useAppStore((s) => s.users);
  const inspections = useAppStore((s) => s.inspections);
  const incidents = useAppStore((s) => s.incidents);
  const addCheckPost = useAppStore((s) => s.addCheckPost);
  const updateCheckPost = useAppStore((s) => s.updateCheckPost);

  const canEdit = currentUser?.role === 'admin';

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CheckPostStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | CheckPostCategory>('all');
  const [stationFilter, setStationFilter] = useState<string>('all');
  const [showOverviewMap, setShowOverviewMap] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<CheckPost | null>(null);
  const [form, setForm] = useState<CheckPostFormState>(DEFAULT_FORM);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const [toggleTarget, setToggleTarget] = useState<CheckPost | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const userMap = useMemo(() => {
    const map = new Map(users.map((u) => [u.id, u]));
    return map;
  }, [users]);

  const policeStations = useMemo(() => {
    return Array.from(new Set(checkPosts.map((cp) => cp.policeStation))).sort();
  }, [checkPosts]);

  const rows = useMemo<CheckPostRow[]>(() => {
    return checkPosts.map((post) => {
      const postInspections = inspections.filter((i) => i.checkPostId === post.id);
      let cleared = 0;
      let docIssues = 0;
      let suspected = 0;
      for (const ins of postInspections) {
        if (ins.result === 'document_issue') docIssues += 1;
        else if (ins.result === 'suspected') suspected += 1;
        else cleared += 1;
      }
      const openIncidents = incidents.filter(
        (inc) => inc.checkPostId === post.id && inc.status !== 'closed'
      ).length;
      const officerNames = post.officerIds.map(
        (uid) => userMap.get(uid)?.name ?? uid
      );
      return {
        post,
        totalInspections: postInspections.length,
        cleared,
        docIssues,
        suspected,
        openIncidents,
        officerNames,
      };
    });
  }, [checkPosts, inspections, incidents, userMap]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      const { post } = row;
      if (statusFilter !== 'all' && post.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && post.category !== categoryFilter) return false;
      if (stationFilter !== 'all' && post.policeStation !== stationFilter) return false;
      if (q) {
        const hay = `${post.name} ${post.policeStation} ${post.category} ${post.id} ${row.officerNames.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, statusFilter, categoryFilter, stationFilter, search]);

  const assignableUsers = useMemo(() => {
    return users.filter(
      (u) => u.role === 'officer' || form.officerIds.includes(u.id)
    );
  }, [users, form.officerIds]);

  const parsedLat = Number(form.lat);
  const parsedLng = Number(form.lng);
  const validFormCoords =
    form.lat.trim() !== '' &&
    form.lng.trim() !== '' &&
    Number.isFinite(parsedLat) &&
    Number.isFinite(parsedLng) &&
    parsedLat >= -90 &&
    parsedLat <= 90 &&
    parsedLng >= -180 &&
    parsedLng <= 180;

  const openAddModal = () => {
    if (!canEdit) return;
    setEditingPost(null);
    setForm(DEFAULT_FORM);
    setFormErrors({});
    setModalOpen(true);
  };

  const openEditModal = (post: CheckPost) => {
    if (!canEdit) return;
    setEditingPost(post);
    setForm({
      name: post.name,
      policeStation: post.policeStation,
      category: post.category,
      status: post.status,
      lat: post.lat.toFixed(6),
      lng: post.lng.toFixed(6),
      officerIds: [...post.officerIds],
    });
    setFormErrors({});
    setModalOpen(true);
  };

  const handleToggleOfficer = (userId: string) => {
    setForm((prev) => ({
      ...prev,
      officerIds: prev.officerIds.includes(userId)
        ? prev.officerIds.filter((id) => id !== userId)
        : [...prev.officerIds, userId],
    }));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;

    const errors: Record<string, string> = {};
    if (!form.name.trim()) {
      errors.name = 'Check post name is required.';
    }
    if (!form.policeStation.trim()) {
      errors.policeStation = 'Police station name is required.';
    }
    const latNum = Number(form.lat);
    const lngNum = Number(form.lng);
    if (form.lat.trim() === '' || !Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
      errors.lat = 'Enter a valid latitude between -90 and 90.';
    }
    if (form.lng.trim() === '' || !Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) {
      errors.lng = 'Enter a valid longitude between -180 and 180.';
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setFormErrors({});
    if (editingPost) {
      const updated = updateCheckPost(editingPost.id, {
        name: form.name.trim(),
        policeStation: form.policeStation.trim(),
        category: form.category,
        status: form.status,
        lat: Number(latNum.toFixed(6)),
        lng: Number(lngNum.toFixed(6)),
        officerIds: form.officerIds,
      });
      if (updated) {
        setFeedback({
          kind: 'success',
          text: `Updated "${updated.name}" and synced officer assignments.`,
        });
      } else {
        setFeedback({
          kind: 'error',
          text: 'Could not update the selected check post. It may have been removed.',
        });
      }
    } else {
      const created = addCheckPost({
        name: form.name.trim(),
        policeStation: form.policeStation.trim(),
        category: form.category,
        status: form.status,
        lat: Number(latNum.toFixed(6)),
        lng: Number(lngNum.toFixed(6)),
        officerIds: form.officerIds,
      });
      setFeedback({
        kind: 'success',
        text: `Added check post "${created.name}" (${created.status}).`,
      });
    }
    setModalOpen(false);
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const handleConfirmToggleStatus = () => {
    if (!canEdit || !toggleTarget) return;
    const nextStatus: CheckPostStatus =
      toggleTarget.status === 'active' ? 'inactive' : 'active';
    const updated = updateCheckPost(toggleTarget.id, { status: nextStatus });
    if (updated) {
      setFeedback({
        kind: 'success',
        text: `"${updated.name}" is now marked ${nextStatus === 'active' ? 'Active' : 'Inactive'}.`,
      });
    } else {
      setFeedback({
        kind: 'error',
        text: 'Failed to update check post status.',
      });
    }
    setToggleTarget(null);
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const columns: TableColumn<CheckPostRow>[] = [
    {
      key: 'post',
      header: 'Check Post',
      render: (row) => (
        <div className="min-w-[200px]">
          <p className="font-semibold text-navy-900">{row.post.name}</p>
          <p className="text-xs text-slate-600 mt-0.5">
            {row.post.policeStation} • {row.post.category}
          </p>
          <p className="font-mono text-[11px] text-slate-500 mt-0.5">
            {row.post.lat.toFixed(5)}, {row.post.lng.toFixed(5)}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <Badge variant={row.post.status === 'active' ? 'active' : 'inactive'}>
          {row.post.status === 'active' ? 'Active' : 'Inactive'}
        </Badge>
      ),
    },
    {
      key: 'officers',
      header: 'Assigned Officers',
      render: (row) =>
        row.officerNames.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 max-w-[220px]">
            {row.officerNames.map((name) => (
              <Badge key={name} variant="navy" dot={false}>
                {name}
              </Badge>
            ))}
          </div>
        ) : (
          <Badge variant="amber" dot={false}>
            Unassigned
          </Badge>
        ),
    },
    {
      key: 'stats',
      header: 'Inspections',
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5 min-w-[170px]">
          <Badge variant="neutral" dot={false}>
            {row.totalInspections} total
          </Badge>
          {row.docIssues > 0 && (
            <Badge variant="amber">{row.docIssues} doc issue</Badge>
          )}
          {row.suspected > 0 && (
            <Badge variant="suspected">{row.suspected} suspected</Badge>
          )}
        </div>
      ),
    },
    {
      key: 'openIncidents',
      header: 'Open Incidents',
      align: 'right',
      render: (row) =>
        row.openIncidents > 0 ? (
          <Badge variant="reported">{row.openIncidents} open</Badge>
        ) : (
          <span className="text-xs text-slate-500">0</span>
        ),
    },
    ...(canEdit
      ? [
          {
            key: 'actions',
            header: 'Actions',
            align: 'right' as const,
            render: (row: CheckPostRow) => (
              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  className="min-h-[38px]"
                  leftIcon={<Pencil className="h-3.5 w-3.5" />}
                  onClick={() => openEditModal(row.post)}
                >
                  Edit
                </Button>
                <Button
                  variant={row.post.status === 'active' ? 'ghost' : 'success'}
                  size="sm"
                  className="min-h-[38px]"
                  leftIcon={<Power className="h-3.5 w-3.5" />}
                  onClick={() => setToggleTarget(row.post)}
                >
                  {row.post.status === 'active' ? 'Deactivate' : 'Activate'}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const activeCount = checkPosts.filter((cp) => cp.status === 'active').length;
  const unassignedCount = checkPosts.filter((cp) => cp.officerIds.length === 0).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Check Post Management"
        subtitle="Browse Shivamogga district check posts, coordinates, assigned officers, and inspection counts."
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="active">{activeCount} active</Badge>
            <Badge variant="neutral" dot={false}>
              {canEdit ? 'Admin Edit Access' : 'View Only'}
            </Badge>
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="min-h-[44px] sm:min-h-[38px]"
              leftIcon={<MapIcon className="h-4 w-4" />}
              onClick={() => setShowOverviewMap((prev) => !prev)}
            >
              {showOverviewMap ? 'Hide map' : 'Show map'}
            </Button>
            {canEdit && (
              <Button
                size="sm"
                className="min-h-[44px] sm:min-h-[38px]"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={openAddModal}
              >
                Add check post
              </Button>
            )}
          </div>
        }
      />

      {!canEdit && (
        <div className="flex items-start gap-2.5 rounded-xl border border-navy-100 bg-navy-50 px-4 py-3 text-sm text-navy-900">
          <AlertCircle className="h-4 w-4 shrink-0 text-navy-700 mt-0.5" aria-hidden="true" />
          <p>
            <strong>Read-only view:</strong> Only administrators can add, edit,
            activate/deactivate check posts, or reassign officers.
          </p>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.kind === 'success'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-red-300 bg-red-50 text-red-900'
          }`}
        >
          {feedback.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Quick KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Total Posts
          </p>
          <p className="mt-1 text-2xl font-bold text-navy-900">{checkPosts.length}</p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
            Active
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-800">{activeCount}</p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
            Inactive
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-800">
            {checkPosts.length - activeCount}
          </p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
            Unassigned Posts
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-800">{unassignedCount}</p>
        </Card>
      </div>

      {/* Filters */}
      <Card
        title="Search & Filters"
        action={
          <Button
            variant="ghost"
            size="sm"
            className="min-h-[40px]"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            onClick={() => {
              setSearch('');
              setStatusFilter('all');
              setCategoryFilter('all');
              setStationFilter('all');
            }}
          >
            Reset
          </Button>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <Input
            label="Search"
            placeholder="Name, station, or officer"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            leftIcon={<Search className="h-4 w-4" />}
            className="min-h-[44px]"
          />
          <Select
            label="Status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | CheckPostStatus)}
            className="min-h-[44px]"
            options={[
              { value: 'all', label: 'All statuses' },
              { value: 'active', label: 'Active' },
              { value: 'inactive', label: 'Inactive' },
            ]}
          />
          <Select
            label="Category"
            value={categoryFilter}
            onChange={(e) =>
              setCategoryFilter(e.target.value as 'all' | CheckPostCategory)
            }
            className="min-h-[44px]"
            options={[
              { value: 'all', label: 'All categories' },
              ...CHECK_POST_CATEGORIES.map((cat) => ({ value: cat, label: cat })),
            ]}
          />
          <Select
            label="Police Station"
            value={stationFilter}
            onChange={(e) => setStationFilter(e.target.value)}
            className="min-h-[44px]"
            options={[
              { value: 'all', label: 'All police stations' },
              ...policeStations.map((ps) => ({ value: ps, label: ps })),
            ]}
          />
        </div>
      </Card>

      {/* Overview map */}
      {showOverviewMap && (
        <Card
          title="District Check Post Map"
          subtitle="Green (A) = Active, Grey (I) = Inactive. Click a pin for details."
        >
          <CheckPostOverviewMap
            posts={filteredRows.map((r) => r.post)}
            onSelectPost={canEdit ? (post) => openEditModal(post) : undefined}
          />
        </Card>
      )}

      {/* List: Table on desktop, cards on mobile */}
      <Card
        title="Configured Check Posts"
        subtitle={`${filteredRows.length} check post(s) shown`}
        padding="none"
      >
        <div className="hidden lg:block">
          <Table
            columns={columns}
            data={filteredRows}
            keyExtractor={(row) => row.post.id}
            emptyMessage="No check posts match the selected filters."
          />
        </div>

        <div className="lg:hidden divide-y divide-slate-200">
          {filteredRows.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-500">
              No check posts match the selected filters.
            </p>
          ) : (
            filteredRows.map((row) => (
              <div key={row.post.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-navy-900">
                      {row.post.name}
                    </p>
                    <p className="text-xs text-slate-600">
                      {row.post.policeStation} • {row.post.category}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 mt-0.5">
                      {row.post.lat.toFixed(5)}, {row.post.lng.toFixed(5)}
                    </p>
                  </div>
                  <Badge variant={row.post.status === 'active' ? 'active' : 'inactive'}>
                    {row.post.status === 'active' ? 'Active' : 'Inactive'}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="neutral" dot={false}>
                    {row.totalInspections} inspections
                  </Badge>
                  {row.docIssues > 0 && (
                    <Badge variant="amber">{row.docIssues} doc issue</Badge>
                  )}
                  {row.suspected > 0 && (
                    <Badge variant="suspected">{row.suspected} suspected</Badge>
                  )}
                  {row.openIncidents > 0 && (
                    <Badge variant="reported">{row.openIncidents} open incident(s)</Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700">
                  <Users className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  {row.officerNames.length > 0 ? (
                    row.officerNames.join(', ')
                  ) : (
                    <span className="text-amber-800 font-medium">No officers assigned</span>
                  )}
                </div>

                {canEdit && (
                  <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <Button
                      variant="secondary"
                      className="min-h-[44px] flex-1"
                      leftIcon={<Pencil className="h-4 w-4" />}
                      onClick={() => openEditModal(row.post)}
                    >
                      Edit post
                    </Button>
                    <Button
                      variant={row.post.status === 'active' ? 'secondary' : 'success'}
                      className="min-h-[44px] flex-1"
                      leftIcon={<Power className="h-4 w-4" />}
                      onClick={() => setToggleTarget(row.post)}
                    >
                      {row.post.status === 'active' ? 'Deactivate' : 'Activate'}
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </Card>

      {/* Add / Edit Check Post Modal (Admin only) */}
      <Modal
        open={modalOpen && canEdit}
        onClose={() => setModalOpen(false)}
        title={editingPost ? `Edit Check Post — ${editingPost.id}` : 'Add Check Post'}
        description="Fill required details, click or drag on the map to pick coordinates, and assign officers."
        size="xl"
        footer={
          <>
            <Button
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="checkpost-form"
              className="min-h-[44px]"
            >
              {editingPost ? 'Save changes' : 'Create check post'}
            </Button>
          </>
        }
      >
        <form id="checkpost-form" onSubmit={handleSave} className="space-y-5" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Check Post Name"
              required
              placeholder="e.g. Tunga Bridge Approach, Shivamogga"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              error={formErrors.name}
              className="min-h-[44px]"
            />
            <Input
              label="Police Station"
              required
              placeholder="e.g. Shivamogga Rural PS"
              value={form.policeStation}
              onChange={(e) =>
                setForm((p) => ({ ...p, policeStation: e.target.value }))
              }
              error={formErrors.policeStation}
              className="min-h-[44px]"
            />
            <Select
              label="Category"
              value={form.category}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  category: e.target.value as CheckPostCategory,
                }))
              }
              className="min-h-[44px]"
              options={CHECK_POST_CATEGORIES.map((cat) => ({
                value: cat,
                label: cat,
              }))}
            />
            <Select
              label="Status"
              value={form.status}
              onChange={(e) =>
                setForm((p) => ({ ...p, status: e.target.value as CheckPostStatus }))
              }
              className="min-h-[44px]"
              options={[
                { value: 'active', label: 'Active' },
                { value: 'inactive', label: 'Inactive' },
              ]}
            />
          </div>

          {/* Coordinates + Interactive Leaflet Picker */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-navy-700" aria-hidden="true" />
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-800">
                  Location Coordinates (Click map or drag pin)
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-[40px]"
                onClick={() =>
                  setForm((p) => ({
                    ...p,
                    lat: SHIVAMOGGA_CENTER[0].toFixed(6),
                    lng: SHIVAMOGGA_CENTER[1].toFixed(6),
                  }))
                }
              >
                Center on Shivamogga
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Latitude"
                required
                type="number"
                step="0.000001"
                value={form.lat}
                onChange={(e) => setForm((p) => ({ ...p, lat: e.target.value }))}
                error={formErrors.lat}
                className="min-h-[44px] font-mono"
              />
              <Input
                label="Longitude"
                required
                type="number"
                step="0.000001"
                value={form.lng}
                onChange={(e) => setForm((p) => ({ ...p, lng: e.target.value }))}
                error={formErrors.lng}
                className="min-h-[44px] font-mono"
              />
            </div>

            {validFormCoords && isOutsideShivamoggaArea(parsedLat, parsedLng) && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
                <p>
                  These coordinates are outside the typical Shivamogga district area. Please confirm they are intentional.
                </p>
              </div>
            )}

            <CheckPostLocationPicker
              lat={parsedLat}
              lng={parsedLng}
              status={form.status}
              existingPosts={checkPosts}
              editingPostId={editingPost?.id}
              onChange={(lat, lng) => {
                setForm((p) => ({
                  ...p,
                  lat: lat.toFixed(6),
                  lng: lng.toFixed(6),
                }));
                setFormErrors((prev) => {
                  const { lat: _l, lng: _g, ...rest } = prev;
                  return rest;
                });
              }}
            />
          </div>

          {/* Officer assignment */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-800">
                Assign Officers ({form.officerIds.length} selected)
              </span>
              <span className="text-[11px] text-slate-500">
                Reassigning an officer automatically removes them from their previous post.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {assignableUsers.map((user) => {
                const checked = form.officerIds.includes(user.id);
                const currentPost = user.checkPostId
                  ? checkPosts.find((cp) => cp.id === user.checkPostId)
                  : undefined;
                const willMove =
                  checked &&
                  currentPost &&
                  currentPost.id !== editingPost?.id;

                return (
                  <label
                    key={user.id}
                    className={`flex min-h-[48px] items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                      checked
                        ? 'border-navy-600 bg-navy-50 text-navy-900'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleOfficer(user.id)}
                      className="mt-0.5 h-4 w-4 accent-navy-800"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-navy-900">{user.name}</p>
                      <p className="text-[11px] text-slate-600">
                        {currentPost
                          ? willMove
                            ? `Will move from: ${currentPost.policeStation}`
                            : `Assigned: ${currentPost.policeStation}`
                          : 'Currently unassigned'}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </form>
      </Modal>

      {/* Activate / Deactivate Confirmation Modal */}
      <Modal
        open={Boolean(toggleTarget)}
        onClose={() => setToggleTarget(null)}
        title={
          toggleTarget?.status === 'active'
            ? 'Deactivate Check Post?'
            : 'Activate Check Post?'
        }
        description={toggleTarget?.name}
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setToggleTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant={toggleTarget?.status === 'active' ? 'danger' : 'success'}
              className="min-h-[44px]"
              onClick={handleConfirmToggleStatus}
            >
              {toggleTarget?.status === 'active' ? 'Yes, deactivate' : 'Yes, activate'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-700">
          {toggleTarget?.status === 'active'
            ? 'Deactivating marks this check post as Inactive on the dashboard and map. Historical inspections remain preserved.'
            : 'Activating marks this check post as Active for ongoing election monitoring and inspections.'}
        </p>
      </Modal>
    </div>
  );
}
