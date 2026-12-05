import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearApiCache } from '../api/cache';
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
import { ComparisonPage } from '../pages/ComparisonPage';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderComparisonPage() {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ComparisonPage />
          <ToastContainer />
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

describe('ComparisonPage data-quality and verdict behavior', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('gives data_quality_warning highest priority over deviation_detected=false and never renders Within Normal Range', async () => {
    const dqDetail =
      "Recorded power (12,500.0 kW) exceeds Anantapur Solar Park's registered nameplate capacity (10,000.0 kW). Verify units (kW vs W) or meter scaling.";
    const dqResponse = {
      ...FIXTURE_COMPARE,
      plant_id: 'TEJAS001',
      plant_name: 'Anantapur Solar Park',
      predicted_power_kw: 7200,
      actual_power_kw: 12500,
      residual_kw: 5300,
      deviation_kw: 5300,
      deviation_percent: 73.61,
      daytime: true,
      deviation_detected: false,
      severity: null,
      alert_generated: false,
      alert: null,
      data_quality_warning: true,
      data_quality_reasons: [dqDetail],
      reason:
        "DATA QUALITY WARNING: Recorded power (12,500.0 kW) exceeds Anantapur Solar Park's registered nameplate capacity (10,000.0 kW).",
    };

    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(dqResponse);
    const runSpy = vi.spyOn(deviationsApi, 'runComparison').mockResolvedValue(dqResponse);

    renderComparisonPage();

    const resultCard = await screen.findByLabelText('Comparison result');
    expect(within(resultCard).getByText('DATA QUALITY WARNING')).toBeInTheDocument();
    expect(within(resultCard).getByText('Suspicious Input · Alert Suppressed')).toBeInTheDocument();
    expect(
      within(resultCard).getByText(
        /cannot be reliably assessed against expected generation because its input data is suspicious/i
      )
    ).toBeInTheDocument();
    expect(within(resultCard).getByText(dqResponse.reason)).toBeInTheDocument();
    expect(within(resultCard).getByText(dqDetail)).toBeInTheDocument();

    expect(screen.queryByText(/Within Normal Range/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/within normal operating range/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Moderate Deviation Detected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/High Deviation Detected/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Compare & Save Alert/i }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Within Normal Range/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Deviation Alert Created/i)).not.toBeInTheDocument();
    expect(within(resultCard).getByText('DATA QUALITY WARNING')).toBeInTheDocument();
  });

  it('preserves nighttime, normal, moderate-deviation, and high-deviation comparison verdicts', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);

    const previewSpy = vi
      .spyOn(deviationsApi, 'previewComparison')
      .mockResolvedValueOnce({
        ...FIXTURE_COMPARE,
        daytime: false,
        deviation_detected: false,
        severity: null,
        data_quality_warning: false,
        data_quality_reasons: [],
        reason: 'Nighttime or low irradiation; deviation check skipped.',
      })
      .mockResolvedValueOnce({
        ...FIXTURE_COMPARE,
        daytime: true,
        deviation_detected: false,
        severity: null,
        data_quality_warning: false,
        data_quality_reasons: [],
        reason: 'Actual generation is within normal operating range.',
      })
      .mockResolvedValueOnce({
        ...FIXTURE_COMPARE,
        daytime: true,
        deviation_detected: true,
        severity: 'medium',
        data_quality_warning: false,
        data_quality_reasons: [],
        reason: 'Under-generation detected: moderate shortfall.',
      });

    const runSpy = vi.spyOn(deviationsApi, 'runComparison').mockResolvedValueOnce({
      ...FIXTURE_COMPARE,
      daytime: true,
      deviation_detected: true,
      severity: 'high',
      alert_generated: true,
      alert: { ...FIXTURE_COMPARE.alert, id: 901 },
      data_quality_warning: false,
      data_quality_reasons: [],
      reason: 'Actual power dropped below 50% of predicted.',
    });

    renderComparisonPage();

    // 1. Nighttime
    const resultCard = await screen.findByLabelText('Comparison result');
    expect(within(resultCard).getByText('Low Irradiance (Skipped)')).toBeInTheDocument();

    // 2. Normal
    fireEvent.click(screen.getByRole('button', { name: /Compare Predicted vs Actual/i }));
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));
    expect(await within(resultCard).findByText('Within Normal Range')).toBeInTheDocument();

    // 3. Moderate deviation
    fireEvent.click(screen.getByRole('button', { name: /Compare Predicted vs Actual/i }));
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(3));
    expect(await within(resultCard).findByText('Moderate Deviation Detected')).toBeInTheDocument();

    // 4. High deviation + alert
    fireEvent.click(screen.getByRole('button', { name: /Compare & Save Alert/i }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    expect(await within(resultCard).findByText('High Deviation Detected')).toBeInTheDocument();
    expect(within(resultCard).getByRole('link', { name: /Open Alert #901/i })).toBeInTheDocument();
  });
});
