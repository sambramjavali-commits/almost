import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Info,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  RotateCcw,
  Settings,
  UserPlus,
} from 'lucide-react';
import { ROLE_LABELS } from '../config/routes';
import { backendApi } from '../lib/backendApi';
import { useAppStore } from '../store';
import type { User, UserRole } from '../types';
import { Badge, Button, Card, Input, Select } from '../components/ui';

/**
 * Officer-side login destinations.
 * Note: src/config/routes.ts currently sets ROLE_HOME.admin to '/dashboard'.
 * We map admin to '/admin' here on /login without modifying the shared file.
 */
const LOGIN_DESTINATION: Record<UserRole, string> = {
  officer: '/inspect',
  supervisor: '/dashboard',
  admin: '/admin',
};

const ROLE_ORDER: UserRole[] = ['officer', 'supervisor', 'admin'];

const ROLE_META: Record<
  UserRole,
  {
    badgeVariant: 'active' | 'navy' | 'amber';
    description: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  officer: {
    badgeVariant: 'active',
    description: 'Record vehicle inspections and report suspected violations',
    icon: ClipboardCheck,
  },
  supervisor: {
    badgeVariant: 'navy',
    description: 'Monitor check posts, incidents, map view, and reports',
    icon: LayoutDashboard,
  },
  admin: {
    badgeVariant: 'amber',
    description: 'Manage user roles, check posts, and demo settings',
    icon: Settings,
  },
};

