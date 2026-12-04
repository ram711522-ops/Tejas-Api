import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fitBoundsSpy = vi.fn();
const setViewSpy = vi.fn();

vi.mock('leaflet/dist/leaflet.css', () => ({}));
vi.mock('leaflet', () => ({
  default: {
    geoJSON: vi.fn(() => ({
      getBounds: () => ({ isValid: () => true }),
    })),
    latLngBounds: vi.fn(() => ({ isValid: () => true })),
    divIcon: vi.fn((options = {}) => ({ ...options, type: 'divIcon' })),
    icon: vi.fn((options = {}) => ({ ...options, type: 'icon' })),
  },
}));

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }) => <div data-testid="leaflet-map">{children}</div>,
  TileLayer: ({ attribution }) => <div data-testid="tile-layer" data-attribution={attribution} />,
  GeoJSON: ({ data }) => (
    <div data-testid="geojson-boundary" data-geometry-type={data?.type || 'none'} />
  ),
  CircleMarker: ({ center, eventHandlers, children }) => (
    <div data-testid="map-marker-wrap">
      <button
        type="button"
        data-testid="map-marker"
        data-lat={center?.[0]}
        data-lon={center?.[1]}
        onClick={() => eventHandlers?.click?.()}
      >
        Marker {center?.[0]}, {center?.[1]}
      </button>
      {children}
    </div>
  ),
  Tooltip: ({ children }) => <span>{children}</span>,
  Popup: ({ children }) => <div>{children}</div>,
  Marker: ({ position, eventHandlers, children }) => (
    <div data-testid="leaflet-marker" data-lat={position?.[0]} data-lon={position?.[1]} onClick={() => eventHandlers?.click?.()}>
      {children}
    </div>
  ),
  useMapEvents: vi.fn(() => null),
  useMap: () => ({
    fitBounds: fitBoundsSpy,
    setView: setViewSpy,
  }),
}));

import { clearApiCache } from '../api/cache';
import * as alertsApi from '../api/alertsApi';
import * as deviationsApi from '../api/deviationsApi';
import * as forecastsApi from '../api/forecastsApi';
import * as plantsApi from '../api/plantsApi';
import * as readingsApi from '../api/readingsApi';
import * as suitabilityApi from '../api/suitabilityApi';
import * as systemApi from '../api/systemApi';
import * as weatherApi from '../api/weatherApi';
import { CommandNav } from '../components/layout/CommandNav';
import { CommandPalette } from '../components/layout/CommandPalette';
import { ToastContainer } from '../components/feedback/ToastContainer';
import { SettingsProvider } from '../context/SettingsContext';
import { ToastProvider } from '../context/ToastContext';
import { PlantsPage } from '../pages/PlantsPage';
import { SiteSuitabilityPage } from '../pages/SiteSuitabilityPage';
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

const REGIONS_FIXTURE = {
  country: 'India',
  states: ['Rajasthan', 'Telangana'],
  districts_by_state: {
    Rajasthan: ['Bikaner', 'Jaisalmer', 'Jodhpur'],
    Telangana: ['Hyderabad', 'Mahabubnagar', 'Medchal Malkajgiri', 'Nalgonda'],
  },
};

