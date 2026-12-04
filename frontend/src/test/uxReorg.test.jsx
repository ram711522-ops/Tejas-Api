import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearApiCache } from '../api/cache';
import * as alertsApi from '../api/alertsApi';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as predictionsApi from '../api/predictionsApi';
import * as readingsApi from '../api/readingsApi';
import * as systemApi from '../api/systemApi';
import * as weatherApi from '../api/weatherApi';
import { AppRoutes } from '../app/routes';
import { CommandNav } from '../components/layout/CommandNav';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import { HistoricalGenerationPage } from '../pages/HistoricalGenerationPage';
import { OverviewDashboardPage } from '../pages/OverviewDashboardPage';
import { getLocalYmdDate } from '../utils/date';
import {
  FIXTURE_ALERTS,
  FIXTURE_COMPARE,
  FIXTURE_FORECASTS,
  FIXTURE_HEALTH,
  FIXTURE_PLANTS,
  FIXTURE_READINGS,
  FIXTURE_WEATHER_BY_PLANT,
} from './fixtures/dashboardFixtures';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      const k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(String(key));
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
  };
}

describe('TEJAS UI/UX Reorganisation — Navigation, Overview, Historical, Future Prediction', () => {
  beforeEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
  });

  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('renders all 6 top-level navigation modules without Settings in main navigation', async () => {
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);

    render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <CommandNav />
        </MemoryRouter>
      </SettingsProvider>
    );

    const nav = screen.getByRole('navigation', { name: 'Primary navigation' });
    const expectedLinks = [
      ['Overview', '/'],
      ['Solar Plants', '/plants'],
      ['Generation', '/historical'],
      ['Forecasts', '/forecasts'],
      ['Site Suitability', '/site-suitability'],
      ['Monitoring & Analytics', '/alerts'],
    ];

    expect(within(nav).getAllByRole('link')).toHaveLength(6);
    expect(within(nav).queryByRole('link', { name: /Settings/i })).not.toBeInTheDocument();

    for (const [label, href] of expectedLinks) {
      const link = within(nav).getByRole('link', { name: new RegExp(label, 'i') });
      expect(link).toHaveAttribute('href', href);
    }
  });

  it('renders Solar Plant Operations Centre with plant selector, attention banner, 4 KPIs, and recommended actions', async () => {
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockImplementation(
      async ({ plant_id } = {}) =>
        plant_id ? FIXTURE_FORECASTS.filter((f) => f.plant_id === plant_id) : FIXTURE_FORECASTS
    );
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockImplementation(
      async ({ plant_id } = {}) =>
        plant_id ? FIXTURE_READINGS.filter((r) => r.plant_id === plant_id) : FIXTURE_READINGS
    );
    vi.spyOn(alertsApi, 'listAlerts').mockImplementation(async ({ plant_id } = {}) =>
      plant_id ? FIXTURE_ALERTS.filter((a) => a.plant_id === plant_id) : FIXTURE_ALERTS
    );

    render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <OverviewDashboardPage />
        </MemoryRouter>
      </SettingsProvider>
    );

    expect(
      await screen.findByRole('heading', { name: 'Solar Plant Operations Centre' })
    ).toBeInTheDocument();

    // Dynamic plant selector populated from GET /plants and selecting plant switches telemetry & action routes
    const plantSelector = await screen.findByLabelText('Select Solar Plant');
    expect(within(plantSelector).getAllByRole('option')).toHaveLength(FIXTURE_PLANTS.length);

    fireEvent.change(plantSelector, { target: { value: 'TEJAS002' } });
    expect(plantSelector).toHaveValue('TEJAS002');

    const selectionSection = screen.getByLabelText('Plant Selection');
    expect(await within(selectionSection).findByText('TEJAS002')).toBeInTheDocument();
    expect(within(selectionSection).getByText('8.5 MW')).toBeInTheDocument();

    // 4 Core Operational KPI Cards
    const metrics = screen.getByLabelText('Plant Performance Metrics');
    expect(within(metrics).getByText('Latest Actual Power')).toBeInTheDocument();
    expect(within(metrics).getByText('Capacity Utilization')).toBeInTheDocument();
    expect(within(metrics).getByText("Today's Generation")).toBeInTheDocument();
    expect(within(metrics).getByText('Active Alerts')).toBeInTheDocument();

    // Plant Attention Banner & Recommended Actions scoped to TEJAS002
    const attention = screen.getByLabelText('Plant Attention');
    expect(await within(attention).findByText(/2 Active Alerts/i)).toBeInTheDocument();

    const actionsSection = screen.getByLabelText('Recommended Actions');
    expect(within(actionsSection).getByRole('link', { name: /Review Alerts/i })).toHaveAttribute(
      'href',
      '/alerts?plant_id=TEJAS002'
    );
    expect(
      within(actionsSection).getByRole('link', { name: /Compare Forecast vs Actual/i })
    ).toHaveAttribute('href', '/comparison?plant_id=TEJAS002');
    expect(within(actionsSection).getByRole('link', { name: /View Plant Details/i })).toHaveAttribute(
      'href',
      '/plants/TEJAS002'
    );

    expect(screen.getByLabelText('Recent Activity')).toBeInTheDocument();
    expect(screen.queryByText(/\bSVR\b|Support Vector/i)).not.toBeInTheDocument();
  });

  it('retrieves historical readings for a selected plant and date and highlights the maximum generation hour', async () => {
    const today = getLocalYmdDate(0);
    const [y, m, d] = today.split('-').map(Number);
    const morningIso = new Date(y, m - 1, d, 9, 15, 0).toISOString();
    const peakIso = new Date(y, m - 1, d, 13, 15, 0).toISOString();

    const dayReadings = [
      {
        id: 1,
        plant_id: 'TEJAS001',
        timestamp: morningIso,
        ambient_temperature: 26.0,
        module_temperature: 36.5,
        irradiation: 0.45,
        actual_power_kw: 3200,
        source: 'scada',
      },
      {
        id: 2,
        plant_id: 'TEJAS001',
        timestamp: peakIso,
        ambient_temperature: 31.2,
        module_temperature: 48.1,
        irradiation: 0.88,
        actual_power_kw: 7450,
        source: 'scada',
      },
    ];

    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(dayReadings);
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue([dayReadings[1]]);

    render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter
            initialEntries={['/historical']}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
          >
            <Routes>
              <Route path="/historical" element={<HistoricalGenerationPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );

    expect(await screen.findByText('Hourly Generation Breakdown')).toBeInTheDocument();

    const summary = screen.getByLabelText('Daily generation summary');
    expect(within(summary).getByText('Maximum Generation Hour')).toBeInTheDocument();
    expect(within(summary).getByText('7,450 kW peak')).toBeInTheDocument();

    const breakdown = screen.getByLabelText('Hourly historical generation breakdown');
    const table = within(breakdown).getByRole('table');
    const peakRow = within(table).getByText('Max Hour').closest('tr');
    expect(peakRow).not.toBeNull();
    expect(within(peakRow).getByText('1:00 PM (13:00)')).toBeInTheDocument();
    expect(within(peakRow).getAllByText(/7,450\s*kW/).length).toBeGreaterThanOrEqual(1);
  });

  it('redirects /future-prediction?plant_id=TEJAS002 to unified /forecasts page with Section A and Section B', async () => {
    const tomorrow = getLocalYmdDate(1);
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    const futureSpy = vi.spyOn(predictionsApi, 'predictFuturePower').mockResolvedValue({
      plant_id: 'TEJAS002',
      plant_name: 'Kurnool East Array',
      installed_capacity_kw: 8500,
      predicted_power_kw: 4120.5,
      capacity_factor: 0.4848,
      model_version: 'svr-pipeline-sklearn-1.8.0',
      scaling_note: 'Scaled approximation.',
      forecast_timestamp_local: `${tomorrow}T13:00:00+05:30`,
      target_date: tomorrow,
      target_hour: 13,
      plant_timezone: 'Asia/Kolkata',
      forecast_timestamp_utc: `${tomorrow}T07:30:00Z`,
      ambient_temperature_c: 29.4,
      relative_humidity_percent: 44,
      irradiation_kw_m2: 0.65,
      shortwave_radiation_w_m2: 650,
      module_temperature_c: 46.48,
      warnings: [],
      prediction_exceeds_capacity: false,
      preview_only: true,
    });

    render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter
            initialEntries={['/future-prediction?plant_id=TEJAS002']}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
          >
            <AppRoutes />
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );

    expect(
      await screen.findByRole('heading', { name: 'Future Prediction & Forecasts' }, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Generate Future Prediction' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Saved Forecast History' })).toBeInTheDocument();

    const plantSelect = await screen.findByLabelText(/Solar Plant/i);
    expect(plantSelect).toHaveValue('TEJAS002');

    fireEvent.click(screen.getByRole('button', { name: /Generate Prediction/i }));
    expect(await screen.findByLabelText('Future prediction result')).toBeInTheDocument();
    expect(futureSpy).toHaveBeenCalledWith('TEJAS002', tomorrow, 13, expect.any(AbortSignal));
    expect(screen.getByRole('heading', { name: 'Why This Prediction?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save Forecast/i })).toBeInTheDocument();
  });
});
