import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Pencil,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react';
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
import { ROLE_LABELS } from '../config/routes';
import { useAppStore } from '../store';
import type { User, UserRole } from '../types';

const ROLE_BADGE_VARIANT: Record<UserRole, BadgeVariant> = {
  officer: 'active',
  supervisor: 'navy',
  admin: 'amber',
};

interface PendingChange {
  user: User;
  nextRole: UserRole;
  nextCheckPostId: string | undefined;
}

export function AdminPage() {
  const currentUser = useAppStore((s) => s.currentUser);
  const users = useAppStore((s) => s.users);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const inspections = useAppStore((s) => s.inspections);
  const incidents = useAppStore((s) => s.incidents);
  const updateUser = useAppStore((s) => s.updateUser);
  const resetDemoData = useAppStore((s) => s.resetDemoData);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [assignmentFilter, setAssignmentFilter] = useState<'all' | 'assigned' | 'unassigned'>('all');

  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [draftRole, setDraftRole] = useState<UserRole>('officer');
  const [draftPostId, setDraftPostId] = useState<string>('');
  const [editError, setEditError] = useState('');

  const [confirmChange, setConfirmChange] = useState<PendingChange | null>(null);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const checkPostMap = useMemo(() => {
    return new Map(checkPosts.map((cp) => [cp.id, cp]));
  }, [checkPosts]);

  const inspectionCountByUser = useMemo(() => {
    const map = new Map<string, number>();
    for (const ins of inspections) {
      map.set(ins.officerId, (map.get(ins.officerId) ?? 0) + 1);
    }
    return map;
  }, [inspections]);

  const stats = useMemo(() => {
    const officers = users.filter((u) => u.role === 'officer');
    const assignedOfficers = officers.filter((u) => Boolean(u.checkPostId)).length;
    const supervisors = users.filter((u) => u.role === 'supervisor').length;
    const admins = users.filter((u) => u.role === 'admin').length;
    const activePosts = checkPosts.filter((cp) => cp.status === 'active').length;
    return {
      totalUsers: users.length,
      officers: officers.length,
      assignedOfficers,
      unassignedOfficers: officers.length - assignedOfficers,
      supervisors,
      admins,
      activePosts,
      totalPosts: checkPosts.length,
      totalInspections: inspections.length,
      openIncidents: incidents.filter((i) => i.status !== 'closed').length,
    };
  }, [users, checkPosts, inspections, incidents]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (assignmentFilter === 'assigned' && !u.checkPostId) return false;
      if (assignmentFilter === 'unassigned' && u.checkPostId) return false;
      if (q) {
        const postName = u.checkPostId ? checkPostMap.get(u.checkPostId)?.name ?? '' : '';
        const hay = `${u.name} ${u.id} ${ROLE_LABELS[u.role]} ${postName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [users, roleFilter, assignmentFilter, search, checkPostMap]);

  const isRoleLocked = (user: User): { locked: boolean; reason?: string } => {
    if (user.id === currentUser?.id && user.role === 'admin') {
      return {
        locked: true,
        reason: 'Self-demotion is blocked in this demo UI to preserve admin access.',
      };
    }
    if (user.role === 'admin' && stats.admins <= 1) {
      return {
        locked: true,
        reason: 'At least one administrator account must remain active.',
      };
    }
    return { locked: false };
  };

  const openEdit = (user: User) => {
    setEditingUser(user);
    setDraftRole(user.role);
    setDraftPostId(user.checkPostId ?? '');
    setEditError('');
  };

  const handleRequestSave = () => {
    if (!editingUser) return;
    setEditError('');

    const lock = isRoleLocked(editingUser);
    if (lock.locked && draftRole !== editingUser.role) {
      setEditError(lock.reason ?? 'This role cannot be changed.');
      return;
    }

    const nextCheckPostId = draftPostId || undefined;
    if (draftRole === editingUser.role && nextCheckPostId === editingUser.checkPostId) {
      setEditingUser(null);
      return;
    }

    setConfirmChange({
      user: editingUser,
      nextRole: draftRole,
      nextCheckPostId,
    });
    setEditingUser(null);
  };

  const handleConfirmApply = () => {
    if (!confirmChange) return;
    const { user, nextRole, nextCheckPostId } = confirmChange;

    // Double-check safety guards immediately before mutating store
    if (user.id === currentUser?.id && user.role === 'admin' && nextRole !== 'admin') {
      setFeedback({
        kind: 'error',
        text: 'Blocked: You cannot remove your own Administrator role.',
      });
      setConfirmChange(null);
      return;
    }
    if (user.role === 'admin' && nextRole !== 'admin' && stats.admins <= 1) {
      setFeedback({
        kind: 'error',
        text: 'Blocked: Cannot demote the last remaining Administrator account.',
      });
      setConfirmChange(null);
      return;
    }

    const updated = updateUser(user.id, {
      role: nextRole,
      checkPostId: nextCheckPostId,
    });

    if (updated) {
      const postLabel = updated.checkPostId
        ? checkPostMap.get(updated.checkPostId)?.name ?? updated.checkPostId
        : 'Unassigned';
      setFeedback({
        kind: 'success',
        text: `Updated ${updated.name}: ${ROLE_LABELS[updated.role]} • ${postLabel}.`,
      });
    } else {
      setFeedback({
        kind: 'error',
        text: `Failed to update ${user.name}. Please refresh and try again.`,
      });
    }

    setConfirmChange(null);
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const handleResetDemo = () => {
    resetDemoData();
    setResetModalOpen(false);
    setFeedback({
      kind: 'success',
      text: 'Demo data (users, check posts, inspections, incidents) reset in localStorage. Device-local IndexedDB media files were kept.',
    });
    window.setTimeout(() => setFeedback(null), 6000);
  };

  const columns: TableColumn<User>[] = [
    {
      key: 'user',
      header: 'User',
      render: (user) => (
        <div className="min-w-[180px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-navy-900">{user.name}</span>
            {user.id === currentUser?.id && (
              <Badge variant="neutral" dot={false}>
                You
              </Badge>
            )}
          </div>
          <p className="font-mono text-[11px] text-slate-500 mt-0.5">{user.id}</p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      render: (user) => (
        <Badge variant={ROLE_BADGE_VARIANT[user.role]}>
          {ROLE_LABELS[user.role]}
        </Badge>
      ),
    },
    {
      key: 'checkPost',
      header: 'Assigned Check Post',
      render: (user) => {
        if (!user.checkPostId) {
          return (
            <Badge variant={user.role === 'officer' ? 'amber' : 'neutral'} dot={false}>
              {user.role === 'officer' ? 'Unassigned' : 'District-wide'}
            </Badge>
          );
        }
        const post = checkPostMap.get(user.checkPostId);
        return (
          <div className="space-y-1 min-w-[180px]">
            <p className="text-xs font-medium text-slate-900">
              {post?.name ?? user.checkPostId}
            </p>
            {post && (
              <Badge variant={post.status === 'active' ? 'active' : 'inactive'}>
                {post.status === 'active' ? 'Active' : 'Inactive'}
              </Badge>
            )}
          </div>
        );
      },
    },
    {
      key: 'inspections',
      header: 'Inspections Logged',
      align: 'right',
      render: (user) => (
        <span className="font-semibold text-slate-900 tabular-nums">
          {inspectionCountByUser.get(user.id) ?? 0}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Manage',
      align: 'right',
      render: (user) => (
        <Button
          variant="secondary"
          size="sm"
          className="min-h-[38px]"
          leftIcon={<Pencil className="h-3.5 w-3.5" />}
          onClick={() => openEdit(user)}
        >
          Edit access
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Administration"
        subtitle="Manage demo user roles and check post assignments synced across browser tabs."
        badge={
          <div className="flex flex-wrap gap-2">
            <Badge variant="amber">Demo User Administration</Badge>
            <Badge variant="navy" dot={false}>
              Admin Only
            </Badge>
          </div>
        }
        actions={
          <Button
            variant="secondary"
            size="sm"
            className="min-h-[44px] sm:min-h-[38px]"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            onClick={() => setResetModalOpen(true)}
          >
            Reset demo data
          </Button>
        }
      />

      {/* Demo authentication & admin notice */}
      <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <ShieldCheck className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
        <p>
          <strong>Demo functionality only:</strong> Authentication and user
          administration run purely in the browser via{' '}
          <code className="font-mono text-xs bg-white/80 px-1.5 py-0.5 rounded border border-amber-200">
            localStorage
          </code>{' '}
          and{' '}
          <code className="font-mono text-xs bg-white/80 px-1.5 py-0.5 rounded border border-amber-200">
            sessionStorage
          </code>
          . Production deployments must enforce roles, passwords, and audit logs on a backend service.
        </p>
      </div>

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

      {/* Admin statistics */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Total Users
          </p>
          <p className="mt-1 text-2xl font-bold text-navy-900">{stats.totalUsers}</p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
            Officers
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-800">{stats.officers}</p>
          <p className="text-[11px] text-slate-600 mt-0.5">
            {stats.assignedOfficers} assigned • {stats.unassignedOfficers} free
          </p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-navy-800">
            Supervisors
          </p>
          <p className="mt-1 text-2xl font-bold text-navy-900">{stats.supervisors}</p>
        </Card>
        <Card padding="sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
            Administrators
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-800">{stats.admins}</p>
        </Card>
        <Card padding="sm" className="col-span-2 lg:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            District Activity
          </p>
          <p className="mt-1 text-sm font-semibold text-navy-900">
            {stats.activePosts}/{stats.totalPosts} posts active
          </p>
          <p className="text-[11px] text-slate-600 mt-0.5">
            {stats.totalInspections} inspections • {stats.openIncidents} open incidents
          </p>
        </Card>
      </div>

      {/* Filters */}
      <Card
        title="Directory Filters"
        action={
          <Button
            variant="ghost"
            size="sm"
            className="min-h-[40px]"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            onClick={() => {
              setSearch('');
              setRoleFilter('all');
              setAssignmentFilter('all');
            }}
          >
            Reset
          </Button>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Input
            label="Search users"
            placeholder="Name, ID, or check post"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            leftIcon={<Search className="h-4 w-4" />}
            className="min-h-[44px]"
          />
          <Select
            label="Role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
            className="min-h-[44px]"
            options={[
              { value: 'all', label: 'All roles' },
              { value: 'officer', label: ROLE_LABELS.officer },
              { value: 'supervisor', label: ROLE_LABELS.supervisor },
              { value: 'admin', label: ROLE_LABELS.admin },
            ]}
          />
          <Select
            label="Post Assignment"
            value={assignmentFilter}
            onChange={(e) =>
              setAssignmentFilter(
                e.target.value as 'all' | 'assigned' | 'unassigned'
              )
            }
            className="min-h-[44px]"
            options={[
              { value: 'all', label: 'All accounts' },
              { value: 'assigned', label: 'Assigned to a check post' },
              { value: 'unassigned', label: 'Unassigned / district-wide' },
            ]}
          />
        </div>
      </Card>

      {/* User Directory: Desktop Table + Mobile Cards */}
      <Card
        title="User Directory"
        subtitle={`${filteredUsers.length} account(s) shown • Assignments sync with /checkposts automatically`}
        padding="none"
      >
        <div className="hidden md:block">
          <Table
            columns={columns}
            data={filteredUsers}
            keyExtractor={(u) => u.id}
            emptyMessage="No users match the selected filters."
          />
        </div>

        <div className="md:hidden divide-y divide-slate-200">
          {filteredUsers.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-500">
              No users match the selected filters.
            </p>
          ) : (
            filteredUsers.map((user) => {
              const post = user.checkPostId ? checkPostMap.get(user.checkPostId) : undefined;
              return (
                <div key={user.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-semibold text-navy-900">{user.name}</p>
                        {user.id === currentUser?.id && (
                          <Badge variant="neutral" dot={false}>
                            You
                          </Badge>
                        )}
                      </div>
                      <p className="font-mono text-[11px] text-slate-500">{user.id}</p>
                    </div>
                    <Badge variant={ROLE_BADGE_VARIANT[user.role]}>
                      {ROLE_LABELS[user.role]}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1.5 text-xs text-slate-700">
                    <Users className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {post
                        ? `${post.name} (${post.status === 'active' ? 'Active' : 'Inactive'})`
                        : user.role === 'officer'
                          ? 'Unassigned'
                          : 'District-wide'}
                    </span>
                  </div>

                  <Button
                    variant="secondary"
                    fullWidth
                    className="min-h-[44px]"
                    leftIcon={<Pencil className="h-4 w-4" />}
                    onClick={() => openEdit(user)}
                  >
                    Edit role / assignment
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </Card>

      {/* Edit Role / Check Post Modal */}
      <Modal
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title={editingUser ? `Edit Access — ${editingUser.name}` : undefined}
        description={editingUser ? `Account ID: ${editingUser.id}` : undefined}
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setEditingUser(null)}
            >
              Cancel
            </Button>
            <Button className="min-h-[44px]" onClick={handleRequestSave}>
              Review & confirm
            </Button>
          </>
        }
      >
        {editingUser && (() => {
          const lock = isRoleLocked(editingUser);
          return (
            <div className="space-y-4">
              {editError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-medium text-red-900"
                >
                  {editError}
                </div>
              )}

              <Select
                label="Role"
                value={draftRole}
                disabled={lock.locked}
                onChange={(e) => {
                  const next = e.target.value as UserRole;
                  setDraftRole(next);
                  setEditError('');
                }}
                hint={lock.locked ? lock.reason : 'Changing role updates accessible routes immediately.'}
                className="min-h-[44px]"
                options={[
                  { value: 'officer', label: ROLE_LABELS.officer },
                  { value: 'supervisor', label: ROLE_LABELS.supervisor },
                  { value: 'admin', label: ROLE_LABELS.admin },
                ]}
              />

              <Select
                label="Assigned Check Post"
                value={draftPostId}
                onChange={(e) => setDraftPostId(e.target.value)}
                hint={
                  draftRole === 'officer'
                    ? 'Officers see inspection history restricted to their assigned check post.'
                    : 'Optional for supervisors and administrators.'
                }
                className="min-h-[44px]"
                options={[
                  { value: '', label: 'Unassigned / District-wide' },
                  ...checkPosts.map((cp) => ({
                    value: cp.id,
                    label: `${cp.name}${cp.status === 'inactive' ? ' (Inactive)' : ''}`,
                  })),
                ]}
              />
            </div>
          );
        })()}
      </Modal>

      {/* Confirmation Dialog for Role / Assignment Changes */}
      <Modal
        open={Boolean(confirmChange)}
        onClose={() => setConfirmChange(null)}
        title="Confirm Account Change"
        description={confirmChange?.user.name}
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setConfirmChange(null)}
            >
              Cancel
            </Button>
            <Button className="min-h-[44px]" onClick={handleConfirmApply}>
              Confirm update
            </Button>
          </>
        }
      >
        {confirmChange && (
          <div className="space-y-3 text-sm text-slate-700">
            <p>
              You are about to update{' '}
              <strong className="text-navy-900">{confirmChange.user.name}</strong>:
            </p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-600">Role</span>
                <span>
                  {ROLE_LABELS[confirmChange.user.role]} →{' '}
                  <strong className="text-navy-900">
                    {ROLE_LABELS[confirmChange.nextRole]}
                  </strong>
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-600">Check Post</span>
                <span className="text-right">
                  {(confirmChange.user.checkPostId
                    ? checkPostMap.get(confirmChange.user.checkPostId)?.policeStation
                    : 'Unassigned')}{' '}
                  →{' '}
                  <strong className="text-navy-900">
                    {confirmChange.nextCheckPostId
                      ? checkPostMap.get(confirmChange.nextCheckPostId)?.policeStation ??
                        confirmChange.nextCheckPostId
                      : 'Unassigned'}
                  </strong>
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Changes sync live to other open browser tabs via localStorage.
            </p>
          </div>
        )}
      </Modal>

      {/* Reset Demo Data Confirmation Modal */}
      <Modal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        title="Reset All Demo Data?"
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setResetModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              className="min-h-[44px]"
              onClick={handleResetDemo}
            >
              Yes, reset sample data
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-700">
          This restores sample users, check posts, inspections, and incidents in{' '}
          <code className="font-mono text-xs">localStorage</code>. Uploaded files in
          device-local <code className="font-mono text-xs">IndexedDB</code> are not
          erased automatically.
        </p>
      </Modal>
    </div>
  );
}