export function LoginPage() {
  const navigate = useNavigate();
  const currentUser = useAppStore((s) => s.currentUser);
  const users = useAppStore((s) => s.users);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const login = useAppStore((s) => s.login);
  const authLogin = useAppStore((s) => s.authLogin);
  const authRegister = useAppStore((s) => s.authRegister);
  const logout = useAppStore((s) => s.logout);
  const resetDemoData = useAppStore((s) => s.resetDemoData);

  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [badgeNo, setBadgeNo] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  useEffect(() => {
    let active = true;
    backendApi
      .health()
      .then(() => { if (active) setApiOnline(true); })
      .catch(() => { if (active) setApiOnline(false); });
    return () => { active = false; };
  }, []);

  const handleSupabaseLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    if (!email.trim() || !password) {
      setAuthError('Enter your email and password.');
      return;
    }
    setAuthBusy(true);
    try {
      const user = await authLogin(email.trim(), password);
      navigate(LOGIN_DESTINATION[user.role] ?? '/history', { replace: true });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSupabaseRegister = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    if (!fullName.trim() || !email.trim() || password.length < 8) {
      setAuthError('Enter full name, valid email, and password (min 8 characters).');
      return;
    }
    setAuthBusy(true);
    try {
      await authRegister({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        badgeNo: badgeNo.trim() || undefined,
      });
      setAuthSuccess('Account registered! It stays pending until an Administrator approves it and assigns a role.');
      setAuthMode('login');
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [selectedUserId, setSelectedUserId] = useState<string>(
    () => users.find((u) => u.role === 'officer')?.id ?? users[0]?.id ?? ''
  );
  const [error, setError] = useState<string>('');
  const [showAllAccounts, setShowAllAccounts] = useState<boolean>(false);
  const [resetMessage, setResetMessage] = useState<string>('');

  const filteredUsers = useMemo(
    () =>
      roleFilter === 'all' ? users : users.filter((u) => u.role === roleFilter),
    [roleFilter, users]
  );

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) ?? null,
    [selectedUserId, users]
  );

  const featuredDemoUsers = useMemo(() => {
    return ROLE_ORDER.map((role) =>
      users.find((u) => u.role === role)
    ).filter((u): u is User => Boolean(u));
  }, [users]);

  const getCheckPost = (checkPostId?: string) => {
    if (!checkPostId) return undefined;
    return checkPosts.find((cp) => cp.id === checkPostId);
  };

  const signInAs = (userId: string) => {
    const loggedIn = login(userId);
    if (!loggedIn) {
      setError('Unable to sign in with the selected account. Please pick a valid demo user.');
      return;
    }
    setError('');
    navigate(LOGIN_DESTINATION[loggedIn.role], { replace: true });
  };

  const handleRoleFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextRole = e.target.value as 'all' | UserRole;
    setRoleFilter(nextRole);
    setError('');
    const nextList =
      nextRole === 'all' ? users : users.filter((u) => u.role === nextRole);
    if (!nextList.some((u) => u.id === selectedUserId)) {
      setSelectedUserId(nextList[0]?.id ?? '');
    }
  };

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedUserId) {
      setError('Please select a demo account before signing in.');
      return;
    }
    signInAs(selectedUserId);
  };

  const handleResetDemo = () => {
    try {
      resetDemoData();
      setError('');
      setResetMessage('Sample check posts, inspections, and incidents were restored.');
      window.setTimeout(() => setResetMessage(''), 4000);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to reset sample data in browser storage.'
      );
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        {/* Brand Header — plain typographic monogram only, no government logos/emblems */}
        <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-white font-bold text-lg tracking-tight shadow-xs"
              aria-hidden="true"
            >
              EC
            </div>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold text-navy-900 tracking-tight">
                Election Check Post Management System
              </h1>
              <p className="text-sm text-slate-600">
                Shivamogga District Police — Prototype Console
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="amber">Demo login</Badge>
            <Badge variant="neutral" dot={false}>
              Fictional Data
            </Badge>
          </div>
        </header>

        {/* Existing active-session banner */}
        {currentUser && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3.5">
            <div className="flex items-start gap-2.5 text-sm text-emerald-900 min-w-0">
              <CheckCircle2
                className="h-5 w-5 shrink-0 text-emerald-700 mt-0.5"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-semibold">
                  Signed in as {currentUser.name} ({ROLE_LABELS[currentUser.role]})
                </p>
                <p className="text-xs text-emerald-800 mt-0.5">
                  Continue to your workspace or choose another demo account below.
                </p>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 shrink-0">
              <Button
                variant="success"
                className="min-h-[44px]"
                rightIcon={<ArrowRight className="h-4 w-4" />}
                onClick={() =>
                  navigate(LOGIN_DESTINATION[currentUser.role], { replace: true })
                }
              >
                Go to {LOGIN_DESTINATION[currentUser.role]}
              </Button>
              <Button
                variant="secondary"
                className="min-h-[44px]"
                leftIcon={<LogOut className="h-4 w-4" />}
                onClick={logout}
              >
                Sign out
              </Button>
            </div>
          </div>
        )}

        {/* Supabase Auth Card (connected to Express Backend + Supabase) */}
        <Card
          title={authMode === 'login' ? 'Sign In (Supabase + Backend API)' : 'Register Account (Pending Admin Approval)'}
          subtitle="Authenticated operations persist live to Supabase PostgreSQL through the Express API."
          action={
            <Badge variant={apiOnline ? 'active' : apiOnline === false ? 'red' : 'neutral'}>
              {apiOnline ? 'Backend Online' : apiOnline === false ? 'Backend Offline' : 'Checking API…'}
            </Badge>
          }
        >
          <div className="mb-4 inline-flex rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => { setAuthMode('login'); setAuthError(''); }}
              className={`rounded-md px-4 py-1.5 text-xs font-semibold cursor-pointer ${authMode === 'login' ? 'bg-white text-navy-900 shadow-xs' : 'text-slate-600'}`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setAuthMode('register'); setAuthError(''); }}
              className={`rounded-md px-4 py-1.5 text-xs font-semibold cursor-pointer ${authMode === 'register' ? 'bg-white text-navy-900 shadow-xs' : 'text-slate-600'}`}
            >
              Register
            </button>
          </div>
          {authError && (
            <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-700 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}
          {authSuccess && (
            <div role="status" className="mb-3 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" />
              <span>{authSuccess}</span>
            </div>
          )}
          {authMode === 'login' ? (
            <form onSubmit={handleSupabaseLogin} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <Input label="Email" type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} wrapperClassName="md:col-span-5" required />
              <Input label="Password" type="password" placeholder="Enter password" value={password} onChange={(e) => setPassword(e.target.value)} wrapperClassName="md:col-span-4" required />
              <Button type="submit" disabled={authBusy} className="md:col-span-3 min-h-[42px]" leftIcon={authBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}>
                {authBusy ? 'Signing in…' : 'Sign In'}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleSupabaseRegister} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <Input label="Full Name" placeholder="e.g. Kiran Shetty" value={fullName} onChange={(e) => setFullName(e.target.value)} wrapperClassName="md:col-span-3" required />
              <Input label="Email" type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} wrapperClassName="md:col-span-3" required />
              <Input label="Password (min 8)" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} wrapperClassName="md:col-span-2" required />
              <Input label="Badge No" placeholder="Optional" value={badgeNo} onChange={(e) => setBadgeNo(e.target.value)} wrapperClassName="md:col-span-2" />
              <Button type="submit" disabled={authBusy} className="md:col-span-2 min-h-[42px]" leftIcon={authBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}>
                {authBusy ? 'Saving…' : 'Register'}
              </Button>
            </form>
          )}
        </Card>

        {/* Main 1-column (mobile) / 2-column (desktop) layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Demo Login Form */}
          <Card
            title="Demo login"
            subtitle="Pick a role and account to enter the prototype without a password."
            action={<Badge variant="navy" dot={false}>No password</Badge>}
            className="lg:col-span-5"
          >
            <form onSubmit={handleFormSubmit} noValidate className="space-y-4">
              <Select
                label="Role"
                value={roleFilter}
                onChange={handleRoleFilterChange}
                className="min-h-[44px]"
                options={[
                  { value: 'all', label: 'All roles (10 demo accounts)' },
                  { value: 'officer', label: `${ROLE_LABELS.officer} (7)` },
                  { value: 'supervisor', label: `${ROLE_LABELS.supervisor} (2)` },
                  { value: 'admin', label: `${ROLE_LABELS.admin} (1)` },
                ]}
              />

              <Select
                label="Account"
                value={selectedUserId}
                onChange={(e) => {
                  setSelectedUserId(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Select a demo user..."
                className="min-h-[44px]"
                error={error || undefined}
                options={filteredUsers.map((u) => {
                  const post = getCheckPost(u.checkPostId);
                  return {
                    value: u.id,
                    label: post
                      ? `${u.name} — ${ROLE_LABELS[u.role]} (${post.policeStation})`
                      : `${u.name} — ${ROLE_LABELS[u.role]}`,
                  };
                })}
              />

              {selectedUser && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      Selected destination
                    </span>
                    <Badge variant={ROLE_META[selectedUser.role].badgeVariant}>
                      {ROLE_LABELS[selectedUser.role]}
                    </Badge>
                  </div>
                  <p className="text-sm font-medium text-navy-900">
                    Redirects to{' '}
                    <code className="font-mono text-xs rounded bg-white border border-slate-200 px-1.5 py-0.5 text-navy-800">
                      {LOGIN_DESTINATION[selectedUser.role]}
                    </code>
                  </p>
                  {selectedUser.checkPostId && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-slate-700">
                      <span>
                        Assigned post:{' '}
                        <strong>
                          {getCheckPost(selectedUser.checkPostId)?.name ??
                            selectedUser.checkPostId}
                        </strong>
                      </span>
                      {getCheckPost(selectedUser.checkPostId)?.status && (
                        <Badge
                          variant={
                            getCheckPost(selectedUser.checkPostId)?.status === 'active'
                              ? 'active'
                              : 'inactive'
                          }
                        >
                          {getCheckPost(selectedUser.checkPostId)?.status === 'active'
                            ? 'Active'
                            : 'Inactive'}
                        </Badge>
                      )}
                    </div>
                  )}
                </div>
              )}

              <Button
                type="submit"
                fullWidth
                size="lg"
                className="min-h-[48px]"
                leftIcon={<LogIn className="h-4 w-4" />}
              >
                Sign in (Demo login)
              </Button>

              <div className="flex items-start gap-2.5 rounded-lg border border-navy-100 bg-navy-50 px-3 py-2.5 text-xs text-navy-900">
                <Info
                  className="h-4 w-4 shrink-0 text-navy-700 mt-0.5"
                  aria-hidden="true"
                />
                <p>
                  Sessions stay isolated per browser tab (
                  <code className="font-mono">sessionStorage</code>), so open two
                  tabs to test Officer and Supervisor views side by side while
                  shared records sync live.
                </p>
              </div>
            </form>
          </Card>

          {/* Right: Quick One-Tap Demo Users per Role */}
          <Card
            title="Quick access by role"
            subtitle="One-tap Demo login for each role. Document checks are labeled Simulated."
            action={<Badge variant="neutral" dot={false}>3 roles</Badge>}
            className="lg:col-span-7"
          >
            <div className="space-y-3">
              {featuredDemoUsers.map((user) => {
                const meta = ROLE_META[user.role];
                const Icon = meta.icon;
                const post = getCheckPost(user.checkPostId);

                return (
                  <button
                    key={user.id}
                    type="button"
                    onClick={() => signInAs(user.id)}
                    className="group w-full min-h-[64px] rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-navy-600 hover:bg-navy-50/50 focus-visible:outline-2 focus-visible:outline-navy-700 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-navy-50 border border-navy-100 text-navy-800">
                          <Icon className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-navy-900">
                              {user.name}
                            </span>
                            <Badge variant={meta.badgeVariant}>
                              {ROLE_LABELS[user.role]}
                            </Badge>
                          </div>
                          <p className="text-xs text-slate-600">
                            {meta.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            <span>
                              Opens{' '}
                              <code className="font-mono font-medium text-navy-800">
                                {LOGIN_DESTINATION[user.role]}
                              </code>
                            </span>
                            {post && (
                              <span className="inline-flex items-center gap-1.5">
                                <span aria-hidden="true">•</span>
                                <span>{post.policeStation}</span>
                                <Badge
                                  variant={
                                    post.status === 'active' ? 'active' : 'inactive'
                                  }
                                >
                                  {post.status === 'active' ? 'Active' : 'Inactive'}
                                </Badge>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <ArrowRight
                        className="h-5 w-5 shrink-0 text-slate-400 mt-2 transition-transform group-hover:translate-x-0.5 group-hover:text-navy-800"
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                );
              })}

              {/* Expandable list of all demo users */}
              <div className="pt-2 border-t border-slate-200">
                <Button
                  variant="ghost"
                  fullWidth
                  className="min-h-[44px] justify-between px-3 text-slate-700"
                  aria-expanded={showAllAccounts}
                  rightIcon={
                    showAllAccounts ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )
                  }
                  onClick={() => setShowAllAccounts((prev) => !prev)}
                >
                  <span>
                    {showAllAccounts
                      ? 'Hide full demo account list'
                      : `Browse all ${users.length} demo accounts`}
                  </span>
                </Button>

                {showAllAccounts && (
                  <div className="mt-3 space-y-4">
                    {ROLE_ORDER.map((role) => {
                      const roleUsers = users.filter((u) => u.role === role);
                      return (
                        <div key={role} className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                              {ROLE_LABELS[role]}
                            </p>
                            <span className="text-xs font-mono text-slate-500">
                              {LOGIN_DESTINATION[role]}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {roleUsers.map((user) => {
                              const post = getCheckPost(user.checkPostId);
                              return (
                                <button
                                  key={user.id}
                                  type="button"
                                  onClick={() => signInAs(user.id)}
                                  className="flex min-h-[52px] items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-left transition-colors hover:border-navy-600 hover:bg-navy-50 cursor-pointer"
                                >
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-medium text-navy-900">
                                      {user.name}
                                    </p>
                                    <p className="truncate text-xs text-slate-600">
                                      {post ? post.policeStation : user.id}
                                    </p>
                                  </div>
                                  {post ? (
                                    <Badge
                                      variant={
                                        post.status === 'active'
                                          ? 'active'
                                          : 'inactive'
                                      }
                                    >
                                      {post.status === 'active'
                                        ? 'Active'
                                        : 'Inactive'}
                                    </Badge>
                                  ) : (
                                    <Badge variant={ROLE_META[role].badgeVariant}>
                                      {role === 'admin' ? 'Admin' : 'Supervisor'}
                                    </Badge>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </div>

        {/* Footer */}
        <footer className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1 text-xs text-slate-600">
          <div className="space-y-0.5">
            <p>
              Hackathon prototype using fictional names, vehicles, and records.
              All document checks are <strong>Simulated</strong>.
            </p>
            {resetMessage && (
              <p className="font-medium text-emerald-800" role="status">
                {resetMessage}
              </p>
            )}
          </div>
            <Button
              variant="secondary"
              size="sm"
              className="min-h-[44px] self-start sm:self-auto"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={handleResetDemo}
            >
              Reset sample data
            </Button>
        </footer>
      </div>
    </div>
  );
}
