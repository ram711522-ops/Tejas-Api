import { alignForecastsAndReadings, computeAccuracyMetrics, sumFleetCapacityMw } from './analytics';
import { formatHour12Label, formatTimestamp, getLocalYmdDate } from './date';
import { sanitizePredictionText } from './modelDisplay';

const ENV_FRESHNESS_HOURS = Number(import.meta.env?.VITE_READING_FRESHNESS_HOURS);

export const DEFAULT_READING_FRESHNESS_HOURS =
  Number.isFinite(ENV_FRESHNESS_HOURS) && ENV_FRESHNESS_HOURS > 0 ? ENV_FRESHNESS_HOURS : 24;

export const PLANT_STATUS = {
  AWAITING_DATA: 'AWAITING DATA',
  DATA_AVAILABLE: 'DATA AVAILABLE',
  STALE_DATA: 'STALE DATA',
  CONNECTION_OFFLINE: 'CONNECTION OFFLINE',
};

export const PLANT_STATUS_TONE = {
  [PLANT_STATUS.DATA_AVAILABLE]: 'success',
  [PLANT_STATUS.AWAITING_DATA]: 'neutral',
  [PLANT_STATUS.STALE_DATA]: 'warning',
  [PLANT_STATUS.CONNECTION_OFFLINE]: 'danger',
};

function resolveFreshnessThresholdHours(candidateHours) {
  const numeric = Number(candidateHours);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : DEFAULT_READING_FRESHNESS_HOURS;
}

function isTelemetryConnectionConfirmedOffline(plant, options = {}) {
  if (options.connectivityConfirmedOffline === true) return true;
  if (
    options.connectivityCheck?.checked === true &&
    options.connectivityCheck?.connected === false
  ) {
    return true;
  }
  if (
    plant?.connectivity_check?.checked === true &&
    plant?.connectivity_check?.connected === false
  ) {
    return true;
  }
  return false;
}

/**
 * Determines a plant's telemetry data-availability status strictly from recorded
 * readings, configurable freshness thresholds, and verified connectivity checks.
 * Never infers live physical operation from registration, plant_type, or capacity.
 */
export function derivePlantStatus(plant, latestReading, plantAlerts = [], options = {}) {
  const activeAlertCount = plantAlerts.filter(
    (a) => a.status === 'open' || a.status === 'acknowledged'
  ).length;
  const hasActiveAlert = activeAlertCount > 0;
  const thresholdHours = resolveFreshnessThresholdHours(options.freshnessThresholdHours);
  const nowMs =
    Number.isFinite(Number(options.nowMs)) && options.nowMs !== null
      ? Number(options.nowMs)
      : Date.now();

  const rawPower = latestReading ? Number(latestReading.actual_power_kw) : NaN;
  const hasPower = Number.isFinite(rawPower);
  const currentPowerKw = hasPower ? rawPower : null;
  const latestReadingTimestamp = latestReading?.timestamp || null;
  const readingMs = latestReadingTimestamp ? new Date(latestReadingTimestamp).getTime() : NaN;
  const hasValidTimestamp = Number.isFinite(readingMs);
  const ageMs = hasValidTimestamp ? Math.max(0, nowMs - readingMs) : null;
  const freshnessAgeHours = ageMs !== null ? Number((ageMs / (3600 * 1000)).toFixed(1)) : null;

  if (isTelemetryConnectionConfirmedOffline(plant, options)) {
    return {
      status: PLANT_STATUS.CONNECTION_OFFLINE,
      currentPowerKw,
      latestReadingTimestamp,
      hasActiveAlert,
      activeAlertCount,
      isStale: ageMs !== null ? ageMs > thresholdHours * 3600 * 1000 : false,
      freshnessAgeHours,
      freshnessThresholdHours: thresholdHours,
      reason:
        options.connectivityCheck?.reason ||
        plant?.connectivity_check?.reason ||
        'Verified connectivity check confirmed telemetry system is unavailable.',
    };
  }

  if (!latestReading) {
    return {
      status: PLANT_STATUS.AWAITING_DATA,
      currentPowerKw: null,
      latestReadingTimestamp: null,
      hasActiveAlert,
      activeAlertCount,
      isStale: false,
      freshnessAgeHours: null,
      freshnessThresholdHours: thresholdHours,
      reason: hasActiveAlert
        ? 'No generation readings recorded yet (active deviation alert logged; live SCADA status unverified).'
        : 'No generation readings recorded yet; awaiting telemetry or manual reading.',
    };
  }

  if (!hasValidTimestamp || ageMs > thresholdHours * 3600 * 1000) {
    return {
      status: PLANT_STATUS.STALE_DATA,
      currentPowerKw,
      latestReadingTimestamp,
      hasActiveAlert,
      activeAlertCount,
      isStale: true,
      freshnessAgeHours,
      freshnessThresholdHours: thresholdHours,
      reason: !hasValidTimestamp
        ? 'Latest reading timestamp is missing or invalid; data freshness cannot be confirmed.'
        : `Latest recorded reading is ${freshnessAgeHours}h old (threshold: ${thresholdHours}h); live operating state unconfirmed.`,
    };
  }

  return {
    status: PLANT_STATUS.DATA_AVAILABLE,
    currentPowerKw,
    latestReadingTimestamp,
    hasActiveAlert,
    activeAlertCount,
    isStale: false,
    freshnessAgeHours,
    freshnessThresholdHours: thresholdHours,
    reason:
      hasPower && rawPower > 0
        ? `Recent reading recorded (${freshnessAgeHours}h ago). Data availability does not imply a live SCADA connection.`
        : `Recent 0 kW reading recorded (${freshnessAgeHours}h ago); nighttime or low irradiance window.`,
  };
}

