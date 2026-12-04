import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearApiCache } from '../api/cache';
import { apiClient } from '../api/client';
import * as systemApi from '../api/systemApi';
import { App } from '../app/App';
import { SettingsProvider } from '../context/SettingsContext';
import { FIXTURE_HEALTH } from './fixtures/dashboardFixtures';
import { OverviewDashboardPage } from '../pages/OverviewDashboardPage';
import {
  PLANT_STATUS,
  buildPlantComparisonSeries,
  buildPlantOperationalActivity,
  computeCapacityUtilizationPercent,
  derivePlantAttention,
  derivePlantStatus,
  deriveRecommendedActions,
  integrateTodayEnergyKwh,
  selectDefaultOperationalPlantId,
} from '../utils/dashboardSelectors';

// Recharts ResponsiveContainer uses ResizeObserver
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('Operations Centre selectors & calculations', () => {
  it('selects the plant with the most recent reading by default and falls back cleanly when no readings exist', () => {
    const plants = [
      { plant_id: 'TEJAS001', plant_name: 'Plant One' },
      { plant_id: 'TEJAS002', plant_name: 'Plant Two' },
      { plant_id: 'TEJAS003', plant_name: 'Plant Three' },
    ];

    expect(selectDefaultOperationalPlantId(plants, [])).toBe('TEJAS001');
    expect(
      selectDefaultOperationalPlantId(plants, [
        { plant_id: 'TEJAS001', timestamp: '2026-11-29T08:00:00Z' },
        { plant_id: 'TEJAS003', timestamp: '2026-11-30T10:30:00Z' },
        { plant_id: 'TEJAS002', timestamp: '2026-11-30T09:15:00Z' },
      ])
    ).toBe('TEJAS003');
    // Ignores readings belonging to unregistered plants
    expect(
      selectDefaultOperationalPlantId(plants, [
        { plant_id: 'UNKNOWN', timestamp: '2026-12-01T10:00:00Z' },
      ])
    ).toBe('TEJAS001');
  });

  it('calculates Capacity Utilization (%) from latest actual power and installed capacity without inventing values', () => {
    const plant = { plant_id: 'P1', installed_capacity_mw: 5 };
    expect(computeCapacityUtilizationPercent(plant, { actual_power_kw: 3000 })).toBe(60);
    expect(computeCapacityUtilizationPercent(plant, { actual_power_kw: 0 })).toBe(0);
    expect(computeCapacityUtilizationPercent(plant, null)).toBeNull();
    expect(computeCapacityUtilizationPercent({ plant_id: 'P1', installed_capacity_mw: 0 }, { actual_power_kw: 1000 })).toBeNull();
  });

  it('integrates today readings into kWh using trapezoidal integration and refuses to fabricate kWh from a single sample', () => {
    const baseDay = new Date(2026, 11, 5, 14, 0, 0);
    const t0 = new Date(2026, 11, 5, 9, 0, 0).toISOString();
    const t1 = new Date(2026, 11, 5, 10, 0, 0).toISOString();
    const t2 = new Date(2026, 11, 5, 10, 30, 0).toISOString();

    const empty = integrateTodayEnergyKwh([], baseDay);
    expect(empty.energyKwh).toBeNull();
    expect(empty.canIntegrateEnergy).toBe(false);
    expect(empty.reason).toBe('No readings available today.');

    const single = integrateTodayEnergyKwh([{ id: 1, timestamp: t0, actual_power_kw: 3000 }], baseDay);
    expect(single.energyKwh).toBeNull();
    expect(single.canIntegrateEnergy).toBe(false);

    // 09:00 (2000 kW) -> 10:00 (4000 kW) = 3000 kWh; 10:00 -> 10:30 (2000 kW) = 1500 kWh => 4500 kWh
    const multi = integrateTodayEnergyKwh(
      [
        { id: 1, timestamp: t0, actual_power_kw: 2000, irradiation: 0.5, source: 'meter' },
        { id: 2, timestamp: t1, actual_power_kw: 4000, irradiation: 0.8, source: 'meter' },
        { id: 3, timestamp: t2, actual_power_kw: 2000, irradiation: 0.6, source: 'meter' },
      ],
      baseDay
    );
    expect(multi.canIntegrateEnergy).toBe(true);
    expect(multi.energyKwh).toBe(4500);
    expect(multi.integratedHours).toBe(1.5);
  });

  it('prioritizes Plant Attention banners in exact operational order', () => {
    const plant = { plant_id: 'P1', plant_name: 'Medak Solar', installed_capacity_mw: 5 };
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const freshReading = { actual_power_kw: 3100, timestamp: '2026-11-30T10:00:00Z' };
    const staleReading = { actual_power_kw: 1850, timestamp: '2026-11-28T06:00:00Z' };
    const activeAlert = {
      id: 10,
      plant_id: 'P1',
      severity: 'high',
      status: 'open',
      message: 'Severe underperformance',
      triggered_at: '2026-11-30T11:00:00Z',
    };
    const resolvedAlert = { ...activeAlert, id: 11, status: 'resolved' };
    const savedForecast = [{ id: 1, plant_id: 'P1', forecast_timestamp: '2026-11-30T10:00:00Z', predicted_power_kw: 3200 }];

    // 1. Confirmed offline outranks everything
    const offlineStatus = derivePlantStatus(plant, freshReading, [activeAlert], {
      nowMs,
      connectivityCheck: { checked: true, connected: false, reason: 'Inverter gateway ping timeout' },
    });
    expect(derivePlantAttention({ plant, latestReading: freshReading, plantStatus: offlineStatus, alerts: [activeAlert], forecasts: savedForecast }).priority).toBe('telemetry_offline');

    // 2. Active alerts outrank stale/missing readings
    const freshStatus = derivePlantStatus(plant, freshReading, [activeAlert], { nowMs });
    expect(derivePlantAttention({ plant, latestReading: freshReading, plantStatus: freshStatus, alerts: [activeAlert], forecasts: savedForecast }).priority).toBe('active_alerts');

    // 3. No readings (when no active alerts & not confirmed offline)
    const awaitingStatus = derivePlantStatus(plant, null, [resolvedAlert], { nowMs });
    expect(derivePlantAttention({ plant, latestReading: null, plantStatus: awaitingStatus, alerts: [resolvedAlert], forecasts: savedForecast }).priority).toBe('no_readings');

    // 4. Stale readings
    const staleStatus = derivePlantStatus(plant, staleReading, [], { nowMs, freshnessThresholdHours: 24 });
    expect(derivePlantAttention({ plant, latestReading: staleReading, plantStatus: staleStatus, alerts: [], forecasts: savedForecast }).priority).toBe('stale_readings');

    // 5. Missing forecast
    const noAlertFresh = derivePlantStatus(plant, freshReading, [], { nowMs });
    expect(derivePlantAttention({ plant, latestReading: freshReading, plantStatus: noAlertFresh, alerts: [], forecasts: [] }).priority).toBe('no_forecast');

    // 6. Normal data availability
    expect(derivePlantAttention({ plant, latestReading: freshReading, plantStatus: noAlertFresh, alerts: [], forecasts: savedForecast }).priority).toBe('normal');
  });

  it('separates Actual Power and Modelled Forecast series cleanly and scopes operational activity by plant_id', () => {
    const series = buildPlantComparisonSeries(
      [{ timestamp: '2026-11-30T09:15:00Z', actual_power_kw: 3000 }],
      [
        { forecast_timestamp: '2026-11-30T09:00:00Z', predicted_power_kw: 3400 },
        { forecast_timestamp: '2026-11-30T10:00:00Z', predicted_power_kw: 3800 },
      ]
    );

    expect(series).toHaveLength(2);
    expect(series[0].actual_power_kw).toBe(3000);
    expect(series[0].predicted_power_kw).toBe(3400);
    // Missing actual telemetry at 10:00 must stay null (never fabricated)
    expect(series[1].actual_power_kw).toBeNull();
    expect(series[1].predicted_power_kw).toBe(3800);

    const events = buildPlantOperationalActivity({
      plantId: 'TEJAS001',
      readings: [
        { id: 1, plant_id: 'TEJAS001', actual_power_kw: 3000, timestamp: '2026-11-30T09:00:00Z' },
        { id: 2, plant_id: 'TEJAS002', actual_power_kw: 9000, timestamp: '2026-11-30T09:30:00Z' },
      ],
      forecasts: [
        {
          id: 3,
          plant_id: 'TEJAS001',
          predicted_power_kw: 3500,
          forecast_timestamp: '2026-11-30T10:00:00Z',
          source: 'ml_model',
          model_version: 'svr-pipeline-sklearn-1.8.0',
          created_at: '2026-11-30T08:00:00Z',
        },
      ],
      alerts: [
        { id: 4, plant_id: 'TEJAS001', severity: 'high', status: 'open', message: 'Low yield', triggered_at: '2026-11-30T09:45:00Z' },
      ],
    });

    expect(events.map((e) => e.id)).toEqual(['alert-4', 'reading-1', 'forecast-3']);
    const forecastEvent = events.find((e) => e.id === 'forecast-3');
    expect(forecastEvent.detail).toContain('Target:');
    expect(forecastEvent.detail).toContain('Modelled forecast');
    expect(forecastEvent.detail).not.toMatch(/svr|sklearn|pipeline/i);
  });

  it('builds condition-based recommended action routes pointing to working routes', () => {
    const actions = deriveRecommendedActions({
      plant: { plant_id: 'TEJAS001' },
      latestReading: null,
      plantStatus: { status: PLANT_STATUS.AWAITING_DATA },
      alerts: [{ id: 1, status: 'open', severity: 'high' }],
      forecasts: [],
    });

    expect(actions.map((a) => ({ id: a.id, to: a.to }))).toEqual([
      { id: 'review-alerts', to: '/alerts?plant_id=TEJAS001' },
      { id: 'record-reading', to: '/readings?plant_id=TEJAS001&action=record' },
      { id: 'open-forecasts', to: '/forecasts?plant_id=TEJAS001' },
      { id: 'view-plant-details', to: '/plants/TEJAS001' },
    ]);
  });
});

