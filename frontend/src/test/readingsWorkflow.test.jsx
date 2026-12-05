import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as alertsApi from '../api/alertsApi';
import * as apiCache from '../api/cache';
import { clearApiCache } from '../api/cache';
import { apiClient } from '../api/client';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as readingsApi from '../api/readingsApi';
import { ToastContainer } from '../components/feedback/ToastContainer';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import {
  FIXTURE_COMPARE,
  FIXTURE_FORECASTS,
  FIXTURE_PLANTS,
  FIXTURE_READINGS,
} from './fixtures/dashboardFixtures';
import { ActualReadingsPage } from '../pages/ActualReadingsPage';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderReadings() {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ActualReadingsPage />
          <ToastContainer />
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

describe('Phase 8 — Actual Readings & Performance workflow', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('validates ReadingCreate schema, logs a reading, and renders automatic retrospective verification + alert outcome', async () => {
    const currentReadings = [...FIXTURE_READINGS];
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockImplementation(async () => [...currentReadings]);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);

    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue({
      ...FIXTURE_COMPARE,
      deviation_detected: false,
      severity: null,
      residual_kw: 45.2,
      deviation_kw: 45.2,
      deviation_percent: 0.9,
      daytime: true,
      threshold_kw: 856.2,
      reason: 'Actual generation is within normal operating range.',
    });

    const createSpy = vi
      .spyOn(readingsApi, 'createReading')
      .mockImplementation(async (payload) => {
        const saved = {
          id: 999,
          created_at: new Date().toISOString(),
          ...payload,
          verification: {
            status: 'deviation_detected',
            verification_available: true,
            comparison_mode: 'retrospective_svr_estimate',
            expected_source_label: 'RETROSPECTIVE MODEL ESTIMATE',
            is_retrospective_estimate: true,
            persisted_to_forecasts: false,
            data_quality_warning: false,
            data_quality_flags: [],
            data_quality_reasons: [],
            operational_notes: [],
            forecast_id: null,
            forecast_timestamp: null,
            time_gap_minutes: null,
            predicted_power_kw: 5420,
            actual_power_kw: payload.actual_power_kw,
            residual_kw: -2470,
            deviation_kw: 2470,
            deviation_percent: 45.57,
            threshold_kw: 1709.5,
            daytime: true,
            deviation_detected: true,
            severity: 'medium',
            plant_timezone: 'Asia/Kolkata',
            module_temperature_source: 'Measured panel module temperature',
            model_version: 'svr-pipeline-sklearn-1.8.0',
            alert_generated: true,
            alert_reused: false,
            alert_id: 888,
            alert_status: 'open',
            explanation:
              'Compared recorded output (2,950.0 kW) against a RETROSPECTIVE MODEL ESTIMATE of 5,420.0 kW. Alert #888 created.',
          },
        };
        currentReadings.unshift(saved);
        return saved;
      });

    renderReadings();

    // Initial nominal backend verdict
    expect(await screen.findByText('Close to Prediction · Nominal')).toBeInTheDocument();
    expect(screen.getByText(/Backend Threshold: 856\.2 kW/i)).toBeInTheDocument();

    // Open Add Reading modal & test strict required field validation (empty '' is rejected, not coerced to 0)
    fireEvent.click(screen.getByRole('button', { name: /Add Reading/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Actual power (kW) is required.'
    );
    expect(createSpy).not.toHaveBeenCalled();

    // Enter negative power -> blocked
    fireEvent.change(within(dialog).getByLabelText(/Actual Power/i), { target: { value: '-10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Actual power must be >= 0 kW.'
    );

    // Clear ambient temp -> required validation error (and fill required environmental fields)
    fireEvent.change(within(dialog).getByLabelText(/Actual Power/i), { target: { value: '2950' } });
    fireEvent.change(within(dialog).getByLabelText(/Irradiation/i), { target: { value: '0.72' } });
    fireEvent.change(within(dialog).getByLabelText(/Module Temp/i), { target: { value: '41.2' } });
    fireEvent.change(within(dialog).getByLabelText(/Ambient Temp/i), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Ambient temperature (°C) is required.'
    );

    // Fill valid reading fields & submit
    fireEvent.change(within(dialog).getByLabelText(/Ambient Temp/i), { target: { value: '30.2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      plant_id: 'TEJAS001',
      ambient_temperature: 30.2,
      actual_power_kw: 2950,
      source: 'scada',
    });

    // Verifies post-save retrospective estimate banner, explanation, and alert link appear cleanly
    const verifyBox = await screen.findByLabelText('Automatic reading verification');
    expect(within(verifyBox).getAllByText('RETROSPECTIVE MODEL ESTIMATE').length).toBeGreaterThanOrEqual(1);
    expect(within(verifyBox).getByText('Moderate Deviation')).toBeInTheDocument();
    expect(within(verifyBox).getByText(/45\.57%/)).toBeInTheDocument();
    expect(within(verifyBox).getByRole('link', { name: /Open Alert #888/i })).toHaveAttribute(
      'href',
      '/alerts?plant_id=TEJAS001'
    );

    vi.restoreAllMocks();
  });

  it('displays DATA QUALITY WARNING without creating alerts when an over-capacity reading is saved, and supports alerts cache invalidation', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({
      data: [{ id: 1, plant_id: 'ANANTAPUR_01' }],
    });
    const invalidateSpy = vi.spyOn(apiCache, 'invalidateApiCache');

    await alertsApi.listAlerts();
    await alertsApi.listAlerts();
    expect(getSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue([...FIXTURE_READINGS]);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);

    vi.spyOn(apiClient, 'post').mockImplementation(async (url, cleanPayload) => {
      if (url === '/readings') {
        return {
          data: {
            id: 1005,
            created_at: new Date().toISOString(),
            ...cleanPayload,
            verification: {
              status: 'data_quality_warning',
              verification_available: true,
              comparison_mode: 'retrospective_svr_estimate',
              expected_source_label: 'DATA QUALITY WARNING',
              is_retrospective_estimate: true,
              persisted_to_forecasts: false,
              data_quality_warning: true,
              data_quality_flags: ['exceeds_rated_capacity'],
              data_quality_reasons: [
                'Recorded power (12,500.0 kW) exceeds Anantapur Solar Park rated capacity (10,000.0 kW).',
              ],
              operational_notes: [],
              forecast_id: null,
              forecast_timestamp: null,
              time_gap_minutes: null,
              predicted_power_kw: 7200,
              actual_power_kw: cleanPayload.actual_power_kw,
              residual_kw: 5300,
              deviation_kw: 5300,
              deviation_percent: null,
              threshold_kw: null,
              daytime: true,
              deviation_detected: false,
              severity: null,
              plant_timezone: 'Asia/Kolkata',
              module_temperature_source: 'Measured panel module temperature',
              model_version: 'svr-pipeline-sklearn-1.8.0',
              alert_generated: false,
              alert_reused: false,
              alert_id: null,
              alert_status: null,
              explanation:
                'DATA QUALITY WARNING: Recorded power exceeds nameplate capacity. Reading preserved; no operational alert created.',
            },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    });

    renderReadings();
    fireEvent.click(await screen.findByRole('button', { name: /Add Reading/i }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/Actual Power/i), { target: { value: '12500' } });
    fireEvent.change(within(dialog).getByLabelText(/Irradiation/i), { target: { value: '0.80' } });
    fireEvent.change(within(dialog).getByLabelText(/Ambient Temp/i), { target: { value: '31.0' } });
    fireEvent.change(within(dialog).getByLabelText(/Module Temp/i), { target: { value: '45.0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));

    const verifyBox = await screen.findByLabelText('Automatic reading verification');
    expect(within(verifyBox).getAllByText('DATA QUALITY WARNING').length).toBeGreaterThanOrEqual(1);
    expect(within(verifyBox).getByText('Alert Suppressed')).toBeInTheDocument();
    expect(within(verifyBox).getByText(/exceeds Anantapur Solar Park rated capacity/i)).toBeInTheDocument();
    expect(invalidateSpy).toHaveBeenCalledWith('alerts:');

    await alertsApi.listAlerts();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('supports Audit & Flag Alert, high deviation indicator, search filter, and row actions', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);
    const runSpy = vi.spyOn(deviationsApi, 'runComparison').mockResolvedValue({
      ...FIXTURE_COMPARE,
      alert_generated: true,
      alert: { ...FIXTURE_COMPARE.alert, id: 777 },
    });
    const deleteSpy = vi.spyOn(readingsApi, 'deleteReading').mockResolvedValue(undefined);

    renderReadings();

    // FIXTURE_COMPARE has severity='high'
    expect(await screen.findByText('High Deviation')).toBeInTheDocument();

    // Audit & Flag Alert calls POST /plants/{id}/compare with create_alert: true
    fireEvent.click(screen.getByRole('button', { name: /Audit & Flag Alert/i }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Alert #777 Created')).toBeInTheDocument();

    // Switch chart tabs
    fireEvent.click(screen.getByRole('tab', { name: /Thermal & Power/i }));
    expect(screen.getByText('Actual Power & Thermal Correlation')).toBeInTheDocument();

    // Filter via search input
    const tejas2Count = FIXTURE_READINGS.filter((r) => r.plant_id === 'TEJAS002').length;
    fireEvent.change(screen.getByLabelText('Search actual readings'), {
      target: { value: 'TEJAS002' },
    });
    expect(screen.getByText(`${tejas2Count} readings`)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search actual readings'), { target: { value: '' } });

    // Row compare click
    const sortedTopId = [...FIXTURE_READINGS].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    )[0].id;
    fireEvent.click(screen.getByLabelText(`Compare reading ${sortedTopId}`));
    await waitFor(() =>
      expect(deviationsApi.previewComparison).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ reading_id: sortedTopId })
      )
    );

    // Row delete confirmation
    fireEvent.click(screen.getByLabelText(`Delete reading ${sortedTopId}`));
    const confirm = await screen.findByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete Reading' }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(sortedTopId));

    vi.restoreAllMocks();
  });
});
