import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
  });

  it('renders all 8 main navigation items with merged Future Prediction & Forecasts', async () => {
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
      ['Historical Generation', '/historical'],
      ['Future Prediction & Forecasts', '/forecasts'],
      ['Actual Readings', '/readings'],
      ['Comparison & Alerts', '/alerts'],
      ['Analytics', '/analytics'],
      ['Settings', '/settings'],
    ];

    expect(within(nav).getAllByRole('link')).toHaveLength(8);

    for (const [label, href] of expectedLinks) {
      const link = within(nav).getByRole('link', { name: new RegExp(label, 'i') });
      expect(link).toHaveAttribute('href', href);
    }
  });

  it('renders Overview welcome banner, plant selector, 5 KPIs, 5 merged feature cards, and Explore TEJAS sequence', async () => {
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    vi.spyOn(weatherApi, 'getPlantWeather').mockImplementation((id) =>
      Promise.resolve(FIXTURE_WEATHER_BY_PLANT[id])
    );
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);

    render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <OverviewDashboardPage />
        </MemoryRouter>
      </SettingsProvider>
    );

    expect(
      await screen.findByRole('heading', { name: 'TEJAS Solar Intelligence Platform' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Monitor solar energy generation, analyse historical performance, predict future output and identify operational deviations\./i
      )
    ).toBeInTheDocument();

    // Plant selector in Welcome section + updated quick link to /forecasts
    const plantSelector = screen.getByLabelText('Select solar plant');
    expect(plantSelector).toHaveValue('TEJAS001');
    fireEvent.change(plantSelector, { target: { value: 'TEJAS002' } });
    expect(plantSelector).toHaveValue('TEJAS002');
    expect(screen.getByRole('link', { name: /Predict Future Power/i })).toHaveAttribute(
      'href',
      '/forecasts?plant_id=TEJAS002'
    );

    // KPI cards including Total Registered Plants
    expect(screen.getByText('Total Registered Plants')).toBeInTheDocument();
    expect(screen.getByText('Total Installed Capacity')).toBeInTheDocument();
    expect(screen.getByText('Current Generation')).toBeInTheDocument();
    expect(screen.getByText('Predicted Generation')).toBeInTheDocument();
    expect(screen.getByText('Performance / Deviation')).toBeInTheDocument();

    // 5 Merged Feature Cards
    const featuresSection = screen.getByLabelText('Core TEJAS Capabilities');
    expect(within(featuresSection).getAllByRole('link')).toHaveLength(5);
    expect(within(featuresSection).getByRole('link', { name: /Manage Plants/i })).toHaveAttribute('href', '/plants');
    expect(within(featuresSection).getByRole('link', { name: /Explore Historical Data/i })).toHaveAttribute('href', '/historical');
    expect(
      within(featuresSection).getByRole('link', { name: /Predict & Manage Forecasts/i })
    ).toHaveAttribute('href', '/forecasts');
    expect(within(featuresSection).getByRole('link', { name: /Compare Performance/i })).toHaveAttribute('href', '/readings');
    expect(within(featuresSection).getByRole('link', { name: /View Alerts/i })).toHaveAttribute('href', '/alerts');

    // Explore TEJAS 5-step demonstration sequence
    const explore = screen.getByLabelText('Explore TEJAS');
    expect(within(explore).getByText('Register or select a solar plant.')).toBeInTheDocument();
    expect(within(explore).getByText('Explore historical generation.')).toBeInTheDocument();
    const step3Link = within(explore)
      .getByText('Generate a future power prediction and save forecasts.')
      .closest('a');
    expect(step3Link).toHaveAttribute('href', '/forecasts');
    expect(within(explore).getByText('Compare predicted and actual generation.')).toBeInTheDocument();
    expect(within(explore).getByText('Review operational alerts.')).toBeInTheDocument();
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
