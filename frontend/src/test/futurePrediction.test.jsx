import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as predictionsApi from '../api/predictionsApi';
import { FuturePredictionPanel } from '../components/forecasts/FuturePredictionPanel';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import { ForecastsPage } from '../pages/ForecastsPage';
import { getLocalYmdDate } from '../utils/date';
import {
  FIXTURE_FORECASTS,
  FIXTURE_PLANTS,
} from './fixtures/dashboardFixtures';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderPanel(props = {}) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <FuturePredictionPanel plants={FIXTURE_PLANTS} plantsLoading={false} {...props} />
    </MemoryRouter>
  );
}

function makeFutureResult(overrides = {}) {
  return {
    plant_id: 'TEJAS002',
    plant_name: 'Kurnool East Array',
    target_date: getLocalYmdDate(1),
    target_hour: 15,
    plant_timezone: 'Asia/Kolkata',
    forecast_timestamp_local: `${getLocalYmdDate(1)}T15:00`,
    forecast_timestamp_utc: `${getLocalYmdDate(1)}T09:30:00+00:00`,
    ambient_temperature_c: 32.1,
    relative_humidity_percent: 38,
    shortwave_radiation_w_m2: 810,
    irradiation_kw_m2: 0.81,
    module_temperature_c: 53.79,
    hour_sin: -0.707107,
    hour_cos: -0.707107,
    raw_model_prediction_kw: 24500.0,
    predicted_power_kw: 4177.39,
    installed_capacity_kw: 8500.0,
    capacity_factor: 0.4915,
    prediction_exceeds_capacity: false,
    model_version: 'svr-pipeline-sklearn-1.8.0',
    prediction_source: 'ml_model',
    weather_source: 'open-meteo',
    warnings: [],
    scaling_note:
      'Raw model output was converted to a capacity factor and scaled to installed capacity.',
    ...overrides,
  };
}