function getLatestByPlant(items = [], timestampKey) {
  const map = new Map();
  for (const item of items) {
    const existing = map.get(item.plant_id);
    if (!existing) {
      map.set(item.plant_id, item);
      continue;
    }
    if (new Date(item[timestampKey]).getTime() > new Date(existing[timestampKey]).getTime()) {
      map.set(item.plant_id, item);
    }
  }
  return map;
}

export function filterRecordsByWindow(records = [], timestampKey, dateWindow = '7d') {
  const now = Date.now();
  const hoursMap = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 };
  const hours = hoursMap[dateWindow] || 24 * 7;
  const cutoff = now - hours * 3600 * 1000;
  return records.filter((item) => new Date(item[timestampKey]).getTime() >= cutoff);
}

/**
 * Aggregates predicted and actual generation into chronological hourly buckets for Recharts.
 */
export function buildFleetGenerationSeries(forecasts = [], readings = [], dateWindow = '7d') {
  const scopedForecasts = filterRecordsByWindow(forecasts, 'forecast_timestamp', dateWindow);
  const scopedReadings = filterRecordsByWindow(readings, 'timestamp', dateWindow);
  const buckets = new Map();

  const bucketKeyFor = (iso) => {
    const d = new Date(iso);
    d.setMinutes(0, 0, 0);
    return d.getTime();
  };

  for (const f of scopedForecasts) {
    const key = bucketKeyFor(f.forecast_timestamp);
    if (!buckets.has(key)) {
      buckets.set(key, {
        timestampMs: key,
        timestamp: new Date(key).toISOString(),
        predicted_power_kw: 0,
        actual_power_kw: 0,
        hasPredicted: false,
        hasActual: false,
        irrSum: 0,
        irrCount: 0,
      });
    }
    const b = buckets.get(key);
    b.predicted_power_kw += Number(f.predicted_power_kw) || 0;
    b.hasPredicted = true;
  }

  for (const r of scopedReadings) {
    const key = bucketKeyFor(r.timestamp);
    if (!buckets.has(key)) {
      buckets.set(key, {
        timestampMs: key,
        timestamp: new Date(key).toISOString(),
        predicted_power_kw: 0,
        actual_power_kw: 0,
        hasPredicted: false,
        hasActual: false,
        irrSum: 0,
        irrCount: 0,
      });
    }
    const b = buckets.get(key);
    b.actual_power_kw += Number(r.actual_power_kw) || 0;
    b.hasActual = true;
    if (Number.isFinite(Number(r.irradiation))) {
      b.irrSum += Number(r.irradiation);
      b.irrCount += 1;
    }
  }

  const formatLabel = (iso) => {
    const d = new Date(iso);
    if (dateWindow === '24h') {
      return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d);
    }
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
    }).format(d);
  };

  return [...buckets.values()]
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .map((b) => ({
      timestamp: b.timestamp,
      label: formatLabel(b.timestamp),
      predicted_power_kw: b.hasPredicted ? Number(b.predicted_power_kw.toFixed(1)) : null,
      actual_power_kw: b.hasActual ? Number(b.actual_power_kw.toFixed(1)) : null,
      irradiation: b.irrCount > 0 ? Number((b.irrSum / b.irrCount).toFixed(3)) : null,
    }));
}