describe('Solar Plant Operations Centre OverviewDashboardPage', () => {
  afterEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
  });

  function renderOverview() {
    return render(
      <StrictMode>
        <SettingsProvider>
          <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <OverviewDashboardPage />
          </MemoryRouter>
        </SettingsProvider>
      </StrictMode>
    );
  }

  it('auto-selects plant with most recent reading, isolates plant data, computes utilization/kWh, and renders recommended action routes', async () => {
    clearApiCache();
    const today09 = new Date();
    today09.setHours(9, 0, 0, 0);
    const today10 = new Date();
    today10.setHours(10, 0, 0, 0);
    const today11 = new Date();
    today11.setHours(11, 0, 0, 0);

    const t0 = today09.toISOString();
    const t1 = today10.toISOString();
    const t2 = today11.toISOString();

    const plants = [
      {
        plant_id: 'TEJAS001',
        plant_name: 'Deccan Solar Park',
        plant_type: 'grid_tied',
        latitude: 17.385,
        longitude: 78.4867,
        installed_capacity_mw: 5.0,
        tilt: 15,
        azimuth: 180,
      },
      {
        plant_id: 'TEJAS002',
        // Intentional duplicate plant_name to verify uniqueness by plant_id
        plant_name: 'Deccan Solar Park',
        plant_type: 'utility_scale',
        latitude: 16.7488,
        longitude: 78.0035,
        installed_capacity_mw: 10.0,
        tilt: 14,
        azimuth: 175,
      },
    ];

    const readingsByPlant = {
      TEJAS001: [
        {
          id: 101,
          plant_id: 'TEJAS001',
          timestamp: t0,
          actual_power_kw: 2000,
          source: 'inverter',
          created_at: t0,
        },
        {
          id: 102,
          plant_id: 'TEJAS001',
          timestamp: t1,
          actual_power_kw: 4000,
          source: 'inverter',
          created_at: t1,
        },
      ],
      TEJAS002: [
        // More recent reading on TEJAS002 so smart initial selection picks TEJAS002
        {
          id: 201,
          plant_id: 'TEJAS002',
          timestamp: t2,
          actual_power_kw: 6000,
          source: 'meter',
          created_at: t2,
        },
      ],
    };

    const forecastsByPlant = {
      TEJAS001: [
        {
          id: 301,
          plant_id: 'TEJAS001',
          forecast_timestamp: t1,
          predicted_power_kw: 9999,
          model_version: 'svr-1.8',
          created_at: t1,
        },
      ],
      TEJAS002: [
        {
          id: 302,
          plant_id: 'TEJAS002',
          forecast_timestamp: t2,
          predicted_power_kw: 7777,
          model_version: 'svr-1.8',
          created_at: t2,
        },
      ],
    };

    const alertsByPlant = {
      TEJAS001: {
        value: [
          {
            id: 1,
            plant_id: 'TEJAS001',
            severity: 'high',
            status: 'open',
            message: 'TEJAS001 under-generation alert',
            triggered_at: t1,
          },
        ],
        Count: 1,
      },
      TEJAS002: {
        value: [
          {
            id: 2,
            plant_id: 'TEJAS002',
            severity: 'medium',
            status: 'open',
            message: 'TEJAS002 inverter mismatch alert',
            triggered_at: t2,
          },
        ],
        Count: 1,
      },
    };

    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation(async (url, config = {}) => {
      if (url === '/plants') return { data: plants };
      const pid = config?.params?.plant_id;
      if (url === '/readings') {
        if (!pid) return { data: [...readingsByPlant.TEJAS001, ...readingsByPlant.TEJAS002] };
        return { data: readingsByPlant[pid] || [] };
      }
      if (url === '/forecasts') return { data: forecastsByPlant[pid] || [] };
      if (url === '/alerts') {
        // Test defense-in-depth by leaking TEJAS002 alert in TEJAS001 response
        if (pid === 'TEJAS001') {
          return {
            data: {
              value: [...alertsByPlant.TEJAS001.value, ...alertsByPlant.TEJAS002.value],
              Count: 2,
            },
          };
        }
        return { data: alertsByPlant[pid] || [] };
      }
      return { data: [] };
    });

    const view = renderOverview();

    // 1. Initial visit picks TEJAS002 (newest timestamp t2) and differentiates duplicate names
    const select = await screen.findByLabelText('Select Solar Plant');
    expect(within(select).getByRole('option', { name: 'Deccan Solar Park (TEJAS001)' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Deccan Solar Park (TEJAS002)' })).toBeInTheDocument();
    expect(select).toHaveValue('TEJAS002');

    const metrics = await screen.findByLabelText('Plant Performance Metrics');
    expect(await within(metrics).findByText('6,000')).toBeInTheDocument();
    // Utilization: 6000 kW / 10000 kW = 60%
    expect(within(metrics).getByText('60')).toBeInTheDocument();
    // Single reading on TEJAS002 -> cannot invent kWh
    expect(within(metrics).getByText('Unavailable')).toBeInTheDocument();
    expect(within(metrics).getByText('DATA AVAILABLE')).toBeInTheDocument();

    const attention = screen.getByLabelText('Plant Attention');
    expect(within(attention).getByText('1 Active Alert')).toBeInTheDocument();
    expect(within(attention).getByText(/TEJAS002 inverter mismatch alert/i)).toBeInTheDocument();

    // 2. Manual switch to TEJAS001 updates specs, metrics, alerts, activity, and recommended actions strictly
    fireEvent.change(select, { target: { value: 'TEJAS001' } });
    const selectionCard = screen.getByLabelText('Plant Selection');
    expect(await within(selectionCard).findByText('TEJAS001')).toBeInTheDocument();
    expect(within(selectionCard).getByText('5 MW')).toBeInTheDocument();
    expect(within(selectionCard).getByText('Tilt 15° · Azimuth 180°')).toBeInTheDocument();

    expect(await within(metrics).findByText('4,000')).toBeInTheDocument();
    // Utilization: 4000 kW / 5000 kW = 80%
    expect(within(metrics).getByText('80')).toBeInTheDocument();
    // Trapezoidal integral 09:00 (2000) -> 10:00 (4000) = 3,000 kWh
    expect(within(metrics).getByText('3,000')).toBeInTheDocument();

    // Strict plant_id isolation filters out leaked TEJAS002 alert
    const alertsPanel = screen.getByLabelText('Plant Alerts');
    expect(await within(alertsPanel).findByText('TEJAS001 under-generation alert')).toBeInTheDocument();
    expect(within(alertsPanel).queryByText('TEJAS002 inverter mismatch alert')).not.toBeInTheDocument();

    const activityPanel = screen.getByLabelText('Recent Activity');
    expect(within(activityPanel).getByText(/Forecast saved \(9,999 kW\)/i)).toBeInTheDocument();
    expect(within(activityPanel).queryByText(/7,777/)).not.toBeInTheDocument();

    // Recommended action routes match existing routes with plant_id context
    const actionsPanel = screen.getByLabelText('Recommended Actions');
    expect(within(actionsPanel).getByRole('link', { name: /Review Alerts \(1\)/i })).toHaveAttribute(
      'href',
      '/alerts?plant_id=TEJAS001'
    );
    expect(
      within(actionsPanel).getByRole('link', { name: /Compare Forecast vs Actual/i })
    ).toHaveAttribute('href', '/comparison?plant_id=TEJAS001');
    expect(within(actionsPanel).getByRole('link', { name: /View Plant Details/i })).toHaveAttribute(
      'href',
      '/plants/TEJAS001'
    );

    // 3. Refresh preserves manual plant selection TEJAS001
    const callsBefore = getSpy.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));
    await waitFor(() => expect(getSpy.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(screen.getByLabelText('Select Solar Plant')).toHaveValue('TEJAS001');
    expect(view.container.querySelectorAll('[aria-busy="true"], .skeleton')).toHaveLength(0);
  });

  it('preserves manual plant selection across route navigation to /plants and back to Overview', async () => {
    clearApiCache();
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    const plants = [
      { plant_id: 'TEJAS001', plant_name: 'Plant Alpha', plant_type: 'grid_tied', latitude: 14.6, longitude: 77.6, installed_capacity_mw: 5 },
      { plant_id: 'TEJAS002', plant_name: 'Plant Beta', plant_type: 'utility_scale', latitude: 17.3, longitude: 78.4, installed_capacity_mw: 8 },
    ];
    vi.spyOn(apiClient, 'get').mockImplementation(async (url, config = {}) => {
      if (url === '/plants') return { data: plants };
      if (url === '/readings') {
        return {
          data: [
            { id: 1, plant_id: 'TEJAS001', actual_power_kw: 2500, timestamp: '2026-11-30T11:00:00Z' },
          ].filter((r) => !config?.params?.plant_id || r.plant_id === config.params.plant_id),
        };
      }
      return { data: [] };
    });

    window.history.pushState({}, '', '/');
    render(<App />);

    const select = await screen.findByLabelText('Select Solar Plant');
    expect(select).toHaveValue('TEJAS001');

    // User manually selects TEJAS002
    fireEvent.change(select, { target: { value: 'TEJAS002' } });
    expect(select).toHaveValue('TEJAS002');

    // Navigate away to Solar Plants page and back to Overview
    fireEvent.click(screen.getAllByRole('link', { name: /Solar Plants/i })[0]);
    expect(await screen.findByText(/Add Plant/i)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('link', { name: /Overview/i })[0]);
    expect(await screen.findByLabelText('Select Solar Plant')).toHaveValue('TEJAS002');
  });

  it('handles zero telemetry cleanly without empty chart boxes or stuck skeletons and survives partial API failures', async () => {
    clearApiCache();
    vi.spyOn(apiClient, 'get').mockImplementation(async (url) => {
      if (url === '/plants') {
        return {
          data: [
            {
              plant_id: 'TEJAS001',
              plant_name: 'Anantapur Solar Park',
              plant_type: 'grid_tied',
              latitude: 14.6819,
              longitude: 77.6006,
              installed_capacity_mw: 10,
            },
          ],
        };
      }
      if (url === '/alerts') {
        return Promise.reject(new Error('Alerts timeout'));
      }
      return { data: [] };
    });

    const view = renderOverview();

    const attention = await screen.findByLabelText('Plant Attention');
    expect(within(attention).getByText('Telemetry Missing')).toBeInTheDocument();
    expect(
      within(attention).getByText(/Physical offline state cannot be inferred from missing readings/i)
    ).toBeInTheDocument();
    expect(within(attention).getByText('Alerts endpoint unreachable')).toBeInTheDocument();

    // Helpful chart empty state replaces blank chart container
    expect(
      screen.getByText(/No telemetry readings or saved forecasts yet for Anantapur Solar Park/i)
    ).toBeInTheDocument();

    // Active Alerts gracefully degraded while Record Actual Reading action remains available
    const metrics = screen.getByLabelText('Plant Performance Metrics');
    expect(within(metrics).getByText('AWAITING DATA')).toBeInTheDocument();
    expect(within(metrics).getByText('No Reading')).toBeInTheDocument();
    expect(within(metrics).getByText('Alerts service unreachable.')).toBeInTheDocument();

    const actionsPanel = screen.getByLabelText('Recommended Actions');
    expect(within(actionsPanel).getByRole('link', { name: /Record Actual Reading/i })).toHaveAttribute(
      'href',
      '/readings?plant_id=TEJAS001&action=record'
    );
    expect(within(actionsPanel).getByRole('link', { name: /Open Forecasts/i })).toHaveAttribute(
      'href',
      '/forecasts?plant_id=TEJAS001'
    );
    expect(view.container.querySelectorAll('[aria-busy="true"], .skeleton')).toHaveLength(0);
  });

  it('shows clear backend failure & recovery states inside App shell', async () => {
    clearApiCache();
    vi.spyOn(systemApi, 'getSystemHealth')
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce(FIXTURE_HEALTH);
    let plantsAttempt = 0;
    vi.spyOn(apiClient, 'get').mockImplementation(async (url) => {
      if (url === '/plants') {
        plantsAttempt += 1;
        if (plantsAttempt === 1) {
          return Promise.reject({ status: null, message: 'Unable to reach backend' });
        }
        return {
          data: [
            {
              plant_id: 'TEJAS001',
              plant_name: 'Anantapur Solar Park',
              plant_type: 'grid_tied',
              latitude: 14.6819,
              longitude: 77.6006,
              installed_capacity_mw: 10,
            },
          ],
        };
      }
      return { data: [] };
    });

    window.history.pushState({}, '', '/');
    const view = render(<App />);

    expect(await screen.findByText('Backend Disconnected')).toBeInTheDocument();
    expect(await screen.findByText('Failed to load solar plants')).toBeInTheDocument();
    expect(view.container.querySelectorAll('[aria-busy="true"], .skeleton')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Retry backend connection/i }));
    expect(await screen.findByText('Backend Connected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Select Solar Plant')).toHaveValue('TEJAS001');
  });
});
