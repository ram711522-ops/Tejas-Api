import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearApiCache } from '../api/cache';
import { apiClient, DEFAULT_API_BASE_URL } from '../api/client';
import { reportProtectedAuthError, reportProtectedAuthSuccess } from '../api/connectionState';
import * as alertsApi from '../api/alertsApi';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as readingsApi from '../api/readingsApi';
import * as suitabilityApi from '../api/suitabilityApi';
import * as systemApi from '../api/systemApi';
import * as weatherApi from '../api/weatherApi';
import { App } from '../app/App';
import { DataTable } from '../components/data-display/DataTable';
import { StatCard } from '../components/data-display/StatCard';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog';
import { CommandNav } from '../components/layout/CommandNav';
import { SettingsProvider } from '../context/SettingsContext';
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

describe('Direct Dashboard Entry & 6-Module Navigation Shell (No Login)', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('opens Energy Overview directly at /, redirects /signin to /, checks /health, and navigates the 6 modules + subtabs', async () => {
    clearApiCache();
    const healthSpy = vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(systemApi, 'getApiRoot').mockResolvedValue({ version: '1.0.0' });
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(forecastsApi, 'getForecast').mockResolvedValue(FIXTURE_FORECASTS[0]);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(readingsApi, 'getReading').mockResolvedValue(FIXTURE_READINGS[0]);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);
    vi.spyOn(weatherApi, 'getPlantWeather').mockResolvedValue(FIXTURE_WEATHER_BY_PLANT.TEJAS001);
    vi.spyOn(suitabilityApi, 'getSuitabilityRegions').mockResolvedValue({
      country: 'India',
      states: ['Telangana'],
      districts_by_state: { Telangana: ['Hyderabad'] },
    });

    expect(DEFAULT_API_BASE_URL).toBe('http://localhost:8000');
    expect(apiClient.defaults.headers.common?.Authorization).toBeUndefined();

    // Accessing /signin redirects directly to /
    window.history.pushState({}, '', '/signin');
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Solar Plant Operations Centre' }, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByLabelText(/API Username/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/API Password/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign Out/i })).not.toBeInTheDocument();
    expect(healthSpy).toHaveBeenCalled();

    // Persistent backend status indicator is visible in header without navigating away
    expect(await screen.findByText('Backend Connected')).toBeInTheDocument();

    // CommandPalette open & close
    fireEvent.click(screen.getByRole('button', { name: 'Open command search' }));
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();

    // Primary nav has strictly 6 understandable modules and NO Settings button
    const navRail = screen.getByLabelText('Primary navigation');
    expect(within(navRail).getAllByRole('link')).toHaveLength(6);
    expect(within(navRail).queryByRole('link', { name: /Settings/i })).not.toBeInTheDocument();

    const routes = [
      { link: /Solar Plants/i, heading: 'Solar Plants', path: '/plants' },
      { link: /Generation/i, heading: 'Historical Generation', path: '/historical' },
      { link: /Forecasts/i, heading: 'Future Prediction & Forecasts', path: '/forecasts' },
      {
        link: /Site Suitability/i,
        heading: 'Solar Site Suitability & Recommendations',
        path: '/site-suitability',
      },
      {
        link: /Monitoring & Analytics/i,
        heading: 'Deviation Alerts & Incidents',
        path: '/alerts',
      },
      { link: /Overview/i, heading: 'Solar Plant Operations Centre', path: '/' },
    ];

    for (const item of routes) {
      fireEvent.click(within(navRail).getByRole('link', { name: item.link }));
      expect(
        await screen.findByRole('heading', { name: item.heading }, { timeout: 8000 })
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe(item.path);
    }

    // Subtabs under Generation (/historical -> /readings)
    fireEvent.click(within(navRail).getByRole('link', { name: /Generation/i }));
    const genSubNav = await screen.findByRole('navigation', { name: 'Generation sections' });
    fireEvent.click(within(genSubNav).getByRole('link', { name: 'Actual Readings' }));
    expect(
      await screen.findByRole('heading', { name: 'Actual Readings' }, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/readings');

    // Subtabs under Monitoring & Analytics (/alerts -> /comparison -> /analytics)
    fireEvent.click(within(navRail).getByRole('link', { name: /Monitoring & Analytics/i }));
    const monSubNav = await screen.findByRole('navigation', {
      name: 'Monitoring and Analytics sections',
    });
    fireEvent.click(within(monSubNav).getByRole('link', { name: 'Comparison' }));
    expect(
      await screen.findByRole('heading', { name: 'Prediction vs. Actual Comparison' }, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/comparison');

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Monitoring and Analytics sections' })).getByRole('link', { name: 'Analytics' }));
    expect(
      await screen.findByRole('heading', { name: 'Accuracy & Deviation Analytics' }, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/analytics');

    // Theme toggle (dark default -> light)
    expect(document.documentElement.dataset.theme).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: /Toggle color theme/i }));
    expect(document.documentElement.dataset.theme).toBe('light');

    vi.restoreAllMocks();
  }, 25000);
});

describe('Reusable UI primitives & Real Backend Connection Indicator', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  it('renders StatCard, DataTable, and ConfirmDialog interactions', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <div>
        <StatCard label="Total Capacity" value="12.5" unit="MW" subtext="3 plants" />
        <DataTable
          columns={[
            { key: 'plant_id', label: 'Plant ID', mono: true },
            { key: 'capacity', label: 'Capacity', align: 'right', numeric: true },
          ]}
          rows={[{ id: 1, plant_id: 'TEJAS001', capacity: '5.0 MW' }]}
        />
        <ConfirmDialog
          open
          title="Delete Plant?"
          description="Cascades to forecasts, readings, and alerts."
          confirmLabel="Delete"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </div>
    );

    expect(screen.getByText('Total Capacity')).toBeInTheDocument();
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getByText('TEJAS001')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('displays Connecting..., Backend Connected without duplicate /health calls, Backend Disconnected with Retry, and Authentication Required', async () => {
    clearApiCache();
    let resolveHealth;
    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveHealth = resolve;
        })
    );

    const view = render(
      <StrictMode>
        <SettingsProvider>
          <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <CommandNav />
          </MemoryRouter>
        </SettingsProvider>
      </StrictMode>
    );

    expect(screen.getByText('Connecting...')).toBeInTheDocument();
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));

    resolveHealth({ data: FIXTURE_HEALTH });
    expect(await screen.findByText('Backend Connected')).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Popover shows honest database status & last checked time
    fireEvent.click(screen.getByRole('button', { name: /Backend status:/i }));
    const detailsDialog = await screen.findByRole('dialog', {
      name: 'Backend connection status details',
    });
    expect(within(detailsDialog).getByText('Database Connected')).toBeInTheDocument();
    expect(
      within(detailsDialog).getByText(
        (_, element) =>
          element?.tagName === 'P' &&
          /The public \/health check confirms API server reachability\. Data operations independently verify authentication and database queries\./i.test(
            element.textContent || ''
          )
      )
    ).toBeInTheDocument();

    // Protected 401 updates indicator to Authentication Required, then clears on success
    reportProtectedAuthError();
    expect(
      await screen.findByRole('button', { name: /Backend status: Authentication Required/i })
    ).toBeInTheDocument();
    expect(within(detailsDialog).getByText('Authentication Required')).toBeInTheDocument();

    reportProtectedAuthSuccess();
    expect(
      await screen.findByRole('button', { name: /Backend status: Backend Connected/i })
    ).toBeInTheDocument();
    expect(within(detailsDialog).getByText('Backend Connected')).toBeInTheDocument();

    view.unmount();

    // Real /health failure displays Backend Disconnected and Retry button recovers
    clearApiCache();
    getSpy
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        data: { ...FIXTURE_HEALTH, database: { connected: false, message: 'DB unreachable' } },
      });

    render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <CommandNav />
        </MemoryRouter>
      </SettingsProvider>
    );

    expect(await screen.findByText('Backend Disconnected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry backend connection/i }));
    expect(await screen.findByText('Backend Connected')).toBeInTheDocument();

    // When /health returns database.connected: false, popover never falsely displays Database Connected
    fireEvent.click(screen.getByRole('button', { name: /Backend status:/i }));
    const degradedDialog = await screen.findByRole('dialog', {
      name: 'Backend connection status details',
    });
    expect(within(degradedDialog).getByText('Database Disconnected')).toBeInTheDocument();
    expect(within(degradedDialog).queryByText('Database Connected')).not.toBeInTheDocument();
  });
});
