import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderComposedChart } from '../utils/charts.js';
import { listAlerts } from '../api/alertsApi.js';
import { fetchAllForecastsInRange } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { fetchAllReadingsInRange, listReadings } from '../api/readingsApi.js';
import {
  PLANT_STATUS_TONE,
  buildPlantComparisonSeries,
  buildPlantOperationalActivity,
  computeCapacityUtilizationPercent,
  derivePlantAttention,
  derivePlantStatus,
  deriveRecommendedActions,
  integrateTodayEnergyKwh,
  selectDefaultOperationalPlantId,
} from '../utils/dashboardSelectors.js';
import { formatTimestamp } from '../utils/date.js';
import { getSettings } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { ActivityFeed } from '../components/dashboard/ActivityFeed.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { EmptyState, ErrorState } from '../components/feedback/Feedback.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { PageHeader } from '../components/layout/PageHeader.js';

const SELECTED_PLANT_STORAGE_KEY = 'tejas.overview.selected_plant_id';

const ATTENTION_TONE_CLASS = {
  danger: 'ovp-toneDanger',
  warning: 'ovp-toneWarning',
  info: 'ovp-toneInfo',
  success: 'ovp-toneSuccess',
  neutral: 'ovp-toneNeutral',
};

const ACTION_VARIANT_CLASS = {
  primary: 'btn btn-primary btn-sm',
  secondary: 'btn btn-secondary btn-sm',
  ghost: 'btn btn-ghost btn-sm',
};