const ANALYSIS_FIXTURE = {
  state: 'Telangana',
  district: 'Mahabubnagar',
  desired_capacity_mw: 25,
  district_center: { latitude: 16.7488, longitude: 78.0035 },
  district_bbox: [16.55, 16.95, 77.8, 78.2],
  boundary_geojson: {
    type: 'Polygon',
    coordinates: [
      [
        [77.8, 16.55],
        [78.2, 16.55],
        [78.2, 16.95],
        [77.8, 16.95],
        [77.8, 16.55],
      ],
    ],
  },
  boundary_source: 'OpenStreetMap Nominatim (Fallback — NWIC/GSI district dataset unavailable)',
  boundary_is_fallback: true,
  ranking_reliability: 'limited_confidence',
  overall_data_completeness_percent: 85.0,
  preliminary_screening_disclaimer:
    'PRELIMINARY DISTRICT-LEVEL SCREENING ONLY: Sample points represent broad geographical zones.',
  candidates: [
    {
      rank: 1,
      candidate_id: 'ZONE-01',
      name: 'Indicative Zone — Central Zone (Mahabubnagar)',
      sector_label: 'Central Zone',
      is_indicative_screening_zone: true,
      latitude: 16.75,
      longitude: 78.0,
      overall_score: 84.2,
      data_completeness_percent: 85.0,
      ranking_confidence: 'limited_confidence',
      solar_potential: {
        ghi_kwh_m2_day: 5.42,
        ghi_nasa_power_kwh_m2_day: 5.51,
        ghi_validation_diff_pct: 1.7,
        direct_radiation_kwh_m2_day: 5.1,
        diffuse_radiation_kwh_m2_day: 1.85,
        pvout_kwh_kwp_year: 1732.5,
        estimated_annual_generation_mwh: 43312.5,
        sunshine_duration_hours_day: 8.4,
        average_temperature_c: 26.8,
        cloud_cover_percent: 32.0,
        annual_rainfall_mm: 680.5,
        monsoon_rainfall_share_percent: 72.0,
        seasonal_pattern_summary: 'Pre-monsoon (Mar–May) GHI avg 6.20 kWh/m²/day',
        historical_dataset: 'ECMWF ERA5 Reanalysis (via Open-Meteo Historical Archive)',
        historical_period: '2005-01-01 to 2024-12-31 (20 years)',
        historical_period_start: '2005-01-01',
        historical_period_end: '2024-12-31',
        historical_spatial_resolution: '0.25 deg x 0.25 deg (~28 km)',
        metric_availability: { ghi_kwh_m2_day: 'verified' },
      },
      pv_assumptions: {
        reference_capacity_kwp: 1.0,
        target_capacity_mw: 25.0,
        panel_technology: 'crystSi',
        mounting_type: 'free-standing',
        orientation_mode: 'optimalangles=1 (site-optimal fixed tilt & azimuth)',
        optimal_tilt_deg: 16.0,
        optimal_azimuth_deg: 0.0,
        system_losses_percent: 14.0,
        radiation_database: 'PVGIS-SARAH3',
        meteo_database: 'ERA5',
        climatology_years: '2005-2023',
        pv_source: 'EU JRC PVGIS v5.3 (PVcalc)',
        is_modelled_estimate: true,
        estimate_note: 'Modelled estimate based on PVGIS multi-year solar radiation; not a guaranteed output.',
      },
      terrain: {
        elevation_m: 485.0,
        slope_percent: 1.4,
        terrain_source: 'Open-Meteo Elevation API (Copernicus 90m DEM)',
      },
      infrastructure: {
        nearest_substation_km: null,
        nearest_power_line_km: null,
        nearest_road_km: null,
        land_cover_summary: 'Unknown (OpenStreetMap land-use/land-cover data unavailable)',
        land_cover_status: 'unavailable',
        infrastructure_status: 'unavailable',
        source_note: 'OSM Overpass unavailable or unmapped; excluded from scoring.',
      },
      criteria_breakdown: [],
      strengths: ['Strong modelled PV yield (1,733 kWh/kWp/yr via PVGIS)'],
      weaknesses: ['Provisional score only (limited confidence)'],
      construction_challenges: ['Parcel-level land use and flood risk are unknown'],
      recommended_next_steps: ['Verify parcel ownership and DISCOM substation bay capacity.'],
    },
    {
      rank: null,
      candidate_id: 'ZONE-02',
      name: 'Indicative Zone — Northern Sector (Mahabubnagar)',
      sector_label: 'Northern Sector',
      is_indicative_screening_zone: true,
      latitude: 16.89,
      longitude: 78.02,
      overall_score: null,
      data_completeness_percent: 35.0,
      ranking_confidence: 'insufficient_evidence',
      solar_potential: {
        ghi_kwh_m2_day: null,
        ghi_nasa_power_kwh_m2_day: null,
        ghi_validation_diff_pct: null,
        direct_radiation_kwh_m2_day: null,
        diffuse_radiation_kwh_m2_day: null,
        pvout_kwh_kwp_year: null,
        estimated_annual_generation_mwh: null,
        sunshine_duration_hours_day: null,
        average_temperature_c: 27.1,
        cloud_cover_percent: null,
        annual_rainfall_mm: null,
        monsoon_rainfall_share_percent: null,
        seasonal_pattern_summary: 'Seasonal pattern unavailable.',
        historical_dataset: 'ECMWF ERA5 Reanalysis (via Open-Meteo Historical Archive)',
        historical_period: '2005-01-01 to 2024-12-31 (20 years)',
        historical_period_start: '2005-01-01',
        historical_period_end: '2024-12-31',
        historical_spatial_resolution: '0.25 deg x 0.25 deg (~28 km)',
        metric_availability: { ghi_kwh_m2_day: 'unavailable' },
      },
      pv_assumptions: {
        reference_capacity_kwp: 1.0,
        target_capacity_mw: 25.0,
        panel_technology: 'crystSi',
        mounting_type: 'free-standing',
        orientation_mode: 'optimalangles=1',
        optimal_tilt_deg: null,
        optimal_azimuth_deg: null,
        system_losses_percent: 14.0,
        radiation_database: null,
        meteo_database: null,
        climatology_years: null,
        pv_source: 'EU JRC PVGIS v5.3 (PVcalc)',
        is_modelled_estimate: true,
        estimate_note: 'Modelled estimate based on PVGIS multi-year solar radiation; not a guaranteed output.',
      },
      terrain: {
        elevation_m: 510.0,
        slope_percent: 2.8,
        terrain_source: 'Open-Meteo Elevation API (Copernicus 90m DEM)',
      },
      infrastructure: {
        nearest_substation_km: null,
        nearest_power_line_km: null,
        nearest_road_km: null,
        land_cover_summary: 'Unknown',
        land_cover_status: 'unavailable',
        infrastructure_status: 'unavailable',
        source_note: 'Unavailable',
      },
      criteria_breakdown: [],
      strengths: ['Preliminary terrain inspected'],
      weaknesses: ['Available evidence is insufficient to compute a suitability score'],
      construction_challenges: ['Solar yield and infrastructure verification needed'],
      recommended_next_steps: ['Obtain ground solar measurements and utility bay study.'],
    },
  ],
  scoring_methodology: {
    provisional: true,
    provisional_notice: 'Provisional weights.',
    minimum_data_completeness_for_reliable_ranking_pct: 65.0,
    missing_data_policy: 'Excluded from denominator.',
    correlated_solar_handling: 'PVOUT primary only.',
    criteria: [],
  },
  data_sources_used: [
    {
      name: 'OpenStreetMap Nominatim',
      role: 'Boundary fallback',
      status: 'verified',
      period_or_version: 'Administrative boundaries',
      spatial_resolution: 'District polygon',
      attribution: '© OpenStreetMap',
    },
    {
      name: 'ECMWF ERA5 Reanalysis (via Open-Meteo Historical Archive)',
      role: 'Primary 20-year climate',
      status: 'verified',
      period_or_version: '2005-01-01 to 2024-12-31 (20 years)',
      spatial_resolution: '0.25 deg x 0.25 deg (~28 km)',
      attribution: 'ECMWF ERA5',
    },
    {
      name: 'OpenStreetMap Overpass API',
      role: 'Optional infra & land cover',
      status: 'unavailable',
      period_or_version: 'Live OSM query',
      spatial_resolution: 'Vector radius',
      attribution: '© OpenStreetMap',
    },
  ],
  warnings: ['OSM Overpass infrastructure/land-cover data unavailable or unmapped; excluded from scoring.'],
};