export function deriveDashboardSummary({
  plants = [],
  forecasts = [],
  readings = [],
  alerts = [],
  dateWindow = '7d',
  freshnessThresholdHours = DEFAULT_READING_FRESHNESS_HOURS,
  connectivityByPlant = {},
}) {
  const totalCapacityMw = sumFleetCapacityMw(plants);
  const totalCapacityKw = Number((totalCapacityMw * 1000).toFixed(1));

  const latestReadingByPlant = getLatestByPlant(readings, 'timestamp');
  const latestForecastByPlant = getLatestByPlant(forecasts, 'forecast_timestamp');

  let currentGenerationKw = null;
  if (latestReadingByPlant.size > 0) {
    currentGenerationKw = Number(
      [...latestReadingByPlant.values()]
        .reduce((sum, r) => sum + (Number(r.actual_power_kw) || 0), 0)
        .toFixed(1)
    );
  }

  let predictedGenerationKw = null;
  if (latestForecastByPlant.size > 0) {
    predictedGenerationKw = Number(
      [...latestForecastByPlant.values()]
        .reduce((sum, f) => sum + (Number(f.predicted_power_kw) || 0), 0)
        .toFixed(1)
    );
  }

  const scopedForecasts = filterRecordsByWindow(forecasts, 'forecast_timestamp', dateWindow);
  const scopedReadings = filterRecordsByWindow(readings, 'timestamp', dateWindow);
  const pairs = alignForecastsAndReadings(scopedForecasts, scopedReadings, 30);
  const accuracy = computeAccuracyMetrics(pairs, { daytimeOnly: true });

  const openAlerts = alerts.filter((a) => a.status === 'open');
  const activeAlerts = alerts.filter((a) => a.status === 'open' || a.status === 'acknowledged');
  const highSeverityActive = activeAlerts.filter((a) => a.severity === 'high').length;

  const plantCards = plants.map((plant) => {
    const latestReading = latestReadingByPlant.get(plant.plant_id) || null;
    const plantAlerts = alerts.filter((a) => a.plant_id === plant.plant_id);
    const derived = derivePlantStatus(plant, latestReading, plantAlerts, {
      freshnessThresholdHours,
      connectivityCheck: connectivityByPlant[plant.plant_id],
    });
    return {
      plant,
      latestReading,
      ...derived,
    };
  });

  const generationSeries = buildFleetGenerationSeries(forecasts, readings, dateWindow);

  const netResidualKw =
    currentGenerationKw !== null && predictedGenerationKw !== null
      ? Number((currentGenerationKw - predictedGenerationKw).toFixed(1))
      : null;

  const deviationPercent =
    currentGenerationKw !== null && predictedGenerationKw !== null && predictedGenerationKw > 0
      ? Number(((Math.abs(currentGenerationKw - predictedGenerationKw) / predictedGenerationKw) * 100).toFixed(1))
      : null;

  return {
    totalCapacityMw: Number(totalCapacityMw.toFixed(2)),
    totalCapacityKw,
    currentGenerationKw,
    predictedGenerationKw,
    netResidualKw,
    deviationPercent,
    reportingPlantsCount: latestReadingByPlant.size,
    forecastPlantsCount: latestForecastByPlant.size,
    openAlertsCount: openAlerts.length,
    activeAlertsCount: activeAlerts.length,
    highSeverityActive,
    accuracy,
    plantCards,
    generationSeries,
  };
}

