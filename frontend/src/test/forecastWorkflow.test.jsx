import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as predictionsApi from '../api/predictionsApi';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import { ForecastsPage } from '../pages/ForecastsPage';
import { getLocalYmdDate } from '../utils/date';
import { FIXTURE_FORECASTS, FIXTURE_PLANTS } from './fixtures/dashboardFixtures';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderForecasts(initialEntry = '/forecasts') {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter
          initialEntries={[initialEntry]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <ForecastsPage />
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

function makeFuturePrediction(overrides = {}) {
  const tomorrow = getLocalYmdDate(1);
  return {
    plant_id: 'TEJAS002',
    plant_name: 'Kurnool East Array',
    installed_capacity_kw: 8500,
    predicted_power_kw: 6250.5,
    capacity_factor: 0.7354,
    model_version: 'svr-pipeline-sklearn-1.8.0',
    scaling_note:
      'Raw model output was converted to a capacity factor and scaled to installed capacity.',
    target_date: tomorrow,
    target_hour: 13,
    plant_timezone: 'Asia/Kolkata',
    forecast_timestamp_local: `${tomorrow}T13:00:00+05:30`,
    forecast_timestamp_utc: `${tomorrow}T07:30:00Z`,
    ambient_temperature_c: 32.1,
    relative_humidity_percent: 38,
    shortwave_radiation_w_m2: 810,
    irradiation_kw_m2: 0.81,
    module_temperature_c: 53.79,
    warnings: [],
    prediction_exceeds_capacity: false,
    preview_only: true,
    ...overrides,
  };
}

describe('Unified Future Prediction & Forecasts workflow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('previews future prediction without saving, saves via Save Forecast, and displays updated history with plant names', async () => {
    const tomorrow = getLocalYmdDate(1);
    const savedRow = {
      id: 991,
      plant_id: 'TEJAS002',
      forecast_timestamp: `${tomorrow}T07:30:00Z`,
      predicted_power_kw: 6250.5,
      source: 'ml_model',
      model_version: 'svr-pipeline-sklearn-1.8.0',
      created_at: `${tomorrow}T07:30:00Z`,
    };

    let historyRows = [...FIXTURE_FORECASTS];
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    const listForecastSpy = vi
      .spyOn(forecastsApi, 'fetchAllForecastsInRange')
      .mockImplementation(async () => historyRows);
    const futureSpy = vi
      .spyOn(predictionsApi, 'predictFuturePower')
      .mockResolvedValue(makeFuturePrediction());
    const createSpy = vi.spyOn(forecastsApi, 'createForecast').mockImplementation(async () => {
      historyRows = [savedRow, ...historyRows];
      return savedRow;
    });

    renderForecasts();

    expect(
      await screen.findByRole('heading', { name: 'Future Prediction & Forecasts' })
    ).toBeInTheDocument();

    const sectionA = screen.getByLabelText('Section A: Generate Future Prediction');
    const sectionB = screen.getByLabelText('Section B: Saved Forecast History');

    // Section B shows existing saved forecasts with plant names and sanitized Prediction Engine labels
    expect(await within(sectionB).findByText(`${FIXTURE_FORECASTS.length} records`)).toBeInTheDocument();
    expect(within(sectionB).getAllByText('Anantapur Solar Park').length).toBeGreaterThanOrEqual(1);
    expect(within(sectionB).getAllByText('Kurnool East Array').length).toBeGreaterThanOrEqual(1);
    expect(within(sectionB).getByText('Prediction Engine')).toBeInTheDocument();
    expect(screen.queryByText(/\bSVR\b|Support Vector|sklearn|svr_rbf/i)).not.toBeInTheDocument();

    // 1. Select plant and generate future prediction preview
    fireEvent.change(within(sectionA).getByLabelText(/Solar Plant/i), {
      target: { value: 'TEJAS002' },
    });
    fireEvent.click(within(sectionA).getByRole('button', { name: /Generate Prediction/i }));

    const resultCard = await within(sectionA).findByLabelText('Future prediction result');
    expect(within(sectionA).getByText('Forecast Preview — Not Saved')).toBeInTheDocument();
    expect(within(resultCard).getByText('6,250.5')).toBeInTheDocument();
    expect(resultCard).toHaveTextContent('6,250.5 kW');
    expect(within(resultCard).getByText('(6.25 MW)')).toBeInTheDocument();
    expect(futureSpy).toHaveBeenCalledWith('TEJAS002', tomorrow, 13, expect.any(AbortSignal));
    expect(createSpy).not.toHaveBeenCalled();

    // 2. Explicit Save Forecast persists to database and updates Section B table
    fireEvent.click(within(sectionA).getByRole('button', { name: /Save Forecast/i }));
    expect(await within(sectionA).findByText('Saved Forecast #991')).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledWith({
      plant_id: 'TEJAS002',
      forecast_timestamp: `${tomorrow}T07:30:00.000Z`,
      predicted_power_kw: 6250.5,
      source: 'ml_model',
      model_version: 'svr-pipeline-sklearn-1.8.0',
    });

    expect(
      await within(sectionB).findByText(`${FIXTURE_FORECASTS.length + 1} records`)
    ).toBeInTheDocument();
    expect(within(sectionB).getByText('6,250.5 kW')).toBeInTheDocument();
    expect(listForecastSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('supports refreshing, searching by plant name, reviewing forecast details, and deleting a forecast', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    const listForecastSpy = vi
      .spyOn(forecastsApi, 'fetchAllForecastsInRange')
      .mockResolvedValue(FIXTURE_FORECASTS);
    const deleteSpy = vi.spyOn(forecastsApi, 'deleteForecast').mockResolvedValue(undefined);

    renderForecasts();

    const sectionB = screen.getByLabelText('Section B: Saved Forecast History');
    expect(
      await within(sectionB).findByText(`${FIXTURE_FORECASTS.length} records`)
    ).toBeInTheDocument();

    // Refresh History button triggers fresh fetch
    const callsBeforeRefresh = listForecastSpy.mock.calls.length;
    fireEvent.click(within(sectionB).getByRole('button', { name: /Refresh History/i }));
    expect(listForecastSpy.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    expect(await within(sectionB).findByText(`${FIXTURE_FORECASTS.length} records`)).toBeInTheDocument();

    // Search by plant name
    const searchInput = within(sectionB).getByLabelText('Search forecast history');
    fireEvent.change(searchInput, { target: { value: 'Kurnool' } });
    const kurnoolCount = FIXTURE_FORECASTS.filter((f) => f.plant_id === 'TEJAS002').length;
    expect(within(sectionB).getByText(`${kurnoolCount} records`)).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: '' } });

    // Review newest saved forecast row
    const newest = [...FIXTURE_FORECASTS].sort(
      (a, b) => new Date(b.forecast_timestamp).getTime() - new Date(a.forecast_timestamp).getTime()
    )[0];
    fireEvent.click(await within(sectionB).findByLabelText(`Review forecast ${newest.id}`));
    const reviewDialog = await screen.findByRole('dialog');
    expect(
      within(reviewDialog).getByRole('heading', { name: new RegExp(`Forecast #${newest.id}`) })
    ).toBeInTheDocument();
    fireEvent.click(within(reviewDialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Delete newest forecast row via ConfirmDialog
    fireEvent.click(within(sectionB).getByLabelText(`Delete forecast ${newest.id}`));
    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete Forecast' }));
    expect(deleteSpy).toHaveBeenCalledWith(newest.id);
  });

  it('renders empty states cleanly and handles forecast history / prediction API errors with retry', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    const listForecastSpy = vi
      .spyOn(forecastsApi, 'fetchAllForecastsInRange')
      .mockRejectedValueOnce({ status: 503, message: 'History service unavailable' })
      .mockResolvedValueOnce([]);
    vi.spyOn(predictionsApi, 'predictFuturePower').mockRejectedValueOnce({
      status: 502,
      message: 'Open-Meteo weather error',
    });

    const { unmount } = renderForecasts();

    const sectionA = screen.getByLabelText('Section A: Generate Future Prediction');
    const sectionB = screen.getByLabelText('Section B: Saved Forecast History');

    // History API error -> Retry -> Empty saved forecasts state
    expect(
      await within(sectionB).findByText('Failed to load forecast history (HTTP 503)')
    ).toBeInTheDocument();
    expect(within(sectionB).getByText(/History service unavailable/i)).toBeInTheDocument();
    fireEvent.click(within(sectionB).getByRole('button', { name: /Retry/i }));
    expect(await within(sectionB).findByText('No saved forecasts found')).toBeInTheDocument();
    expect(listForecastSpy).toHaveBeenCalledTimes(2);

    // Future prediction API error in Section A
    expect(
      await within(sectionA).findByRole('option', { name: /Anantapur Solar Park/i })
    ).toBeInTheDocument();
    const generateBtn = within(sectionA).getByRole('button', { name: /Generate Prediction/i });
    expect(generateBtn).toBeEnabled();
    fireEvent.click(generateBtn);
    expect(
      await within(sectionA).findByText('Could not generate future prediction (HTTP 502)')
    ).toBeInTheDocument();
    expect(within(sectionA).getByText(/Open-Meteo weather error/i)).toBeInTheDocument();

    unmount();
    vi.restoreAllMocks();

    // Missing plants empty state
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue([]);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue([]);
    renderForecasts();
    expect(
      await screen.findByText('No plants available for future prediction')
    ).toBeInTheDocument();
    expect(await screen.findByText('No saved forecasts found')).toBeInTheDocument();
  });
});