function renderSuitabilityPage() {
  return render(
    <SettingsProvider>
      <ToastProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <SiteSuitabilityPage />
          <ToastContainer />
        </MemoryRouter>
      </ToastProvider>
    </SettingsProvider>
  );
}

describe('Phase 3 — Solar Site Suitability & Recommendations', () => {
  beforeEach(() => {
    clearApiCache();
    vi.restoreAllMocks();
    fitBoundsSpy.mockClear();
    setViewSpy.mockClear();
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('populates state/district dropdowns and runs analysis strictly on button click', async () => {
    vi.spyOn(suitabilityApi, 'getSuitabilityRegions').mockResolvedValue(REGIONS_FIXTURE);
    const analyzeSpy = vi
      .spyOn(suitabilityApi, 'analyzeSiteSuitability')
      .mockResolvedValue(ANALYSIS_FIXTURE);

    renderSuitabilityPage();

    const stateSelect = await screen.findByLabelText('State');
    const districtSelect = screen.getByLabelText('District');

    expect(stateSelect).toHaveValue('Telangana');
    expect(districtSelect).toHaveValue('Hyderabad');

    // Switching state dynamically updates districts WITHOUT triggering analyze
    fireEvent.change(stateSelect, { target: { value: 'Rajasthan' } });
    expect(within(districtSelect).getByRole('option', { name: 'Jaisalmer' })).toBeInTheDocument();
    expect(analyzeSpy).not.toHaveBeenCalled();

    fireEvent.change(stateSelect, { target: { value: 'Telangana' } });
    fireEvent.change(districtSelect, { target: { value: 'Mahabubnagar' } });
    fireEvent.change(screen.getByLabelText(/Desired plant capacity/i), {
      target: { value: '25' },
    });
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(screen.getByText('No district analysis run yet')).toBeInTheDocument();

    // Only clicking Analyse Solar Potential executes POST /site-suitability/analyze
    fireEvent.click(screen.getByRole('button', { name: /Analyse Solar Potential/i }));

    await waitFor(() =>
      expect(analyzeSpy).toHaveBeenCalledWith(
        { state: 'Telangana', district: 'Mahabubnagar', desired_capacity_mw: 25 },
        expect.any(AbortSignal)
      )
    );

    expect(
      await screen.findByText('Analysis Overview — Mahabubnagar, Telangana')
    ).toBeInTheDocument();
  });

  it('renders ranked candidates, limited-confidence disclaimer, map marker selection, and missing-data labels', async () => {
    vi.spyOn(suitabilityApi, 'getSuitabilityRegions').mockResolvedValue(REGIONS_FIXTURE);
    vi.spyOn(suitabilityApi, 'analyzeSiteSuitability').mockResolvedValue(ANALYSIS_FIXTURE);

    renderSuitabilityPage();

    fireEvent.change(await screen.findByLabelText('District'), {
      target: { value: 'Mahabubnagar' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Analyse Solar Potential/i }));

    // Limited confidence & required screening disclaimer & completeness explanation
    const disclaimer = await screen.findByLabelText('Reliability and screening disclaimer');
    expect(
      within(disclaimer).getByText('LIMITED CONFIDENCE (PROVISIONAL)')
    ).toBeInTheDocument();
    expect(
      within(disclaimer).getByText(
        /This is preliminary geographical screening, not confirmation of a suitable construction site/i
      )
    ).toBeInTheDocument();

    const overview = screen.getByLabelText('Analysis overview');
    expect(
      within(overview).getByText(
        /Measures availability of the evaluated external datasets, NOT the probability that land is suitable for construction/i
      )
    ).toBeInTheDocument();
    expect(within(overview).getByText('2005-01-01 to 2024-12-31 (20 years)')).toBeInTheDocument();

    // GeoJSON boundary + fitBounds + candidate markers rendered
    expect(screen.getByTestId('geojson-boundary')).toHaveAttribute('data-geometry-type', 'Polygon');
    expect(fitBoundsSpy).toHaveBeenCalled();
    const markers = screen.getAllByTestId('map-marker');
    expect(markers).toHaveLength(2);

    // Candidate comparison table includes ranked & missing-data candidate
    const comparison = screen.getByLabelText('Candidate comparison');
    expect(within(comparison).getByText('#1')).toBeInTheDocument();
    expect(within(comparison).getByText('84.2 / 100')).toBeInTheDocument();
    expect(within(comparison).getByText(/43,?312\.5 MWh\/yr/)).toBeInTheDocument();
    expect(within(comparison).getAllByText('Data unavailable').length).toBeGreaterThanOrEqual(4);

    // Initially Zone-01 is selected in detail panel
    const detailPanel = screen.getByLabelText('Candidate detail assessment');
    expect(
      within(detailPanel).getByRole('heading', {
        name: 'Indicative Zone — Central Zone (Mahabubnagar)',
      })
    ).toBeInTheDocument();

    // Clicking the 2nd map marker synchronises and updates the detail panel to Zone-02
    fireEvent.click(markers[1]);
    expect(
      within(detailPanel).getByRole('heading', {
        name: 'Indicative Zone — Northern Sector (Mahabubnagar)',
      })
    ).toBeInTheDocument();
    expect(within(detailPanel).getByText('Score: Data unavailable')).toBeInTheDocument();
    expect(within(detailPanel).getAllByText('Data unavailable').length).toBeGreaterThanOrEqual(3);

    // Map zoom actions: Zoom to Selected & Fit District
    fireEvent.click(screen.getByRole('button', { name: /Zoom to Selected/i }));
    expect(setViewSpy).toHaveBeenCalledWith([16.89, 78.02], 12, { animate: true });
    const fitsBefore = fitBoundsSpy.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Fit District/i }));
    expect(fitBoundsSpy.mock.calls.length).toBeGreaterThan(fitsBefore);
  });

  it('handles regions & analysis API errors cleanly with working Retry actions', async () => {
    const regionsSpy = vi
      .spyOn(suitabilityApi, 'getSuitabilityRegions')
      .mockRejectedValueOnce({ status: 503, message: 'Regions endpoint unavailable' })
      .mockResolvedValueOnce(REGIONS_FIXTURE);

    const analyzeSpy = vi
      .spyOn(suitabilityApi, 'analyzeSiteSuitability')
      .mockRejectedValueOnce({ status: 502, message: 'Boundary service returned 502' })
      .mockResolvedValueOnce(ANALYSIS_FIXTURE);

    renderSuitabilityPage();

    expect(await screen.findByText(/Failed to load region catalog/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(regionsSpy).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByRole('button', { name: /Analyse Solar Potential/i }));
    expect(await screen.findByText(/Site suitability analysis failed/i)).toBeInTheDocument();
    expect(screen.getByText(/Boundary service returned 502/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText('Analysis Overview — Mahabubnagar, Telangana')
    ).toBeInTheDocument();
  });

  it('clears stale results when changing selection or on failure and keeps Retry & capacity consistent', async () => {
    const hyderabadAnalysis = {
      ...ANALYSIS_FIXTURE,
      state: 'Telangana',
      district: 'Hyderabad',
      desired_capacity_mw: 35,
      candidates: [
        {
          ...ANALYSIS_FIXTURE.candidates[0],
          name: 'Indicative Zone — Central Zone (Hyderabad)',
        },
      ],
    };
    const medchalAnalysis = {
      ...ANALYSIS_FIXTURE,
      state: 'Telangana',
      district: 'Medchal Malkajgiri',
      desired_capacity_mw: 9,
      candidates: [
        {
          ...ANALYSIS_FIXTURE.candidates[0],
          name: 'Indicative Zone — Central Zone (Medchal Malkajgiri)',
        },
      ],
    };

    vi.spyOn(suitabilityApi, 'getSuitabilityRegions').mockResolvedValue(REGIONS_FIXTURE);
    const analyzeSpy = vi
      .spyOn(suitabilityApi, 'analyzeSiteSuitability')
      .mockResolvedValueOnce(hyderabadAnalysis)
      .mockRejectedValueOnce({
        status: 404,
        message: 'Could not find geographic boundaries for Medchal Malkajgiri, Telangana.',
      })
      .mockResolvedValueOnce(medchalAnalysis);

    renderSuitabilityPage();

    // 1. Run Hyderabad 35 MW successfully
    fireEvent.change(await screen.findByLabelText(/Desired plant capacity/i), {
      target: { value: '35' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Analyse Solar Potential/i }));
    expect(
      await screen.findByText('Analysis Overview — Hyderabad, Telangana')
    ).toBeInTheDocument();
    expect(screen.getByText('Target Plant Capacity: 35 MW')).toBeInTheDocument();

    // 2. Change to Medchal Malkajgiri 9 MW -> main Hyderabad results must clear; previous card clearly distinguished
    fireEvent.change(screen.getByLabelText('District'), {
      target: { value: 'Medchal Malkajgiri' },
    });
    fireEvent.change(screen.getByLabelText(/Desired plant capacity/i), {
      target: { value: '9' },
    });
    expect(screen.queryByText('Analysis Overview — Hyderabad, Telangana')).not.toBeInTheDocument();
    const prevCardAfterSwitch = screen.getByLabelText('Previous successful analysis');
    expect(
      within(prevCardAfterSwitch).getByText(/Hyderabad, Telangana • 35 MW/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText('Ready to analyse Medchal Malkajgiri, Telangana')
    ).toBeInTheDocument();

    // 3. Click Analyse -> fails with 404 -> main Hyderabad results stay cleared, error shown for Medchal Malkajgiri
    fireEvent.click(screen.getByRole('button', { name: /Analyse Solar Potential/i }));
    expect(
      await screen.findByText(/Site suitability analysis failed for Medchal Malkajgiri, Telangana/i)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Analysis overview')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Candidate comparison')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Previous successful analysis')).toBeInTheDocument();

    // 4. Retry succeeds -> replaces error and previous banner with Medchal Malkajgiri 9 MW
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(3));
    expect(
      await screen.findByText('Analysis Overview — Medchal Malkajgiri, Telangana')
    ).toBeInTheDocument();
    expect(screen.getByText('Target Plant Capacity: 9 MW')).toBeInTheDocument();
    expect(screen.queryByLabelText('Previous successful analysis')).not.toBeInTheDocument();
  });

  it('exposes Site Suitability across the 6-module nav, Solar Plants, and Command Palette without Settings in primary nav', async () => {
    vi.spyOn(systemApi, 'getSystemHealth').mockResolvedValue(FIXTURE_HEALTH);
    vi.spyOn(plantsApi, 'listPlants').mockResolvedValue(FIXTURE_PLANTS);
    vi.spyOn(forecastsApi, 'fetchAllForecastsInRange').mockResolvedValue(FIXTURE_FORECASTS);
    vi.spyOn(readingsApi, 'fetchAllReadingsInRange').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(readingsApi, 'listReadings').mockResolvedValue(FIXTURE_READINGS);
    vi.spyOn(alertsApi, 'listAlerts').mockResolvedValue(FIXTURE_ALERTS);
    vi.spyOn(weatherApi, 'getPlantWeather').mockImplementation((id) =>
      Promise.resolve(FIXTURE_WEATHER_BY_PLANT[id])
    );
    vi.spyOn(deviationsApi, 'previewComparison').mockResolvedValue(FIXTURE_COMPARE);

    // Primary nav contains strictly 6 modules (including Site Suitability, excluding Settings)
    const navView = render(
      <SettingsProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <CommandNav />
        </MemoryRouter>
      </SettingsProvider>
    );
    const primaryNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    expect(within(primaryNav).getAllByRole('link')).toHaveLength(6);
    expect(within(primaryNav).getByRole('link', { name: /Site Suitability/i })).toHaveAttribute(
      'href',
      '/site-suitability'
    );
    expect(within(primaryNav).queryByRole('link', { name: /Settings/i })).not.toBeInTheDocument();
    navView.unmount();

    // Solar Plants page provides Site Recommendations button -> /site-suitability
    const plantsView = render(
      <SettingsProvider>
        <ToastProvider>
          <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <PlantsPage />
            <ToastContainer />
          </MemoryRouter>
        </ToastProvider>
      </SettingsProvider>
    );
    const plantsBtn = await screen.findByRole('link', { name: /Site Recommendations/i });
    expect(plantsBtn).toHaveAttribute('href', '/site-suitability');
    plantsView.unmount();

    // Command Palette includes Solar Site Suitability & Recommendations
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <CommandPalette open onClose={vi.fn()} />
      </MemoryRouter>
    );
    expect(await screen.findByText('Solar Site Suitability & Recommendations')).toBeInTheDocument();
  });
});