export function toLocalYmdString(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  return getLocalYmdDate(0, d);
}

/**
 * Integrates today's timestamped power readings (kW) into daily energy (kWh)
 * strictly for a single plant using trapezoidal numerical integration across
 * valid consecutive intervals (0 < dt <= maxGapHours). Never sums kW directly
 * as kWh and never fabricates energy from fewer than 2 valid readings.
 */
export function integrateTodayEnergyKwh(readings = [], baseDate = new Date(), maxGapHours = 6) {
  const todayYmd = getLocalYmdDate(0, baseDate);
  const validToday = [];

  for (const r of readings) {
    if (toLocalYmdString(r.timestamp) !== todayYmd) continue;
    const timestampMs = new Date(r.timestamp).getTime();
    const powerKw = Number(r.actual_power_kw);
    if (!Number.isFinite(timestampMs) || !Number.isFinite(powerKw)) continue;
    validToday.push({ ...r, _ts: timestampMs, _powerKw: Math.max(0, powerKw) });
  }

  validToday.sort((a, b) => a._ts - b._ts);

  if (validToday.length === 0) {
    return {
      todayYmd,
      readingCount: 0,
      points: [],
      energyKwh: null,
      integratedHours: 0,
      canIntegrateEnergy: false,
      reason: 'No readings available today.',
    };
  }

  let energyKwh = 0;
  let integratedHours = 0;

  for (let i = 1; i < validToday.length; i += 1) {
    const prev = validToday[i - 1];
    const curr = validToday[i];
    const dtHours = (curr._ts - prev._ts) / 3600000;
    if (dtHours > 0 && dtHours <= maxGapHours) {
      energyKwh += ((prev._powerKw + curr._powerKw) / 2) * dtHours;
      integratedHours += dtHours;
    }
  }

  const canIntegrateEnergy = validToday.length >= 2 && integratedHours > 0;
  const points = validToday.map((r) => ({
    id: r.id,
    timestamp: r.timestamp,
    timeLabel: new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(r._ts)),
    actual_power_kw: Number(r._powerKw.toFixed(2)),
    irradiation: Number.isFinite(Number(r.irradiation)) ? Number(r.irradiation) : null,
    source: r.source,
  }));

  return {
    todayYmd,
    readingCount: validToday.length,
    points,
    energyKwh: canIntegrateEnergy ? Number(energyKwh.toFixed(2)) : null,
    integratedHours: Number(integratedHours.toFixed(2)),
    canIntegrateEnergy,
    reason: canIntegrateEnergy
      ? `Integrated over ${integratedHours.toFixed(1)}h of today's readings`
      : validToday.length === 1
        ? 'Requires at least 2 timestamped readings today to calculate kWh'
        : 'Cannot calculate kWh without valid time intervals between readings',
  };
}

/**
 * Aggregates today's actual hourly generation across readings. Kept for compatibility.
 */
export function deriveTodayGeneration(readings = [], baseDate = new Date()) {
  const todayYmd = getLocalYmdDate(0, baseDate);
  const todayReadings = readings.filter((r) => toLocalYmdString(r.timestamp) === todayYmd);

  if (todayReadings.length === 0) {
    return {
      todayYmd,
      readingCount: 0,
      totalKwh: null,
      series: [],
    };
  }

  // Group by local hour, averaging multiple readings for the same plant within the same hour
  // so 1-hour average kW equals kWh for that hour across reporting plants.
  const hourBuckets = new Map();

  for (const r of todayReadings) {
    const dt = new Date(r.timestamp);
    if (Number.isNaN(dt.getTime())) continue;
    const powerKw = Number(r.actual_power_kw);
    if (!Number.isFinite(powerKw)) continue;

    const hour = dt.getHours();
    if (!hourBuckets.has(hour)) {
      hourBuckets.set(hour, new Map());
    }
    const plantBuckets = hourBuckets.get(hour);
    const pid = r.plant_id || 'unknown';
    if (!plantBuckets.has(pid)) {
      plantBuckets.set(pid, []);
    }
    plantBuckets.get(pid).push(powerKw);
  }

  let totalKwh = 0;
  const series = [...hourBuckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, plantBuckets]) => {
      let hourKwh = 0;
      let sampleCount = 0;
      for (const values of plantBuckets.values()) {
        const plantHourMeanKw = values.reduce((acc, v) => acc + v, 0) / values.length;
        hourKwh += plantHourMeanKw;
        sampleCount += values.length;
      }
      const roundedKwh = Number(hourKwh.toFixed(1));
      totalKwh += roundedKwh;
      return {
        hour,
        timeLabel: `${String(hour).padStart(2, '0')}:00`,
        hourLabel: formatHour12Label(hour),
        actual_kwh: roundedKwh,
        plantCount: plantBuckets.size,
        sampleCount,
      };
    });

  return {
    todayYmd,
    readingCount: todayReadings.length,
    totalKwh: series.length > 0 ? Number(totalKwh.toFixed(1)) : null,
    series,
  };
}

