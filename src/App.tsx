import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/layout/AppLayout';
import { ProtectedRoute } from './components/layout/ProtectedRoute';
import { ROLE_HOME, ROUTE_ACCESS } from './config/routes';
import { useAppStore } from './store';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { MapPage } from './pages/MapPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { IncidentDetailPage } from './pages/IncidentDetailPage';
import { ReportsPage } from './pages/ReportsPage';
import { InspectPage } from './pages/InspectPage';
import { HistoryPage } from './pages/HistoryPage';
import { CheckPostsPage } from './pages/CheckPostsPage';
import { AdminPage } from './pages/AdminPage';

function HomeRedirect() {
  const currentUser = useAppStore((s) => s.currentUser);
  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={ROLE_HOME[currentUser.role]} replace />;
}

export default function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />

        <Route element={<AppLayout />}>
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.dashboard}>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/map"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.map}>
                <MapPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/incidents"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.incidents}>
                <IncidentsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/incidents/:id"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.incidentDetail}>
                <IncidentDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/reports"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.reports}>
                <ReportsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspect"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.inspect}>
                <InspectPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/history"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.history}>
                <HistoryPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/checkposts"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.checkposts}>
                <CheckPostsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={ROUTE_ACCESS.admin}>
                <AdminPage />
              </ProtectedRoute>
            }
          />
        </Route>

        <Route path="/" element={<HomeRedirect />} />
        <Route path="*" element={<HomeRedirect />} />
      </Routes>
    </HashRouter>
  );
}
