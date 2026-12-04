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
import { ComparisonPage } from '../pages/ComparisonPage';
import {
  FIXTURE_COMPARE,
  FIXTURE_FORECASTS,
  FIXTURE_PLANTS,
  FIXTURE_READINGS,
} from './fixtures/dashboardFixtures';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderComparisonPage(initialEntry = '/comparison') {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter
          initialEntries={[initialEntry]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <ComparisonPage />
          <ToastContainer />
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

describe('Monitoring & Analytics — ComparisonPage', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('loads real plants, previews predicted vs actual comparison, and saves deviation alert on request', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    const previewSpy = vi
      .spyOn(deviationsApi, 'previewComparison')
      .mockResolvedValue(FIXTURE_COMPARE);
    const runSpy = vi.spyOn(deviationsApi, 'runComparison').mockResolvedValue({
      ...FIXTURE_COMPARE,
      deviation_detected: true,
      severity: 'high',
      alert_generated: true,
      alert: { id: 404 },
      reason: 'High under-generation detected (-1,500 kW).',
    });

    renderComparisonPage('/comparison');

    expect(
      await screen.findByRole('heading', { name: 'Prediction vs. Actual Comparison' })
    ).toBeInTheDocument();
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(1));

    const compareBtn = await screen.findByRole('button', { name: /Compare Predicted vs Actual/i });
    await waitFor(() => expect(compareBtn).toBeEnabled());

    // Read-only compare button calls GET /plants/{id}/compare
    fireEvent.click(compareBtn);
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));

    const saveAlertBtn = screen.getByRole('button', { name: /Compare & Save Alert/i });
    await waitFor(() => expect(saveAlertBtn).toBeEnabled());

    // Save alert button calls POST /plants/{id}/compare with create_alert: true
    fireEvent.click(saveAlertBtn);
    await waitFor(() =>
      expect(runSpy).toHaveBeenCalledWith('TEJAS001', {
        reading_id: undefined,
        forecast_id: undefined,
        create_alert: true,
      })
    );
    const resultSection = await screen.findByLabelText('Comparison result');
    expect(within(resultSection).getByText('High Deviation Detected')).toBeInTheDocument();
    expect(await within(resultSection).findByText(/High under-generation detected/i)).toBeInTheDocument();
    expect(within(resultSection).getByRole('link', { name: /Open Alert #404/i })).toHaveAttribute(
      'href',
      '/alerts'
    );
  });

  it('renders clear empty state when no solar plants exist', async () => {
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue([]);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue([]);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue([]);

    renderComparisonPage('/comparison');
    expect(await screen.findByText('No solar plants registered')).toBeInTheDocument();
  });
});