/**
 * Builds a chronological system activity timeline strictly from existing
 * backend timestamps (Forecast.created_at, Reading.created_at, Alert.triggered_at / resolved_at).
 */
export function buildActivityEvents(forecasts = [], readings = [], alerts = [], limit = 6, plants = []) {
  const events = [];

  for (const plant of plants) {
    if (plant?.created_at) {
      events.push({
        id: `plant-${plant.plant_id}`,
        type: 'plant',
        title: `Plant registered: ${plant.plant_name || plant.plant_id}`,
        detail: `${plant.plant_id} • ${plant.installed_capacity_mw} MW`,
        timestamp: plant.created_at,
      });
    }
  }

  for (const alert of alerts) {
    events.push({
      id: `alert-trig-${alert.id}`,
      type: 'alert',
      severity: alert.severity,
      title: `Alert on ${alert.plant_id} (${alert.severity})`,
      detail: alert.message,
      timestamp: alert.triggered_at,
    });
    if (alert.resolved_at) {
      events.push({
        id: `alert-res-${alert.id}`,
        type: 'resolved',
        title: `Alert #${alert.id} resolved (${alert.plant_id})`,
        detail: 'Alert marked as resolved',
        timestamp: alert.resolved_at,
      });
    }
  }

  for (const forecast of forecasts.slice(0, 4)) {
    events.push({
      id: `forecast-${forecast.id}`,
      type: 'forecast',
      title: `Forecast generated for ${forecast.plant_id}`,
      detail: `${Number(forecast.predicted_power_kw).toFixed(1)} kW`,
      timestamp: forecast.created_at || forecast.forecast_timestamp,
    });
  }

  for (const reading of readings.slice(0, 4)) {
    events.push({
      id: `reading-${reading.id}`,
      type: 'reading',
      title: `Actual reading recorded for ${reading.plant_id}`,
      detail: `${Number(reading.actual_power_kw).toFixed(1)} kW`,
      timestamp: reading.created_at || reading.timestamp,
    });
  }

  return events
    .filter((e) => e.timestamp && Number.isFinite(new Date(e.timestamp).getTime()))
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, limit);
}

/**
 * Picks the initial plant to show on Overview:
 * selects the registered plant with the most recent actual reading,
 * or falls back cleanly to the first registered plant when no readings exist.
 */
export function selectDefaultOperationalPlantId(plants = [], recentReadings = []) {
  if (!Array.isArray(plants) || plants.length === 0) return '';
  const plantIds = new Set(plants.map((p) => p.plant_id));

  let newestReading = null;
  let newestMs = -Infinity;
  for (const reading of recentReadings) {
    if (!reading?.plant_id || !plantIds.has(reading.plant_id)) continue;
    const ms = new Date(reading.timestamp).getTime();
    if (Number.isFinite(ms) && ms > newestMs) {
      newestMs = ms;
      newestReading = reading;
    }
  }

  return newestReading ? newestReading.plant_id : plants[0].plant_id;
}

/**
 * Calculates Capacity Utilization (%) from latest actual power (kW) and installed
 * capacity (MW), returning null when either input is missing or non-positive.
 */