function getSavedSelectedPlantId() {
  try {
    return sessionStorage.getItem(SELECTED_PLANT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveSelectedPlantId(plantId) {
  try {
    if (plantId) sessionStorage.setItem(SELECTED_PLANT_STORAGE_KEY, String(plantId));
    else sessionStorage.removeItem(SELECTED_PLANT_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability
  }
}

function formatPlantLocation(plant) {
  if (!plant) return '—';
  const parts = [];
  if (plant.location) parts.push(String(plant.location));
  if (plant.region) parts.push(String(plant.region));
  const lat = Number(plant.latitude);
  const lon = Number(plant.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    parts.push(`${lat.toFixed(4)}°, ${lon.toFixed(4)}°`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Coordinates unavailable';
}

function formatPlantGeometry(plant) {
  if (!plant) return 'Not specified';
  const hasTilt = plant.tilt !== null && plant.tilt !== undefined && Number.isFinite(Number(plant.tilt));
  const hasAzimuth = plant.azimuth !== null && plant.azimuth !== undefined && Number.isFinite(Number(plant.azimuth));
  if (!hasTilt && !hasAzimuth) return 'Not specified';
  const parts = [];
  if (hasTilt) parts.push(`Tilt ${Number(plant.tilt)}°`);
  if (hasAzimuth) parts.push(`Azimuth ${Number(plant.azimuth)}°`);
  return parts.join(' · ');
}

function attentionIcon(priority) {
  if (priority === 'telemetry_offline') return iconEl('shield-alert', { size: 20, className: 'ovp-attentionIcon' });
  if (priority === 'active_alerts' || priority === 'stale_readings') return iconEl('alert-triangle', { size: 20, className: 'ovp-attentionIcon' });
  if (priority === 'normal') return iconEl('check-circle', { size: 20, className: 'ovp-attentionIcon' });
  return iconEl('info', { size: 20, className: 'ovp-attentionIcon' });
}

export function mountOverviewDashboardPage(container) {
  let destroyed = false;
  let plants = [];
  let plantsLoading = true;
  let plantsError = null;
  let selectedPlantId = getSavedSelectedPlantId();
  let readings = [];
  let forecasts = [];
  let alerts = [];
  let telemetryLoading = false;
  let sectionErrors = { readings: null, forecasts: null, alerts: null };
  let lastUpdated = null;

  let plantsReqId = 0;
  let telemetryReqId = 0;

  const page = el('div', { className: 'ovp-page' });
  container.appendChild(page);

  const loadPlantTelemetry = async (pid, force = false) => {
    const reqId = ++telemetryReqId;
    if (!pid) {
      readings = [];
      forecasts = [];
      alerts = [];
      sectionErrors = { readings: null, forecasts: null, alerts: null };
      telemetryLoading = false;
      render();
      return;
    }

    telemetryLoading = true;
    render();

    try {
      const [readingsRes, forecastsRes, alertsRes] = await Promise.allSettled([
        fetchAllReadingsInRange({ plant_id: pid, pageSize: 500, maxPages: 2 }, undefined, { force }),
        fetchAllForecastsInRange({ plant_id: pid, pageSize: 200, maxPages: 1 }, undefined, { force }),
        listAlerts({ plant_id: pid, limit: 200 }, undefined, { force }),
      ]);
      if (destroyed || telemetryReqId !== reqId) return;

      const rawReadings = readingsRes.status === 'fulfilled' && Array.isArray(readingsRes.value) ? readingsRes.value : [];
      const rawForecasts = forecastsRes.status === 'fulfilled' && Array.isArray(forecastsRes.value) ? forecastsRes.value : [];
      const rawAlerts = alertsRes.status === 'fulfilled' && Array.isArray(alertsRes.value) ? alertsRes.value : [];

      readings = rawReadings.filter((r) => r.plant_id === pid);
      forecasts = rawForecasts.filter((f) => f.plant_id === pid);
      alerts = rawAlerts.filter((a) => a.plant_id === pid);
      sectionErrors = {
        readings: readingsRes.status === 'rejected' ? readingsRes.reason : null,
        forecasts: forecastsRes.status === 'rejected' ? forecastsRes.reason : null,
        alerts: alertsRes.status === 'rejected' ? alertsRes.reason : null,
      };
      lastUpdated = new Date().toISOString();
    } finally {
      if (!destroyed && telemetryReqId === reqId) {
        telemetryLoading = false;
        render();
      }
    }
  };

  const loadPlants = async (force = false) => {
    const reqId = ++plantsReqId;
    plantsLoading = true;
    plantsError = null;
    render();

    try {
      const savedId = getSavedSelectedPlantId();
      const currentOrSavedId = selectedPlantId || savedId;
      const [plantList, recentReadingsRes] = await Promise.all([
        listPlants(undefined, { force }),
        currentOrSavedId ? Promise.resolve(null) : listReadings({ limit: 50 }, undefined, { force }).catch(() => []),
      ]);
      if (destroyed || plantsReqId !== reqId) return;

      plants = Array.isArray(plantList) ? plantList : [];
      if (plants.length === 0) {
        selectedPlantId = '';
        saveSelectedPlantId('');
        plantsLoading = false;
        render();
        return;
      }

      const validSelected =
        currentOrSavedId && plants.some((p) => p.plant_id === currentOrSavedId)
          ? currentOrSavedId
          : selectDefaultOperationalPlantId(plants, Array.isArray(recentReadingsRes) ? recentReadingsRes : []);

      selectedPlantId = validSelected;
      saveSelectedPlantId(validSelected);
      plantsLoading = false;
      await loadPlantTelemetry(validSelected, force);
    } catch (err) {
      if (destroyed || plantsReqId !== reqId) return;
      plantsError = err;
      plantsLoading = false;
      render();
    }
  };

  const selectPlant = (pid) => {
    selectedPlantId = pid;
    saveSelectedPlantId(pid);
    loadPlantTelemetry(pid, false);
  };

  const render = () => {
    clearEl(page);
    const settings = getSettings();

    if (plantsLoading && plants.length === 0) {
      page.appendChild(
        PageHeader({
          eyebrow: 'Operations Centre',
          title: 'Solar Plant Operations Centre',
          subtitle: 'Loading registered solar plants and live telemetry...',
        })
      );
      page.appendChild(el('div', { className: 'skeleton ovp-skeletonBand' }));
      page.appendChild(
        el(
          'div',
          { className: 'ovp-kpiGrid4' },
          StatCard({ label: 'Latest Actual Power', loading: true }),
          StatCard({ label: 'Capacity Utilization', loading: true }),
          StatCard({ label: "Today's Generation", loading: true }),
          StatCard({ label: 'Active Alerts', loading: true })
        )
      );
      page.appendChild(el('div', { className: 'skeleton ovp-skeletonChart' }));
      return;
    }

    if (plantsError && plants.length === 0) {
      page.appendChild(
        PageHeader({
          eyebrow: 'Operations Centre',
          title: 'Solar Plant Operations Centre',
          subtitle: 'Unable to load registered solar plants from backend.',
        })
      );
      page.appendChild(ErrorState({ title: 'Failed to load solar plants', error: plantsError, onRetry: () => loadPlants(true) }));
      return;
    }

    if (!plantsLoading && plants.length === 0) {
      page.appendChild(
        PageHeader({
          eyebrow: 'Operations Centre',
          title: 'Solar Plant Operations Centre',
          subtitle: 'No solar power plants are currently registered.',
        })
      );
      page.appendChild(
        EmptyState({
          icon: 'sun',
          title: 'No solar plants registered',
          description: 'Register a solar facility first to view telemetry, generation forecasts, operational alerts, and recommended actions.',
          action: el(
            'a',
            {
              href: hrefFor('/plants'),
              className: 'btn btn-primary',
              onClick: (e) => { e.preventDefault(); navigate('/plants'); },
            },
            'Register Solar Plant'
          ),
        })
      );
      return;
    }

    const selectedPlant = plants.find((p) => p.plant_id === selectedPlantId) || plants[0] || null;
    const plantReadings = readings.filter((r) => r.plant_id === selectedPlant?.plant_id).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    const plantForecasts = forecasts.filter((f) => f.plant_id === selectedPlant?.plant_id).sort((a, b) => new Date(b.forecast_timestamp) - new Date(a.forecast_timestamp));
    const plantAlerts = alerts
      .filter((a) => a.plant_id === selectedPlant?.plant_id)
      .sort((a, b) => {
        const uDiff = Number(a.status === 'resolved') - Number(b.status === 'resolved');
        if (uDiff !== 0) return uDiff;
        return new Date(b.triggered_at) - new Date(a.triggered_at);
      });

    const latestReading = plantReadings[0] || null;
    const activeAlerts = plantAlerts.filter((a) => a.status !== 'resolved');
    const plantStatus = derivePlantStatus(selectedPlant, latestReading, plantAlerts, { freshnessThresholdHours: settings.readingFreshnessHours });
    const utilizationPercent = computeCapacityUtilizationPercent(selectedPlant, latestReading);
    const todayEnergy = integrateTodayEnergyKwh(plantReadings);
    const attention = derivePlantAttention({
      plant: selectedPlant,
      latestReading,
      plantStatus,
      alerts: plantAlerts,
      forecasts: plantForecasts,
      readingsError: sectionErrors.readings,
      alertsError: sectionErrors.alerts,
      forecastsError: sectionErrors.forecasts,
    });
    const recommendedActions = deriveRecommendedActions({
      plant: selectedPlant,
      latestReading,
      plantStatus,
      alerts: plantAlerts,
      forecasts: plantForecasts,
      readingsError: sectionErrors.readings,
      alertsError: sectionErrors.alerts,
      forecastsError: sectionErrors.forecasts,
    });
    const comparisonSeries = buildPlantComparisonSeries(plantReadings, plantForecasts, 36);
    const operationalEvents = buildPlantOperationalActivity({
      plantId: selectedPlant?.plant_id,
      readings: plantReadings,
      forecasts: plantForecasts,
      alerts: plantAlerts,
      maxItems: 8,
    });
    const highestAlert = activeAlerts[0] || null;
    const encodedId = selectedPlant ? encodeURIComponent(selectedPlant.plant_id) : '';
    const hasPartialErrors = Boolean(sectionErrors.readings || sectionErrors.forecasts || sectionErrors.alerts);

    page.appendChild(
      PageHeader({
        eyebrow: 'Operations Centre',
        title: 'Solar Plant Operations Centre',
        subtitle: 'Real-time operating condition, generation performance, alerts, and next operational actions for the selected plant.',
        actions: el(
          'div',
          { className: 'ovp-headerMeta' },
          lastUpdated ? el('span', { className: 'ovp-updatedTag' }, `Updated ${formatTimestamp(lastUpdated)}`) : null,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              disabled: plantsLoading || telemetryLoading,
              onClick: () => loadPlants(true),
            },
            iconEl('refresh-cw', { size: 14, className: telemetryLoading ? 'spin' : '' }),
            el('span', null, 'Refresh')
          )
        ),
      })
    );

    // Plant selector card
    const plantSelectEl = el(
      'select',
      {
        id: 'overview-plant-select',
        className: 'ovp-selectorSelect',
        value: selectedPlantId,
        onChange: (e) => selectPlant(e.target.value),
      },
      ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_name} (${p.plant_id})`))
    );
    plantSelectEl.value = selectedPlantId;

    page.appendChild(
      el(
        'section',
        { className: 'surface-card ovp-selectorCard', 'aria-label': 'Plant Selection' },
        el(
          'div',
          { className: 'ovp-selectorTop' },
          el(
            'div',
            { className: 'ovp-selectorField' },
            el('label', { for: 'overview-plant-select', className: 'ovp-selectorLabel' }, 'Select Solar Plant'),
            plantSelectEl
          ),
          selectedPlant
            ? el(
                'div',
                { className: 'ovp-plantIdentity' },
                el('h2', { className: 'ovp-plantNameHeading' }, selectedPlant.plant_name),
                el('span', { className: 'mono ovp-plantIdBadge' }, selectedPlant.plant_id)
              )
            : null
        ),
        selectedPlant
          ? el(
              'div',
              { className: 'ovp-specsGrid' },
              el(
                'div',
                { className: 'ovp-specItem' },
                el('span', { className: 'ovp-specLabel' }, 'Installed Capacity'),
                el('span', { className: 'tabular-nums ovp-specValue' }, Number.isFinite(Number(selectedPlant.installed_capacity_mw)) ? `${Number(selectedPlant.installed_capacity_mw).toLocaleString()} MW` : '—')
              ),
              el('div', { className: 'ovp-specItem' }, el('span', { className: 'ovp-specLabel' }, 'Location'), el('span', { className: 'ovp-specValue' }, formatPlantLocation(selectedPlant))),
              el('div', { className: 'ovp-specItem' }, el('span', { className: 'ovp-specLabel' }, 'Plant Type'), el('span', { className: 'ovp-specValue' }, selectedPlant.plant_type || '—')),
              el('div', { className: 'ovp-specItem' }, el('span', { className: 'ovp-specLabel' }, 'Array Geometry'), el('span', { className: 'ovp-specValue' }, formatPlantGeometry(selectedPlant)))
            )
          : null
      )
    );

    // Plant attention banner
    if (attention) {
      page.appendChild(
        el(
          'section',
          { 'aria-label': 'Plant Attention', className: `ovp-attentionBanner ${ATTENTION_TONE_CLASS[attention.tone] || 'ovp-toneNeutral'}` },
          el(
            'div',
            { className: 'ovp-attentionMain' },
            attentionIcon(attention.priority),
            el(
              'div',
              { className: 'ovp-attentionBody' },
              el(
                'div',
                { className: 'ovp-attentionTopLine' },
                el('span', { className: 'ovp-attentionBadge' }, attention.badge),
                el('h2', { className: 'ovp-attentionTitle' }, attention.title)
              ),
              el('p', { className: 'ovp-attentionDetail' }, attention.detail),
              attention.secondary?.length > 0
                ? el('div', { className: 'ovp-secondaryTags' }, ...attention.secondary.map((note) => el('span', { className: 'ovp-secondaryTag' }, note)))
                : null
            )
          )
        )
      );
    }

    if (hasPartialErrors) {
      page.appendChild(
        el(
          'div',
          { className: 'ovp-partialErrorsBar', role: 'status' },
          sectionErrors.readings ? el('span', { className: 'ovp-partialErrorPill' }, `Actual readings failed to load: ${sectionErrors.readings.message || 'API error'}`) : null,
          sectionErrors.forecasts ? el('span', { className: 'ovp-partialErrorPill' }, `Saved forecasts failed to load: ${sectionErrors.forecasts.message || 'API error'}`) : null,
          sectionErrors.alerts ? el('span', { className: 'ovp-partialErrorPill' }, `Plant alerts failed to load: ${sectionErrors.alerts.message || 'API error'}`) : null
        )
      );
    }

    // 4 KPI Cards
    page.appendChild(
      el(
        'section',
        { className: 'ovp-kpiGrid4', 'aria-label': 'Plant Performance Metrics' },
        StatCard({
          label: 'Latest Actual Power',
          loading: telemetryLoading,
          icon: 'zap',
          tone: PLANT_STATUS_TONE[plantStatus.status] || 'accent',
          value: sectionErrors.readings ? 'Unavailable' : latestReading && Number.isFinite(Number(latestReading.actual_power_kw)) ? Number(latestReading.actual_power_kw).toLocaleString() : 'No Reading',
          unit: !sectionErrors.readings && latestReading && Number.isFinite(Number(latestReading.actual_power_kw)) ? 'kW' : undefined,
          trend: plantStatus.status,
          subtext: sectionErrors.readings ? 'Could not retrieve readings for this plant.' : latestReading ? `Recorded ${formatTimestamp(latestReading.timestamp)}` : 'Record an actual reading to measure live plant output.',
        }),
        StatCard({
          label: 'Capacity Utilization',
          loading: telemetryLoading,
          icon: 'gauge',
          tone: utilizationPercent !== null && utilizationPercent >= 25 ? 'success' : 'info',
          value: sectionErrors.readings ? 'Unavailable' : utilizationPercent !== null ? utilizationPercent.toLocaleString() : '—',
          unit: !sectionErrors.readings && utilizationPercent !== null ? '%' : undefined,
          subtext: utilizationPercent !== null && selectedPlant && latestReading
            ? `${Number(latestReading.actual_power_kw).toLocaleString()} kW of ${(Number(selectedPlant.installed_capacity_mw) * 1000).toLocaleString()} kW rated`
            : 'Requires installed capacity (MW) and a valid actual reading.',
        }),
        StatCard({
          label: "Today's Generation",
          loading: telemetryLoading,
          icon: 'sun',
          tone: todayEnergy.canIntegrateEnergy ? 'accent' : 'info',
          value: sectionErrors.readings ? 'Unavailable' : todayEnergy.canIntegrateEnergy && todayEnergy.energyKwh !== null ? todayEnergy.energyKwh.toLocaleString() : 'Unavailable',
          unit: !sectionErrors.readings && todayEnergy.canIntegrateEnergy && todayEnergy.energyKwh !== null ? 'kWh' : undefined,
          subtext: sectionErrors.readings ? 'Readings unavailable for energy integration.' : todayEnergy.reason,
        }),
        StatCard({
          label: 'Active Alerts',
          loading: telemetryLoading,
          icon: 'alert-triangle',
          tone: activeAlerts.length > 0 ? 'danger' : 'success',
          value: sectionErrors.alerts ? 'Unavailable' : String(activeAlerts.length),
          subtext: sectionErrors.alerts
            ? 'Alerts service unreachable.'
            : highestAlert
              ? `${String(highestAlert.severity || 'open').toUpperCase()}: ${highestAlert.message}`
              : 'No unresolved alerts for this plant.',
        })
      )
    );

    // Chart Card
    let chartContent;
    if (comparisonSeries.length === 0) {
      chartContent = el(
        'div',
        { className: 'ovp-chartEmptyBox' },
        el('p', { className: 'ovp-chartEmptyTitle' }, `No telemetry readings or saved forecasts yet for ${selectedPlant?.plant_name}`),
        el('p', { className: 'ovp-chartEmptyDesc' }, 'TEJAS will plot Actual Power (kW) and Modelled Forecast (kW) separately once readings or forecasts are recorded. Missing telemetry is never fabricated.'),
        el(
          'div',
          { className: 'ovp-chartEmptyActions' },
          el('a', { href: hrefFor(`/readings?plant_id=${encodedId}&action=record`), className: 'btn btn-primary btn-sm', onClick: (e) => { e.preventDefault(); navigate(`/readings?plant_id=${encodedId}&action=record`); } }, 'Add First Reading'),
          el('a', { href: hrefFor(`/forecasts?plant_id=${encodedId}`), className: 'btn btn-secondary btn-sm', onClick: (e) => { e.preventDefault(); navigate(`/forecasts?plant_id=${encodedId}`); } }, 'Generate Forecast')
        )
      );
    } else {
      const chartBox = el('div', { className: 'ovp-chartWrap' });
      const series = [];
      if (plantReadings.length > 0) {
        series.push({ key: 'actual_power_kw', name: 'Actual Power (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2.5, dots: true, unit: 'kW' });
      }
      if (plantForecasts.length > 0) {
        series.push({ key: 'predicted_power_kw', name: 'Modelled Forecast (kW)', type: 'line', color: '#38bdf8', strokeWidth: 2, dashed: true, dots: true, unit: 'kW' });
      }
      renderComposedChart(chartBox, comparisonSeries, { height: 275, xKey: 'timeLabel', series });
      chartContent = el(
        'div',
        null,
        plantReadings.length === 0
          ? el(
              'div',
              { className: 'ovp-chartNoticeBar' },
              el('span', null, `No actual generation readings recorded yet for ${selectedPlant?.plant_name}. Displaying saved modelled forecasts only.`),
              el('a', { href: hrefFor(`/readings?plant_id=${encodedId}&action=record`), className: 'btn btn-secondary btn-sm', onClick: (e) => { e.preventDefault(); navigate(`/readings?plant_id=${encodedId}&action=record`); } }, 'Add First Reading')
            )
          : null,
        chartBox
      );
    }

    page.appendChild(
      ChartCard({
        title: 'Generation Performance: Actual vs Forecast',
        subtitle: selectedPlant
          ? `Hourly recorded power (kW) compared with modelled forecast (kW) for ${selectedPlant.plant_name} (${selectedPlant.plant_id}).`
          : 'Hourly recorded power vs modelled forecast',
        loading: telemetryLoading,
        error: sectionErrors.readings && sectionErrors.forecasts ? sectionErrors.readings : null,
        onRetry: () => loadPlants(true),
        height: comparisonSeries.length > 0 ? 300 : 120,
        children: chartContent,
      })
    );

    // Ops Grid
    page.appendChild(
      el(
        'div',
        { className: 'ovp-opsGrid' },
        el(
          'div',
          { className: 'ovp-leftColumn' },
          el(
            'section',
            { className: 'surface-card ovp-panel', 'aria-label': 'Recommended Actions' },
            el('div', { className: 'ovp-panelHeader' }, el('h2', { className: 'ovp-panelTitle' }, 'Recommended Actions'), el('span', { className: 'ovp-panelMeta' }, 'Condition-driven next steps')),
            el(
              'div',
              { className: 'ovp-actionsList' },
              ...recommendedActions.map((act) =>
                el(
                  'div',
                  { className: 'ovp-actionRow' },
                  el('div', { className: 'ovp-actionText' }, el('span', { className: 'ovp-actionReason' }, act.reason)),
                  el(
                    'a',
                    {
                      href: hrefFor(act.to),
                      className: ACTION_VARIANT_CLASS[act.variant] || 'btn btn-secondary btn-sm',
                      onClick: (e) => { e.preventDefault(); navigate(act.to); },
                    },
                    el('span', null, act.label),
                    iconEl('arrow-right', { size: 13 })
                  )
                )
              )
            )
          ),
          el(
            'div',
            { className: 'ovp-snapshotGrid' },
            el(
              'section',
              { className: 'surface-card ovp-panel', 'aria-label': 'Recent Actual Readings' },
              el(
                'div',
                { className: 'ovp-panelHeader' },
                el('h2', { className: 'ovp-panelTitle' }, 'Recent Actual Readings'),
                el('a', { href: hrefFor(`/readings?plant_id=${encodedId}`), className: 'ovp-panelMeta', onClick: (e) => { e.preventDefault(); navigate(`/readings?plant_id=${encodedId}`); } }, 'View all')
              ),
              sectionErrors.readings
                ? el('div', { className: 'ovp-compactEmpty' }, el('span', null, 'Could not load readings for this plant.'))
                : plantReadings.length === 0
                  ? el(
                      'div',
                      { className: 'ovp-compactEmpty' },
                      el('span', null, 'No readings recorded'),
                      el('a', { href: hrefFor(`/readings?plant_id=${encodedId}&action=record`), className: 'btn btn-secondary btn-sm', onClick: (e) => { e.preventDefault(); navigate(`/readings?plant_id=${encodedId}&action=record`); } }, iconEl('activity', { size: 13 }), el('span', null, 'Record'))
                    )
                  : el(
                      'div',
                      { className: 'ovp-compactList' },
                      ...plantReadings.slice(0, 4).map((r) =>
                        el(
                          'div',
                          { className: 'ovp-compactRow' },
                          el('div', { className: 'ovp-compactRowMain' }, el('span', { className: 'tabular-nums ovp-compactRowValue' }, `${Number(r.actual_power_kw).toLocaleString()} kW`), el('span', { className: 'ovp-compactRowSub' }, formatTimestamp(r.timestamp))),
                          el('span', { className: 'ovp-compactRowSub' }, r.source || 'telemetry')
                        )
                      )
                    )
            ),
            el(
              'section',
              { className: 'surface-card ovp-panel', 'aria-label': 'Plant Alerts' },
              el(
                'div',
                { className: 'ovp-panelHeader' },
                el('h2', { className: 'ovp-panelTitle' }, 'Plant Alerts'),
                el('a', { href: hrefFor(`/alerts?plant_id=${encodedId}`), className: 'ovp-panelMeta', onClick: (e) => { e.preventDefault(); navigate(`/alerts?plant_id=${encodedId}`); } }, 'Open Alerts')
              ),
              sectionErrors.alerts
                ? el('div', { className: 'ovp-compactEmpty' }, el('span', null, 'Could not load plant alerts.'))
                : plantAlerts.length === 0
                  ? el('div', { className: 'ovp-compactEmpty' }, el('span', null, 'No alerts recorded for this plant.'))
                  : el(
                      'div',
                      { className: 'ovp-compactList' },
                      ...plantAlerts.slice(0, 4).map((al) =>
                        el(
                          'div',
                          { className: 'ovp-compactRow' },
                          el(
                            'div',
                            { className: 'ovp-compactRowMain' },
                            el('span', { className: 'ovp-compactRowValue' }, al.message || 'Operational alert'),
                            el('span', { className: 'ovp-compactRowSub' }, `${String(al.severity || 'medium').toUpperCase()} · ${al.status || 'open'} · ${formatTimestamp(al.triggered_at)}`)
                          )
                        )
                      )
                    )
            )
          )
        ),
        ActivityFeed({ events: operationalEvents })
      )
    );
  };

  loadPlants(false);

  return {
    destroy: () => {
      destroyed = true;
    },
  };
}
