import { useCallback, useEffect, useRef, useState } from 'react';
import { listAlerts } from '../api/alertsApi';
import { fetchAllForecastsInRange } from '../api/forecastsApi';
import { listPlants } from '../api/plantsApi';
import { fetchAllReadingsInRange, listReadings } from '../api/readingsApi';
import { selectDefaultOperationalPlantId } from '../utils/dashboardSelectors';

const EMPTY_SECTION_ERRORS = {
  readings: null,
  forecasts: null,
  alerts: null,
};

const SELECTED_PLANT_STORAGE_KEY = 'tejas.overview.selected_plant_id';

function getSavedSelectedPlantId() {
  try {
    return globalThis?.sessionStorage?.getItem(SELECTED_PLANT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveSelectedPlantId(plantId) {
  try {
    if (plantId) {
      globalThis?.sessionStorage?.setItem(SELECTED_PLANT_STORAGE_KEY, String(plantId));
    } else {
      globalThis?.sessionStorage?.removeItem(SELECTED_PLANT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability (private browsing / restricted environment)
  }
}

/**
 * Plant-scoped Overview data hook:
 * 1) Fetches registered plants from GET /plants. Preserves manual plant selection across
 *    refresh and route navigation; on initial visit selects the plant with the most recent reading.
 * 2) Fetches readings, forecasts, and alerts strictly for selectedPlantId via Promise.allSettled.
 * 3) Always settles loading states in finally blocks so skeletons never persist indefinitely.
 */
export function useDashboardData() {
  const [plants, setPlants] = useState([]);
  const [plantsLoading, setPlantsLoading] = useState(true);
  const [plantsError, setPlantsError] = useState(null);

  const [selectedPlantId, setSelectedPlantId] = useState(() => getSavedSelectedPlantId());

  const [telemetry, setTelemetry] = useState({
    readings: [],
    forecasts: [],
    alerts: [],
  });
  const [telemetryLoading, setTelemetryLoading] = useState(false);
  const [sectionErrors, setSectionErrors] = useState({ ...EMPTY_SECTION_ERRORS });
  const [lastUpdated, setLastUpdated] = useState(null);

  const mountedRef = useRef(true);
  const plantsReqRef = useRef(0);
  const telemetryReqRef = useRef(0);
  const selectedPlantIdRef = useRef(selectedPlantId);

  const loadPlantTelemetry = useCallback(async (plantId, force = false) => {
    const reqId = ++telemetryReqRef.current;

    if (!plantId) {
      if (mountedRef.current) {
        setTelemetry({ readings: [], forecasts: [], alerts: [] });
        setSectionErrors({ ...EMPTY_SECTION_ERRORS });
        setTelemetryLoading(false);
      }
      return;
    }

    if (mountedRef.current) {
      setTelemetryLoading(true);
    }

    try {
      const [readingsRes, forecastsRes, alertsRes] = await Promise.allSettled([
        fetchAllReadingsInRange({ plant_id: plantId, pageSize: 500, maxPages: 2 }, undefined, {
          force,
        }),
        fetchAllForecastsInRange({ plant_id: plantId, pageSize: 200, maxPages: 1 }, undefined, {
          force,
        }),
        listAlerts({ plant_id: plantId, limit: 200 }, undefined, { force }),
      ]);

      if (!mountedRef.current || telemetryReqRef.current !== reqId) return;

      const rawReadings =
        readingsRes.status === 'fulfilled' && Array.isArray(readingsRes.value)
          ? readingsRes.value
          : [];
      const rawForecasts =
        forecastsRes.status === 'fulfilled' && Array.isArray(forecastsRes.value)
          ? forecastsRes.value
          : [];
      const rawAlerts =
        alertsRes.status === 'fulfilled' && Array.isArray(alertsRes.value) ? alertsRes.value : [];

      // Defense-in-depth strict isolation by unique plant_id
      setTelemetry({
        readings: rawReadings.filter((r) => r.plant_id === plantId),
        forecasts: rawForecasts.filter((f) => f.plant_id === plantId),
        alerts: rawAlerts.filter((a) => a.plant_id === plantId),
      });
      setSectionErrors({
        readings: readingsRes.status === 'rejected' ? readingsRes.reason : null,
        forecasts: forecastsRes.status === 'rejected' ? forecastsRes.reason : null,
        alerts: alertsRes.status === 'rejected' ? alertsRes.reason : null,
      });
      setLastUpdated(new Date().toISOString());
    } finally {
      if (mountedRef.current && telemetryReqRef.current === reqId) {
        setTelemetryLoading(false);
      }
    }
  }, []);

  const loadPlants = useCallback(async (force = false) => {
    const reqId = ++plantsReqRef.current;

    if (mountedRef.current) {
      setPlantsLoading(true);
      setPlantsError(null);
    }

    try {
      const savedId = getSavedSelectedPlantId();
      const currentOrSavedId = selectedPlantIdRef.current || savedId;
      // Fetch recent readings in parallel when we don't yet have a confirmed manual selection
      const recentPromise = currentOrSavedId
        ? Promise.resolve(null)
        : listReadings({ limit: 50 }, undefined, { force }).catch(() => []);

      const list = await listPlants(undefined, { force });
      if (!mountedRef.current || plantsReqRef.current !== reqId) return null;

      const safeList = Array.isArray(list) ? list : [];
      setPlants(safeList);
      setPlantsError(null);

      let nextSelectedId = '';
      if (currentOrSavedId && safeList.some((p) => p.plant_id === currentOrSavedId)) {
        nextSelectedId = currentOrSavedId;
      } else {
        if (savedId && !safeList.some((p) => p.plant_id === savedId)) {
          saveSelectedPlantId('');
        }
        let recentReadings = await recentPromise;
        if (recentReadings === null && safeList.length > 0) {
          recentReadings = await listReadings({ limit: 50 }, undefined, { force }).catch(() => []);
        }
        if (!mountedRef.current || plantsReqRef.current !== reqId) return null;
        nextSelectedId = selectDefaultOperationalPlantId(safeList, recentReadings || []);
      }

      selectedPlantIdRef.current = nextSelectedId;
      setSelectedPlantId(nextSelectedId);
      return safeList;
    } catch (err) {
      if (!mountedRef.current || plantsReqRef.current !== reqId) return null;
      setPlantsError(err);
      return null;
    } finally {
      if (mountedRef.current && plantsReqRef.current === reqId) {
        setPlantsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadPlants(false);
    return () => {
      mountedRef.current = false;
    };
  }, [loadPlants]);

  useEffect(() => {
    if (!selectedPlantId) return;
    loadPlantTelemetry(selectedPlantId, false);
  }, [selectedPlantId, loadPlantTelemetry]);

  const selectPlant = useCallback((plantId) => {
    const normalized = plantId ? String(plantId) : '';
    saveSelectedPlantId(normalized);
    selectedPlantIdRef.current = normalized;
    setSelectedPlantId(normalized);
  }, []);

  const refresh = useCallback(async () => {
    const freshPlants = await loadPlants(true);
    const activeId = selectedPlantIdRef.current;
    if (activeId && freshPlants && freshPlants.some((p) => p.plant_id === activeId)) {
      await loadPlantTelemetry(activeId, true);
    }
  }, [loadPlants, loadPlantTelemetry]);

  const selectedPlant = plants.find((p) => p.plant_id === selectedPlantId) || null;

  return {
    plants,
    selectedPlantId,
    selectedPlant,
    selectPlant,
    readings: telemetry.readings,
    forecasts: telemetry.forecasts,
    alerts: telemetry.alerts,
    plantsLoading,
    telemetryLoading,
    loading: plantsLoading || telemetryLoading,
    plantsError,
    sectionErrors,
    lastUpdated,
    refresh,
  };
}