export function computeCapacityUtilizationPercent(plant, latestReading) {
  if (!plant || !latestReading) return null;
  const capacityMw = Number(plant.installed_capacity_mw);
  const actualKw = Number(latestReading.actual_power_kw);
  if (!Number.isFinite(capacityMw) || capacityMw <= 0 || !Number.isFinite(actualKw) || actualKw < 0) {
    return null;
  }
  const capacityKw = capacityMw * 1000;
  return Number(((actualKw / capacityKw) * 100).toFixed(1));
}

const ALERT_SEVERITY_WEIGHT = { high: 3, medium: 2, low: 1 };

/**
 * Derives the prioritized Plant Attention operational summary strictly from
 * real plant status, readings, alerts, and saved forecasts.
 * Priority: Confirmed telemetry offline -> Active alerts -> No readings -> Stale readings -> No forecast -> Normal.
 */
export function derivePlantAttention({
  plant,
  latestReading = null,
  plantStatus = null,
  alerts = [],
  forecasts = [],
  readingsError = null,
  alertsError = null,
  forecastsError = null,
}) {
  if (!plant) return null;

  const activeAlerts = alerts.filter((a) => a.status !== 'resolved');
  const sortedActive = [...activeAlerts].sort((a, b) => {
    const wDiff = (ALERT_SEVERITY_WEIGHT[b.severity] || 0) - (ALERT_SEVERITY_WEIGHT[a.severity] || 0);
    if (wDiff !== 0) return wDiff;
    return new Date(b.triggered_at).getTime() - new Date(a.triggered_at).getTime();
  });

  const secondary = [];
  if (!readingsError && !latestReading) {
    secondary.push('No actual readings recorded yet');
  } else if (!readingsError && plantStatus?.status === PLANT_STATUS.STALE_DATA) {
    secondary.push(`Readings stale (${formatTimestamp(latestReading.timestamp)})`);
  }
  if (!forecastsError && forecasts.length === 0) {
    secondary.push('No saved forecast available');
  }
  if (alertsError) {
    secondary.push('Alerts endpoint unreachable');
  }

  if (plantStatus?.status === PLANT_STATUS.CONNECTION_OFFLINE) {
    return {
      priority: 'telemetry_offline',
      tone: 'danger',
      badge: 'Telemetry Offline',
      title: `Confirmed telemetry connection failure on ${plant.plant_name}`,
      detail: plantStatus.reason,
      secondary: secondary.filter((s) => !s.includes('Telemetry')),
    };
  }

  if (!alertsError && sortedActive.length > 0) {
    const topAlert = sortedActive[0];
    const highestSev = String(topAlert.severity || 'medium').toLowerCase();
    return {
      priority: 'active_alerts',
      tone: highestSev === 'high' ? 'danger' : 'warning',
      badge: `${sortedActive.length} Active Alert${sortedActive.length === 1 ? '' : 's'}`,
      title: `${sortedActive.length} unresolved alert${sortedActive.length === 1 ? '' : 's'} (${highestSev} severity)`,
      detail: `${topAlert.message} (Triggered ${formatTimestamp(topAlert.triggered_at)})`,
      secondary,
    };
  }

  if (!readingsError && !latestReading) {
    return {
      priority: 'no_readings',
      tone: 'neutral',
      badge: 'Telemetry Missing',
      title: `No generation readings recorded for ${plant.plant_name}`,
      detail: `No actual telemetry or manual reading has been received for ${plant.plant_id}. Physical offline state cannot be inferred from missing readings.`,
      secondary: secondary.filter((s) => !s.includes('No actual readings')),
    };
  }

  if (!readingsError && plantStatus?.status === PLANT_STATUS.STALE_DATA) {
    return {
      priority: 'stale_readings',
      tone: 'warning',
      badge: 'Stale Readings',
      title: `Last reading is ${plantStatus.freshnessAgeHours ?? '—'}h old (threshold: ${plantStatus.freshnessThresholdHours}h)`,
      detail: `Latest measurement was recorded at ${formatTimestamp(latestReading.timestamp)}. Record or sync newer plant readings to evaluate current output.`,
      secondary: secondary.filter((s) => !s.includes('Readings stale')),
    };
  }

  if (!forecastsError && forecasts.length === 0) {
    return {
      priority: 'no_forecast',
      tone: 'info',
      badge: 'No Saved Forecast',
      title: `No saved forecast available for ${plant.plant_name}`,
      detail: latestReading
        ? `Actual telemetry is up to date (recorded ${formatTimestamp(latestReading.timestamp)}), but no forecast is saved for predicted-vs-actual comparison.`
        : 'Generate and save a modelled forecast to enable predicted-vs-actual comparison.',
      secondary: [],
    };
  }

  return {
    priority: 'normal',
    tone: 'success',
    badge: 'Normal Data Availability',
    title: `Operating telemetry and forecasts available for ${plant.plant_name}`,
    detail: latestReading
      ? `Latest measurement (${Number(latestReading.actual_power_kw).toLocaleString()} kW) was recorded at ${formatTimestamp(latestReading.timestamp)}.`
      : 'Plant data loaded cleanly.',
    secondary: [],
  };
}