describe('Stage 4 — Future Date & Time Solar Prediction UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows empty state, 12-hour AM/PM options, loading state, and renders full result + advisory warnings', async () => {
    let resolvePromise;
    const futureSpy = vi.spyOn(predictionsApi, 'predictFuturePower').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePromise = resolve;
        })
    );

    renderPanel();

    // Empty state before first prediction
    expect(screen.getByText(/No future prediction generated yet/i)).toBeInTheDocument();

    // Dynamic plants (no hardcoding) & 12-hour AM/PM hour display
    const plantSelect = screen.getByLabelText(/Solar Plant/i);
    const dateInput = screen.getByLabelText(/Target Date/i);
    const hourSelect = screen.getByLabelText(/Target Hour/i);
    expect(screen.getByRole('option', { name: '12:00 AM (00:00)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '1:00 PM (13:00)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '3:00 PM (15:00)' })).toBeInTheDocument();

    const targetDate = getLocalYmdDate(2);
    fireEvent.change(plantSelect, { target: { value: 'TEJAS002' } });
    fireEvent.change(dateInput, { target: { value: targetDate } });
    fireEvent.change(hourSelect, { target: { value: '15' } });

    const submitBtn = screen.getByRole('button', { name: /Generate Prediction/i });
    fireEvent.click(submitBtn);

    // Loading state and disabled submit button
    expect(screen.getByRole('status')).toHaveTextContent(/Generating future solar prediction/i);
    expect(screen.getByRole('button', { name: /Generating Prediction/i })).toBeDisabled();
    expect(futureSpy).toHaveBeenCalledWith('TEJAS002', targetDate, 15, expect.any(AbortSignal));

    // Resolve with clipped + baseline advisory warnings
    resolvePromise(
      makeFutureResult({
        target_date: targetDate,
        forecast_timestamp_local: `${targetDate}T15:00`,
        predicted_power_kw: 8500.0,
        installed_capacity_kw: 8500.0,
        capacity_factor: 1.045,
        prediction_exceeds_capacity: true,
        warnings: [
          'Scaled prediction exceeded installed capacity and was capped at installed_capacity_kw.',
          'Plant TEJAS002 uses baseline model approximation scaled to installed capacity.',
        ],
      })
    );

    // Main kW + MW + plant + weather + prediction details
    expect(await screen.findByLabelText('Future prediction result')).toBeInTheDocument();
    expect(screen.getByText('(8.50 MW)')).toBeInTheDocument();
    expect(screen.getByText('Forecast Preview — Not Saved')).toBeInTheDocument();

    const ambientCell = screen.getByText('Ambient Temp').closest('div').parentElement;
    expect(within(ambientCell).getByText(/32\.1/)).toBeInTheDocument();

    const humidityCell = screen.getByText('Humidity').closest('div').parentElement;
    expect(within(humidityCell).getByText(/38/)).toBeInTheDocument();

    const irradiationCell = screen.getByText('Irradiation').closest('div').parentElement;
    expect(within(irradiationCell).getByText(/0\.810/)).toBeInTheDocument();

    const radiationCell = screen.getByText('Shortwave Radiation').closest('div').parentElement;
    expect(within(radiationCell).getByText('810')).toBeInTheDocument();

    expect(screen.getByText('53.79 °C')).toBeInTheDocument();
    expect(screen.getByText('104.5%')).toBeInTheDocument();
    expect(screen.getByText('8,500 kW (8.50 MW)')).toBeInTheDocument();
    expect(screen.getByText('Prediction Engine')).toBeInTheDocument();
    expect(screen.getByText('ML Model')).toBeInTheDocument();
    expect(screen.queryByText(/SVR|Support Vector|sklearn/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Why This Prediction?' })).toBeInTheDocument();

    // Informational advisory warnings (role=status, NOT fatal alert)
    const advisoryRegion = screen.getByRole('status');
    expect(advisoryRegion).toHaveTextContent(/capped at the rated limit/i);
    expect(advisoryRegion).toHaveTextContent(/uses a baseline solar reference scaled to its installed capacity/i);

    // Explicit Save Forecast action (including error retry -> saved confirmation)
    const saveBtn = screen.getByRole('button', { name: /Save Forecast/i });
    const createSpy = vi
      .spyOn(forecastsApi, 'createForecast')
      .mockRejectedValueOnce({ status: 500, message: 'Database unavailable' })
      .mockResolvedValueOnce({
        id: 501,
        plant_id: 'TEJAS002',
        forecast_timestamp: `${targetDate}T09:30:00Z`,
        predicted_power_kw: 8500.0,
        source: 'ml_model',
        model_version: 'svr-pipeline-sklearn-1.8.0',
        created_at: `${targetDate}T09:30:00Z`,
      });

    fireEvent.click(saveBtn);
    expect(
      await screen.findByText(/Could not save prediction to forecast history/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    expect(await screen.findByText('Saved Forecast #501')).toBeInTheDocument();
    const resultCard = screen.getByLabelText('Future prediction result');
    expect(within(resultCard).getByText('Saved to Forecast History')).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        plant_id: 'TEJAS002',
        predicted_power_kw: 8500.0,
        source: 'ml_model',
        model_version: 'svr-pipeline-sklearn-1.8.0',
      })
    );
  });

  it('prevents obviously past or invalid dates client-side without calling backend', async () => {
    const futureSpy = vi.spyOn(predictionsApi, 'predictFuturePower');
    renderPanel();

    const dateInput = screen.getByLabelText(/Target Date/i);
    const submitBtn = screen.getByRole('button', { name: /Generate Prediction/i });

    // Past date
    fireEvent.change(dateInput, { target: { value: getLocalYmdDate(-1) } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert')).toHaveTextContent(/Selected date is in the past/i);
    expect(futureSpy).not.toHaveBeenCalled();

    // Empty / invalid date
    fireEvent.change(dateInput, { target: { value: '' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a valid date in YYYY-MM-DD format/i);
    expect(futureSpy).not.toHaveBeenCalled();
  });

  it('handles backend 422 (past hour today / missing forecast hour), 401, 502, and 504 cleanly', async () => {
    const futureSpy = vi.spyOn(predictionsApi, 'predictFuturePower');
    renderPanel();

    const dateInput = screen.getByLabelText(/Target Date/i);
    const submitBtn = screen.getByRole('button', { name: /Generate Prediction/i });

    // Past hour today -> goes to backend with today's date -> 422 from backend
    fireEvent.change(dateInput, { target: { value: getLocalYmdDate(0) } });
    futureSpy.mockRejectedValueOnce({
      status: 422,
      message: "Target date and hour must be in the future in the plant's local timezone.",
    });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/\(HTTP 422\)/i)).toBeInTheDocument();
    expect(screen.getByText(/must be in the future in the plant's local timezone/i)).toBeInTheDocument();

    // Missing forecast hour -> 422
    fireEvent.change(dateInput, { target: { value: getLocalYmdDate(1) } });
    futureSpy.mockRejectedValueOnce({
      status: 422,
      message: "Requested forecast hour '2026-12-01T13:00' is not available from Open-Meteo.",
    });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/not available from Open-Meteo/i)).toBeInTheDocument();

    // 401 unauthorized -> friendly Settings guidance
    futureSpy.mockRejectedValueOnce({
      status: 401,
      isAuthError: true,
      message: 'Invalid credentials',
    });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/\(HTTP 401\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Verify HTTP Basic credentials in Settings/i)).toBeInTheDocument();

    // 502 upstream weather error
    futureSpy.mockRejectedValueOnce({
      status: 502,
      message: 'Weather service returned an error.',
    });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/\(HTTP 502\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Weather service returned an error/i)).toBeInTheDocument();

    // 504 upstream timeout
    futureSpy.mockRejectedValueOnce({
      status: 504,
      message: 'Weather service timed out.',
    });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/\(HTTP 504\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Weather service timed out/i)).toBeInTheDocument();
  });

  it('integrates Section A preview + Save Forecast with Section B Saved Forecast History inside ForecastsPage', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    const listForecastSpy = vi
      .spyOn(forecastsApi, 'fetchAllForecastsInRange')
      .mockResolvedValue(FIXTURE_FORECASTS);
    const futureSpy = vi
      .spyOn(predictionsApi, 'predictFuturePower')
      .mockResolvedValue(makeFutureResult({ plant_id: 'TEJAS001', plant_name: 'Anantapur Solar Park' }));
    const createSpy = vi.spyOn(forecastsApi, 'createForecast').mockResolvedValue({
      id: 777,
      plant_id: 'TEJAS001',
      forecast_timestamp: `${getLocalYmdDate(1)}T09:30:00Z`,
      predicted_power_kw: 4177.39,
      source: 'ml_model',
      model_version: 'svr-pipeline-sklearn-1.8.0',
      created_at: `${getLocalYmdDate(1)}T09:30:00Z`,
    });

    render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <ForecastsPage />
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );

    expect(
      await screen.findByRole('heading', { name: /Generate Future Prediction/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Saved Forecast History/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Solar Plant$/i)).toHaveValue('TEJAS001');

    fireEvent.click(screen.getByRole('button', { name: /Generate Prediction/i }));
    expect(await screen.findByLabelText('Future prediction result')).toBeInTheDocument();
    expect(futureSpy).toHaveBeenCalledWith('TEJAS001', getLocalYmdDate(1), 13, expect.any(AbortSignal));
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Save Forecast/i }));
    expect(await screen.findByText('Saved Forecast #777')).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(listForecastSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/\bSVR\b|Support Vector|sklearn/i)).not.toBeInTheDocument();
  });

  it('sanitizes backend explanation text containing technical algorithm names before display', async () => {
    vi.spyOn(predictionsApi, 'predictFuturePower').mockResolvedValue(
      makeFutureResult({
        plant_id: 'TEJAS001',
        explanation: {
          title: 'Why This Prediction?',
          summary:
            'The Support Vector Regression model predicts 4,177.39 kW based on patterns learned by the SVR model.',
          factors: [
            {
              key: 'model',
              label: 'Forecasting',
              detail: 'Computed by SVR Pipeline using weather inputs.',
            },
          ],
        },
      })
    );

    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /Generate Prediction/i }));

    expect(await screen.findByRole('heading', { name: 'Why This Prediction?' })).toBeInTheDocument();
    expect(screen.queryByText(/\bSVR\b|Support Vector Regression/i)).not.toBeInTheDocument();
    expect(screen.getByText(/patterns learned by the ML model/i)).toBeInTheDocument();
  });
});
