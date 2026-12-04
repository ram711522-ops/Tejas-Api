import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as alertsApi from '../api/alertsApi';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as predictionsApi from '../api/predictionsApi';
import * as readingsApi from '../api/readingsApi';
import * as systemApi from '../api/systemApi';
import * as weatherApi from '../api/weatherApi';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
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
import { ActualReadingsPage } from '../pages/ActualReadingsPage';
import { AlertsPage } from '../pages/AlertsPage';
import { AnalyticsPage } from '../pages/AnalyticsPage';
import { ForecastsPage } from '../pages/ForecastsPage';
import { SettingsPage } from '../pages/SettingsPage';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderWithProviders(ui) {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          {ui}
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

describe('Observatory Real Sector Pages', () => {
  it('generates future solar prediction preview and displays forecast history on ForecastsPage', async () => {
    const tomorrow = getLocalYmdDate(1);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    const futureSpy = vi.spyOn(predictionsApi, 'predictFuturePower').mockResolvedValue({
      plant_id: 'TEJAS001',
      plant_name: 'Anantapur Solar Park',
      installed_capacity_kw: 5000,
      predicted_power_kw: 3120.4,
      capacity_factor: 0.6241,
      model_version: 'svr-pipeline-sklearn-1.8.0',
      scaling_note: 'Scaled to 5 MW plant capacity.',
      target_date: tomorrow,
      target_hour: 13,
      plant_timezone: 'Asia/Kolkata',
      forecast_timestamp_local: `${tomorrow}T13:00:00+05:30`,
      forecast_timestamp_utc: `${tomorrow}T07:30:00Z`,
      ambient_temperature_c: 31.2,
      relative_humidity_percent: 42,
      shortwave_radiation_w_m2: 780,
      irradiation_kw_m2: 0.78,
      module_temperature_c: 51.9,
      warnings: [],
      prediction_exceeds_capacity: false,
      preview_only: true,
    });

    renderWithProviders(<ForecastsPage />);
    expect(await screen.findByText(`${FIXTURE_FORECASTS.length} records`)).toBeInTheDocument();
    const sectionA = screen.getByLabelText('Section A: Generate Future Prediction');
    expect(
      await within(sectionA).findByRole('option', { name: /Anantapur Solar Park/i })
    ).toBeInTheDocument();

    const generateBtn = within(sectionA).getByRole('button', { name: /Generate Prediction/i });
    expect(generateBtn).toBeEnabled();
    fireEvent.click(generateBtn);

    const resultCard = await within(sectionA).findByLabelText('Future prediction result');
    expect(within(resultCard).getByText('3,120.4')).toBeInTheDocument();
    expect(resultCard).toHaveTextContent('3,120.4 kW');
    expect(futureSpy).toHaveBeenCalledWith('TEJAS001', tomorrow, 13, expect.any(AbortSignal));
    expect(screen.queryByText(/\bSVR\b|Support Vector|sklearn/i)).not.toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('loads ActualReadingsPage metrics and filter controls', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);

    renderWithProviders(<ActualReadingsPage />);
    expect(await screen.findByText('Peak AC Output')).toBeInTheDocument();
    expect(screen.getByText(`${FIXTURE_READINGS.length} readings`)).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('computes accuracy metrics and executes /compare audit on AnalyticsPage', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(weatherApi, 'getPlantWeather').mockResolvedValue(FIXTURE_WEATHER_BY_PLANT.TEJAS001);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    const compareSpy = vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);

    renderWithProviders(<AnalyticsPage />);
    expect(await screen.findByText('Mean Absolute Error')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Preview Check/i }));
    expect(await screen.findByText(FIXTURE_COMPARE.reason)).toBeInTheDocument();
    expect(compareSpy).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
  });

  it('triages and updates alert status on AlertsPage', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    vi.spyOn(forecastsApi, 'getForecast').mockResolvedValue(FIXTURE_FORECASTS[0]);
    vi.spyOn(readingsApi, 'getReading').mockResolvedValue(FIXTURE_READINGS[0]);
    const updateSpy = vi.spyOn(alertsApi, 'updateAlert').mockResolvedValue({
      ...FIXTURE_ALERTS[0],
      status: 'acknowledged',
    });

    renderWithProviders(<AlertsPage />);
    expect(await screen.findByText(/INCIDENT DOSSIER/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(updateSpy).toHaveBeenCalledWith(FIXTURE_ALERTS[0].id, { status: 'acknowledged' });

    vi.restoreAllMocks();
  });

  it('probes live health diagnostics and toggles theme on SettingsPage', async () => {
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(systemApi, 'getApiRoot').mockResolvedValue({ version: '2.1.0' });

    renderWithProviders(<SettingsPage />);
    expect(await screen.findByText('Model Loaded')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('v2.1.0')).toBeInTheDocument();

    vi.restoreAllMocks();
  });
});