/**
 * Returns prioritized recommended actions matching real operational conditions.
 * Every route maps directly to an existing TEJAS page with plant_id context.
 */
export function deriveRecommendedActions({
  plant,
  latestReading = null,
  plantStatus = null,
  alerts = [],
  forecasts = [],
  readingsError = null,
  alertsError = null,
  forecastsError = null,
}) {
  if (!plant) return [];
  const pid = encodeURIComponent(plant.plant_id);
  const activeAlerts = alerts.filter((a) => a.status !== 'resolved');
  const actions = [];

  if (!alertsError && activeAlerts.length > 0) {
    actions.push({
      id: 'review-alerts',
      label: `Review Alerts (${activeAlerts.length})`,
      to: `/alerts?plant_id=${pid}`,
      variant: 'primary',
      reason: 'Unresolved operational deviation alerts need triage.',
    });
  }

  if (!readingsError && (!latestReading || plantStatus?.status === PLANT_STATUS.STALE_DATA)) {
    actions.push({
      id: 'record-reading',
      label: 'Record Actual Reading',
      to: `/readings?plant_id=${pid}&action=record`,
      variant: actions.length === 0 ? 'primary' : 'secondary',
      reason: !latestReading
        ? 'No actual generation reading recorded yet.'
        : 'Existing reading exceeds freshness threshold.',
    });
  }

  if (!forecastsError && forecasts.length === 0) {
    actions.push({
      id: 'open-forecasts',
      label: 'Open Forecasts',
      to: `/forecasts?plant_id=${pid}`,
      variant: actions.length === 0 ? 'primary' : 'secondary',
      reason: 'No saved modelled forecast exists for comparison.',
    });
  }

  if (latestReading && forecasts.length > 0) {
    actions.push({
      id: 'compare-performance',
      label: 'Compare Forecast vs Actual',
      to: `/comparison?plant_id=${pid}`,
      variant: actions.length === 0 ? 'primary' : 'secondary',
      reason: 'Check deviation against latest saved forecast.',
    });
  }

  if (!actions.some((a) => a.id === 'record-reading') && readingsError) {
    actions.push({
      id: 'inspect-readings',
      label: 'Open Actual Readings',
      to: `/readings?plant_id=${pid}`,
      variant: 'secondary',
      reason: 'Inspect or log actual readings.',
    });
  }

  actions.push({
    id: 'view-plant-details',
    label: 'View Plant Details',
    to: `/plants/${pid}`,
    variant: 'ghost',
    reason: 'Inspect plant specifications, live weather, and full history.',
  });

  return actions;
}

/**
 * Builds a single plant's chronological comparison series separating actual power (kW)
 * and modelled forecast power (kW) without fabricating or interpolating missing points.
 */
