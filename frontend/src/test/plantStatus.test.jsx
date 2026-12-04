import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearApiCache } from '../api/cache';
import * as alertsApi from '../api/alertsApi';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as readingsApi from '../api/readingsApi';
import * as systemApi from '../api/systemApi';
import * as weatherApi from '../api/weatherApi';
import { PlantCard } from '../components/data-display/PlantCard';
import { ToastContainer } from '../components/feedback/ToastContainer';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import { OverviewDashboardPage } from '../pages/OverviewDashboardPage';
import { PlantDetailsPage } from '../pages/PlantDetailsPage';
import { PlantsPage } from '../pages/PlantsPage';
import { derivePlantStatus, PLANT_STATUS } from '../utils/dashboardSelectors';
import { formatTimestamp } from '../utils/date';
import { FIXTURE_HEALTH } from './fixtures/dashboardFixtures';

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

describe('Solar Plant telemetry data-availability status logic', () => {
  beforeEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('1. returns AWAITING DATA when no readings have ever been recorded, even for large grid-tied plants', () => {
    const gridTiedPlant = {
      plant_id: 'SOLAR-01',
      plant_name: 'Registered Grid-Tied Plant',
      plant_type: 'grid_tied',
      installed_capacity_mw: 250,
    };

    const result = derivePlantStatus(gridTiedPlant, null, [], {
      nowMs: Date.parse('2026-11-30T12:00:00Z'),
    });

    expect(result.status).toBe(PLANT_STATUS.AWAITING_DATA);
    expect(result.currentPowerKw).toBeNull();
    expect(result.latestReadingTimestamp).toBeNull();
    expect(result.isStale).toBe(false);
  });

  it('2. returns DATA AVAILABLE when a recent reading exists within the freshness threshold', () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const plant = { plant_id: 'SOLAR-02', plant_type: 'rooftop', installed_capacity_mw: 0.5 };
    const reading = {
      plant_id: 'SOLAR-02',
      timestamp: '2026-11-30T10:30:00Z', // 1.5h ago
      actual_power_kw: 310.5,
    };

    const result = derivePlantStatus(plant, reading, [], {
      nowMs,
      freshnessThresholdHours: 24,
    });

    expect(result.status).toBe(PLANT_STATUS.DATA_AVAILABLE);
    expect(result.currentPowerKw).toBe(310.5);
    expect(result.latestReadingTimestamp).toBe(reading.timestamp);
    expect(result.isStale).toBe(false);

    // Nighttime 0 kW reading within freshness threshold also indicates DATA AVAILABLE
    const zeroResult = derivePlantStatus(
      plant,
      { plant_id: 'SOLAR-02', timestamp: '2026-11-30T11:30:00Z', actual_power_kw: 0 },
      [],
      { nowMs, freshnessThresholdHours: 24 }
    );
    expect(zeroResult.status).toBe(PLANT_STATUS.DATA_AVAILABLE);
  });

  it('3. returns STALE DATA when the latest reading is older than the configurable freshness threshold', () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const plant = { plant_id: 'SOLAR-03', plant_type: 'utility_scale', installed_capacity_mw: 15 };
    const fiveHoursOld = {
      plant_id: 'SOLAR-03',
      timestamp: '2026-11-30T07:00:00Z',
      actual_power_kw: 4200,
    };

    // Within 24h default threshold -> DATA AVAILABLE
    expect(
      derivePlantStatus(plant, fiveHoursOld, [], { nowMs, freshnessThresholdHours: 24 }).status
    ).toBe(PLANT_STATUS.DATA_AVAILABLE);

    // Older than custom 4h threshold -> STALE DATA
    const staleResult = derivePlantStatus(plant, fiveHoursOld, [], {
      nowMs,
      freshnessThresholdHours: 4,
    });
    expect(staleResult.status).toBe(PLANT_STATUS.STALE_DATA);
    expect(staleResult.isStale).toBe(true);
    expect(staleResult.freshnessAgeHours).toBe(5);
    expect(staleResult.latestReadingTimestamp).toBe(fiveHoursOld.timestamp);
  });

  it('4. returns CONNECTION OFFLINE only when a confirmed telemetry connectivity check fails, ignoring capacity', () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const largePlant = {
      plant_id: 'SOLAR-04',
      plant_type: 'grid_tied',
      installed_capacity_mw: 500,
    };

    // Unchecked connectivity with no readings must NOT show CONNECTION OFFLINE
    expect(
      derivePlantStatus(largePlant, null, [], {
        nowMs,
        connectivityCheck: { checked: false, connected: false },
      }).status
    ).toBe(PLANT_STATUS.AWAITING_DATA);

    // Confirmed connectivity failure -> CONNECTION OFFLINE
    const offlineResult = derivePlantStatus(
      largePlant,
      { plant_id: 'SOLAR-04', timestamp: '2026-11-30T11:50:00Z', actual_power_kw: 1200 },
      [],
      {
        nowMs,
        connectivityCheck: {
          checked: true,
          connected: false,
          reason: 'RTU gateway ping failed during verified check',
        },
      }
    );

    expect(offlineResult.status).toBe(PLANT_STATUS.CONNECTION_OFFLINE);
    expect(offlineResult.reason).toContain('RTU gateway ping failed');
  });

  it('renders reading timestamps visibly on PlantCard for all four status states', () => {
    const ts = '2026-11-29T08:15:00Z';
    const expectedTsLabel = formatTimestamp(ts);
    const plant = {
      plant_id: 'CARD-01',
      plant_name: 'Solapur Test Array',
      plant_type: 'grid_tied',
      latitude: 17.6599,
      longitude: 75.9064,
      installed_capacity_mw: 10,
      tilt: 15,
      azimuth: 180,
    };

    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <PlantCard
          plant={plant}
          currentPowerKw={null}
          latestReadingTimestamp={null}
          status={PLANT_STATUS.AWAITING_DATA}
        />
        <PlantCard
          plant={{ ...plant, plant_id: 'CARD-02', plant_name: 'Fresh Array' }}
          currentPowerKw={5400}
          latestReadingTimestamp={ts}
          status={PLANT_STATUS.DATA_AVAILABLE}
        />
        <PlantCard
          plant={{ ...plant, plant_id: 'CARD-03', plant_name: 'Stale Array' }}
          currentPowerKw={3100}
          latestReadingTimestamp={ts}
          status={PLANT_STATUS.STALE_DATA}
        />
        <PlantCard
          plant={{ ...plant, plant_id: 'CARD-04', plant_name: 'Disconnected Array' }}
          currentPowerKw={1200}
          latestReadingTimestamp={ts}
          status={PLANT_STATUS.CONNECTION_OFFLINE}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('AWAITING DATA')).toBeInTheDocument();
    expect(screen.getByText('DATA AVAILABLE')).toBeInTheDocument();
    expect(screen.getByText('STALE DATA')).toBeInTheDocument();
    expect(screen.getByText('CONNECTION OFFLINE')).toBeInTheDocument();
    expect(screen.getByText('No readings recorded')).toBeInTheDocument();
    expect(screen.getAllByText(expectedTsLabel)).toHaveLength(3);
  });

  it('applies consistent status badges and timestamps across Solar Plants, Overview, and Plant Details', async () => {
    const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    const staleIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

    const plants = [
      {
        plant_id: 'P-FRESH',
        plant_name: 'Fresh Grid Park',
        plant_type: 'grid_tied',
        latitude: 17.38,
        longitude: 78.48,
        installed_capacity_mw: 10,
      },
      {
        plant_id: 'P-STALE',
        plant_name: 'Stale Ridge Array',
        plant_type: 'utility_scale',
        latitude: 16.75,
        longitude: 78.0,
        installed_capacity_mw: 8,
      },
      {
        plant_id: 'P-EMPTY',
        plant_name: 'Newly Registered Unit',
        plant_type: 'grid_tied',
        latitude: 18.0,
        longitude: 79.0,
        installed_capacity_mw: 50,
      },
    ];

    const readings = [
      {
        id: 1,
        plant_id: 'P-FRESH',
        timestamp: recentIso,
        ambient_temperature: 30,
        module_temperature: 45,
        irradiation: 0.78,
        actual_power_kw: 6200,
        source: 'manual',
      },
      {
        id: 2,
        plant_id: 'P-STALE',
        timestamp: staleIso,
        ambient_temperature: 29,
        module_temperature: 41,
        irradiation: 0.55,
        actual_power_kw: 3400,
        source: 'inverter',
      },
    ];

    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(plants);
    vi.spyOn(plantsApi, 'getPlant').mockResolvedValue(plants[1]);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue([]);
    vi.spyOn(forecastsApi, 'listForecasts').mockResolvedValue([]);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockImplementation(async ({ plant_id } = {}) =>
      plant_id ? readings.filter((r) => r.plant_id === plant_id) : readings
    );
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue(readings);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue([]);
    vi.spyOn(weatherApi, 'getPlantWeather').mockRejectedValue({ status: 404 });
    vi.spyOn(deviationsApi, 'previewComparison').mockRejectedValue({ status: 404 });

    // 1. Overview page (plant-specific selector updates badge & timestamp cleanly)
    const overviewView = render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <OverviewDashboardPage />
        </MemoryRouter>
      </SettingsProvider>
    );
    expect(await screen.findByText('DATA AVAILABLE')).toBeInTheDocument();
    expect(screen.getByText(formatTimestamp(recentIso))).toBeInTheDocument();

    const selector = screen.getByLabelText('Select Solar Plant');
    fireEvent.change(selector, { target: { value: 'P-STALE' } });
    expect(await screen.findByText('STALE DATA')).toBeInTheDocument();
    expect(screen.getByText(formatTimestamp(staleIso))).toBeInTheDocument();

    fireEvent.change(selector, { target: { value: 'P-EMPTY' } });
    expect(await screen.findByText('AWAITING DATA')).toBeInTheDocument();
    expect(screen.getByText('No readings recorded')).toBeInTheDocument();
    overviewView.unmount();

    // 2. Solar Plants page
    const plantsView = render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter
            initialEntries={['/plants']}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
          >
            <PlantsPage />
            <ToastContainer />
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );
    expect(await screen.findByText('Newly Registered Unit')).toBeInTheDocument();
    const freshCard = screen.getByText('Fresh Grid Park').closest('article');
    const staleCard = screen.getByText('Stale Ridge Array').closest('article');
    const awaitingCard = screen.getByText('Newly Registered Unit').closest('article');
    expect(freshCard).not.toBeNull();
    expect(staleCard).not.toBeNull();
    expect(awaitingCard).not.toBeNull();
    expect(within(freshCard).getByText('DATA AVAILABLE')).toBeInTheDocument();
    expect(within(staleCard).getByText('STALE DATA')).toBeInTheDocument();
    expect(within(awaitingCard).getByText('AWAITING DATA')).toBeInTheDocument();
    expect(within(awaitingCard).getByText('No readings recorded')).toBeInTheDocument();
    plantsView.unmount();

    // 3. Plant Details page (for P-STALE with only stale reading passed)
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue([readings[1]]);
    render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter
            initialEntries={['/plants/P-STALE']}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
          >
            <Routes>
              <Route path="/plants/:plantId" element={<PlantDetailsPage />} />
            </Routes>
            <ToastContainer />
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );

    const heading = await screen.findByRole('heading', { name: 'Stale Ridge Array' });
    expect(heading).toBeInTheDocument();
    expect(screen.getByText('STALE DATA')).toBeInTheDocument();
    const summaryRegion = screen.getByLabelText('Plant summary');
    expect(
      within(summaryRegion).getByText(new RegExp(formatTimestamp(staleIso).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    ).toBeInTheDocument();
  });
});
