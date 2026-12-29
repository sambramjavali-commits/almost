import React, { useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  ClipboardCheck,
  History,
  LayoutDashboard,
  LogOut,
  Map,
  MapPin,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import { NAV_ITEMS, ROLE_LABELS, type NavItemConfig } from '../../config/routes';
import { useAppStore } from '../../store';
import { Badge, Button } from '../ui';

const ICONS: Record<NavItemConfig['icon'], React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  map: Map,
  incidents: AlertTriangle,
  reports: BarChart3,
  inspect: ClipboardCheck,
  history: History,
  checkposts: MapPin,
  admin: Settings,
};

export function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  const currentUser = useAppStore((s) => s.currentUser);
  const checkPosts = useAppStore((s) => s.checkPosts);
  const syncError = useAppStore((s) => s.syncError);
  const clearSyncError = useAppStore((s) => s.clearSyncError);
  const logout = useAppStore((s) => s.logout);

  if (!currentUser) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  const assignedCheckPost = currentUser.checkPostId
    ? checkPosts.find((cp) => cp.id === currentUser.checkPostId)
    : undefined;

  const allowedItems = NAV_ITEMS.filter((item) =>
    item.roles.includes(currentUser.role)
  );
  const monitoringItems = allowedItems.filter((i) => i.group === 'monitoring');
  const operationItems = allowedItems.filter((i) => i.group === 'operations');

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  const renderNavSection = (title: string, items: NavItemConfig[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {title}
        </p>
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          return (
            <NavLink
              key={item.path}
              to={item.path}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                [
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-white/15 text-white shadow-xs'
                    : 'text-slate-200 hover:bg-white/10 hover:text-white',
                ].join(' ')
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          );
        })}
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-navy-900 text-white">
      {/* Brand header — plain monogram only, no government logos/emblems */}
      <div className="flex items-center justify-between gap-2 px-4 py-5 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-navy-900 font-bold text-sm tracking-tight">
            EC
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold leading-tight text-white">
              Election Check Post
            </p>
            <p className="truncate text-[11px] text-slate-300 leading-tight mt-0.5">
              Shivamogga District Police
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close navigation menu"
          className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white lg:hidden cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6" aria-label="Main">
        {renderNavSection('Monitoring', monitoringItems)}
        {renderNavSection('Operations', operationItems)}
      </nav>

      {/* Current session card */}
      <div className="border-t border-white/10 p-4 space-y-3 bg-navy-950/40">
        <div className="space-y-1 min-w-0">
          <p className="truncate text-sm font-semibold text-white">
            {currentUser.name}
          </p>
          <p className="text-xs text-slate-300">{ROLE_LABELS[currentUser.role]}</p>
          {assignedCheckPost && (
            <p className="truncate text-[11px] text-slate-400">
              {assignedCheckPost.name}
            </p>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          fullWidth
          leftIcon={<LogOut className="h-3.5 w-3.5" />}
          onClick={handleLogout}
          className="bg-white/10 border-white/20 text-white hover:bg-white/20 hover:border-white/30"
        >
          Sign out
        </Button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50">
      {/* Desktop sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-64 lg:flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over sidebar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-navy-950/60"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 flex w-72 max-w-[85vw] flex-col shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex flex-1 flex-col min-w-0 lg:pl-64">
        {/* Top bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 p-1.5 text-slate-700 hover:bg-slate-100 lg:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <span className="truncate text-sm font-semibold text-navy-900">
                Election Check Post Management System
              </span>
              <Badge variant="amber" dot={false} className="hidden sm:inline-flex">
                Prototype • Fictional Data
              </Badge>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <Badge variant="navy" dot={false}>
              {ROLE_LABELS[currentUser.role]}
            </Badge>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 min-w-0">
          <div className="mx-auto max-w-7xl space-y-4">
            {syncError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
              >
                <span>{syncError}</span>
                <button
                  type="button"
                  onClick={clearSyncError}
                  className="font-semibold text-amber-900 hover:underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