export function buildPlantComparisonSeries(readings = [], forecasts = [], maxPoints = 36) {
  const buckets = new Map();

  const hourBucketMs = (iso) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return null;
    dt.setMinutes(0, 0, 0);
    return dt.getTime();
  };

  for (const r of readings) {
    const key = hourBucketMs(r.timestamp);
    const val = Number(r.actual_power_kw);
    if (key === null || !Number.isFinite(val)) continue;
    if (!buckets.has(key)) {
      buckets.set(key, { timestampMs: key, actualVals: [], forecastVals: [] });
    }
    buckets.get(key).actualVals.push(val);
  }

  for (const f of forecasts) {
    const key = hourBucketMs(f.forecast_timestamp);
    const val = Number(f.predicted_power_kw);
    if (key === null || !Number.isFinite(val)) continue;
    if (!buckets.has(key)) {
      buckets.set(key, { timestampMs: key, actualVals: [], forecastVals: [] });
    }
    buckets.get(key).forecastVals.push(val);
  }

  return [...buckets.values()]
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .slice(-maxPoints)
    .map((b) => {
      const iso = new Date(b.timestampMs).toISOString();
      const actualAvg =
        b.actualVals.length > 0
          ? Number((b.actualVals.reduce((s, v) => s + v, 0) / b.actualVals.length).toFixed(1))
          : null;
      const forecastAvg =
        b.forecastVals.length > 0
          ? Number((b.forecastVals.reduce((s, v) => s + v, 0) / b.forecastVals.length).toFixed(1))
          : null;
      return {
        timestamp: iso,
        timeLabel: new Intl.DateTimeFormat(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(b.timestampMs)),
        actual_power_kw: actualAvg,
        predicted_power_kw: forecastAvg,
      };
    });
}

/**
 * Builds strict plant-scoped chronological operational activity events:
 * latest readings received, forecasts saved, and alerts triggered or resolved.
 */
export function buildPlantOperationalActivity({
  plantId,
  readings = [],
  forecasts = [],
  alerts = [],
  maxItems = 8,
} = {}) {
  if (!plantId) return [];
  const events = [];

  for (const r of readings) {
    if (r?.plant_id !== plantId || !r?.timestamp) continue;
    const kw = Number(r.actual_power_kw);
    events.push({
      id: `reading-${r.id ?? r.timestamp}`,
      type: 'reading',
      title: Number.isFinite(kw)
        ? `Actual reading recorded (${kw.toLocaleString()} kW)`
        : 'Actual reading recorded',
      detail: r.notes ? sanitizePredictionText(String(r.notes)) : `Generation telemetry for ${plantId}`,
      timestamp: r.timestamp,
    });
  }

  for (const f of forecasts) {
    if (f?.plant_id !== plantId) continue;
    const eventTs = f.created_at || f.forecast_timestamp;
    if (!eventTs) continue;
    const kw = Number(f.predicted_power_kw);
    const sourceLabel = f.source === 'manual' ? 'Manual forecast' : 'Modelled forecast';
    events.push({
      id: `forecast-${f.id ?? `${f.forecast_timestamp}-${eventTs}`}`,
      type: 'forecast',
      title: Number.isFinite(kw)
        ? `Forecast saved (${kw.toLocaleString()} kW)`
        : 'Forecast saved',
      detail: `Target: ${formatTimestamp(f.forecast_timestamp)} · ${sourceLabel}`,
      timestamp: eventTs,
    });
  }

  for (const a of alerts) {
    if (a?.plant_id !== plantId) continue;
    const isResolved = a.status === 'resolved';
    const eventTs = isResolved && a.resolved_at ? a.resolved_at : a.triggered_at;
    if (!eventTs) continue;
    const sev = a.severity ? String(a.severity).toLowerCase() : 'operational';
    events.push({
      id: `alert-${a.id ?? `${eventTs}-${a.status}`}`,
      type: isResolved ? 'resolved' : 'alert',
      title: isResolved ? `Alert resolved (${sev})` : `Alert triggered (${sev})`,
      detail: a.message ? sanitizePredictionText(String(a.message)) : `Deviation event for ${plantId}`,
      timestamp: eventTs,
    });
  }

  return events
    .filter((ev) => Number.isFinite(new Date(ev.timestamp).getTime()))
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, maxItems);
}
