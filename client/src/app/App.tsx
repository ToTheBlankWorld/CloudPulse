import { lazy } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/features/auth/auth-context';
import LoginPage from '@/features/auth/LoginPage';
import RegisterPage from '@/features/auth/RegisterPage';
import { NotFoundPage } from '@/features/errors/NotFoundPage';
import { GuestOnly, RequireAuth } from '@/app/route-guards';
import { AppShell } from '@/components/layout/app-shell';
import { Toaster } from '@/components/ui/sonner';

// Authenticated pages are split into their own chunks; AppShell renders the
// Suspense fallback inside the content area while a route loads.
const OverviewPage = lazy(() => import('@/features/overview/OverviewPage'));
const ServicesPage = lazy(() => import('@/features/services/ServicesPage'));
const ServiceDetailPage = lazy(() => import('@/features/services/ServiceDetailPage'));
const MonitoringHistoryPage = lazy(() => import('@/features/history/MonitoringHistoryPage'));
const IncidentsPage = lazy(() => import('@/features/incidents/IncidentsPage'));
const AnalyticsPage = lazy(() => import('@/features/analytics/AnalyticsPage'));
const AlertSettingsPage = lazy(() => import('@/features/settings/AlertSettingsPage'));
const UserSettingsPage = lazy(() => import('@/features/settings/UserSettingsPage'));

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route
            path="/login"
            element={
              <GuestOnly>
                <LoginPage />
              </GuestOnly>
            }
          />
          <Route
            path="/register"
            element={
              <GuestOnly>
                <RegisterPage />
              </GuestOnly>
            }
          />
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route path="/" element={<OverviewPage />} />
            <Route path="/services" element={<ServicesPage />} />
            <Route path="/services/:id" element={<ServiceDetailPage />} />
            <Route path="/history" element={<MonitoringHistoryPage />} />
            <Route path="/incidents" element={<IncidentsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/settings" element={<UserSettingsPage />} />
            <Route path="/settings/alerts" element={<AlertSettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
        <Toaster />
      </AuthProvider>
    </BrowserRouter>
  );
}
