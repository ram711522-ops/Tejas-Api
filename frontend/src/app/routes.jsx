import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { LoadingState } from '../components/feedback/LoadingState';
import { AppShell } from '../components/layout/AppShell';

const OverviewDashboardPage = lazy(() =>
  import('../pages/OverviewDashboardPage').then((m) => ({ default: m.OverviewDashboardPage }))
);
const PlantsPage = lazy(() =>
  import('../pages/PlantsPage').then((m) => ({ default: m.PlantsPage }))
);
const PlantDetailsPage = lazy(() =>
  import('../pages/PlantDetailsPage').then((m) => ({ default: m.PlantDetailsPage }))
);
const HistoricalGenerationPage = lazy(() =>
  import('../pages/HistoricalGenerationPage').then((m) => ({ default: m.HistoricalGenerationPage }))
);
const ForecastsPage = lazy(() =>
  import('../pages/ForecastsPage').then((m) => ({ default: m.ForecastsPage }))
);
const ActualReadingsPage = lazy(() =>
  import('../pages/ActualReadingsPage').then((m) => ({ default: m.ActualReadingsPage }))
);
const ComparisonPage = lazy(() =>
  import('../pages/ComparisonPage').then((m) => ({ default: m.ComparisonPage }))
);
const AnalyticsPage = lazy(() =>
  import('../pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage }))
);
const AlertsPage = lazy(() =>
  import('../pages/AlertsPage').then((m) => ({ default: m.AlertsPage }))
);
const SettingsPage = lazy(() =>
  import('../pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const SiteSuitabilityPage = lazy(() =>
  import('../pages/SiteSuitabilityPage').then((m) => ({ default: m.SiteSuitabilityPage }))
);

function FuturePredictionRedirect() {
  const [searchParams] = useSearchParams();
  const qs = searchParams.toString();
  return <Navigate to={qs ? `/forecasts?${qs}` : '/forecasts'} replace />;
}

function LazyRoute({ children }) {
  return (
    <Suspense fallback={<LoadingState variant="skeleton" rows={5} message="Loading view..." />}>
      {children}
    </Suspense>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/signin" element={<Navigate to="/" replace />} />

      <Route path="/" element={<AppShell />}>
        <Route
          index
          element={
            <LazyRoute>
              <OverviewDashboardPage />
            </LazyRoute>
          }
        />
        <Route
          path="plants"
          element={
            <LazyRoute>
              <PlantsPage />
            </LazyRoute>
          }
        />
        <Route
          path="plants/:plantId"
          element={
            <LazyRoute>
              <PlantDetailsPage />
            </LazyRoute>
          }
        />
        <Route path="generation" element={<Navigate to="/historical" replace />} />
        <Route
          path="historical"
          element={
            <LazyRoute>
              <HistoricalGenerationPage />
            </LazyRoute>
          }
        />
        <Route path="future-prediction" element={<FuturePredictionRedirect />} />
        <Route
          path="forecasts"
          element={
            <LazyRoute>
              <ForecastsPage />
            </LazyRoute>
          }
        />
        <Route
          path="readings"
          element={
            <LazyRoute>
              <ActualReadingsPage />
            </LazyRoute>
          }
        />
        <Route path="monitoring" element={<Navigate to="/alerts" replace />} />
        <Route
          path="comparison"
          element={
            <LazyRoute>
              <ComparisonPage />
            </LazyRoute>
          }
        />
        <Route
          path="analytics"
          element={
            <LazyRoute>
              <AnalyticsPage />
            </LazyRoute>
          }
        />
        <Route
          path="alerts"
          element={
            <LazyRoute>
              <AlertsPage />
            </LazyRoute>
          }
        />
        <Route
          path="settings"
          element={
            <LazyRoute>
              <SettingsPage />
            </LazyRoute>
          }
        />
        <Route
          path="site-suitability"
          element={
            <LazyRoute>
              <SiteSuitabilityPage />
            </LazyRoute>
          }
        />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
