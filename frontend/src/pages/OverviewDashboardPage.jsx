import { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Gauge,
  Info,
  RefreshCw,
  Sun,
  WifiOff,
  Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartCard } from '../components/charts/ChartCard';
import { ActivityFeed } from '../components/dashboard/ActivityFeed';
import { StatCard } from '../components/data-display/StatCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { FieldHelp, HelpPanel } from '../components/help';
import { PageHeader } from '../components/layout/PageHeader';
import { useDashboardData } from '../hooks/useDashboardData';
import { formatTimestamp } from '../utils/date';
import {
  PLANT_STATUS_TONE,
  buildPlantComparisonSeries,
  buildPlantOperationalActivity,
  computeCapacityUtilizationPercent,
  derivePlantAttention,
  derivePlantStatus,
  deriveRecommendedActions,
  integrateTodayEnergyKwh,
} from '../utils/dashboardSelectors';
import styles from './OverviewDashboardPage.module.css';

const ATTENTION_TONE_CLASS = {
  danger: styles.toneDanger,
  warning: styles.toneWarning,
  info: styles.toneInfo,
  success: styles.toneSuccess,
  neutral: styles.toneNeutral,
};

const ACTION_VARIANT_CLASS = {
  primary: 'btn btn-primary btn-sm',
  secondary: 'btn btn-secondary btn-sm',
  ghost: 'btn btn-ghost btn-sm',
};

function AttentionIcon({ priority }) {
  if (priority === 'telemetry_offline') return <WifiOff size={20} className={styles.attentionIcon} />;
  if (priority === 'active_alerts' || priority === 'stale_readings') {
    return <AlertTriangle size={20} className={styles.attentionIcon} />;
  }
  if (priority === 'normal') return <CheckCircle2 size={20} className={styles.attentionIcon} />;
  return <Info size={20} className={styles.attentionIcon} />;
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
  const hasAzimuth =
    plant.azimuth !== null && plant.azimuth !== undefined && Number.isFinite(Number(plant.azimuth));
  if (!hasTilt && !hasAzimuth) return 'Not specified';
  const parts = [];
  if (hasTilt) parts.push(`Tilt ${Number(plant.tilt)}°`);
  if (hasAzimuth) parts.push(`Azimuth ${Number(plant.azimuth)}°`);
  return parts.join(' · ');
}

function ComparisonTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  const actualVal = point?.actual_power_kw;
  const forecastVal = point?.predicted_power_kw;

  return (
    <div className={styles.tooltip}>
      <div className={styles.tooltipTitle}>{point?.timeLabel || label}</div>
      <div className={styles.tooltipRow}>
        <span>Actual Power</span>
        <strong className="tabular-nums">
          {actualVal !== null && actualVal !== undefined
            ? `${Number(actualVal).toLocaleString()} kW`
            : 'Not recorded'}
        </strong>
      </div>
      <div className={styles.tooltipRow}>
        <span>Modelled Forecast</span>
        <strong className="tabular-nums">
          {forecastVal !== null && forecastVal !== undefined
            ? `${Number(forecastVal).toLocaleString()} kW`
            : 'No forecast'}
        </strong>
      </div>
    </div>
  );
}

export function OverviewDashboardPage() {
  const {
    plants,
    selectedPlantId,
    selectedPlant,
    selectPlant,
    readings,
    forecasts,
    alerts,
    plantsLoading,
    telemetryLoading,
    plantsError,
    sectionErrors,
    lastUpdated,
    refresh,
  } = useDashboardData();

  const plantReadings = useMemo(() => {
    if (!selectedPlantId) return [];
    return readings
      .filter((r) => r.plant_id === selectedPlantId)
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [readings, selectedPlantId]);

  const plantForecasts = useMemo(() => {
    if (!selectedPlantId) return [];
    return forecasts
      .filter((f) => f.plant_id === selectedPlantId)
      .sort(
        (a, b) =>
          new Date(b.forecast_timestamp).getTime() - new Date(a.forecast_timestamp).getTime()
      );
  }, [forecasts, selectedPlantId]);

  const plantAlerts = useMemo(() => {
    if (!selectedPlantId) return [];
    return alerts
      .filter((a) => a.plant_id === selectedPlantId)
      .sort((a, b) => {
        const unresolvedDiff =
          Number(a.status === 'resolved') - Number(b.status === 'resolved');
        if (unresolvedDiff !== 0) return unresolvedDiff;
        return new Date(b.triggered_at).getTime() - new Date(a.triggered_at).getTime();
      });
  }, [alerts, selectedPlantId]);

  const latestReading = plantReadings[0] || null;
  const activeAlerts = useMemo(
    () => plantAlerts.filter((a) => a.status !== 'resolved'),
    [plantAlerts]
  );

  const plantStatus = useMemo(
    () => derivePlantStatus(selectedPlant, latestReading, plantAlerts),
    [selectedPlant, latestReading, plantAlerts]
  );

  const utilizationPercent = useMemo(
    () => computeCapacityUtilizationPercent(selectedPlant, latestReading),
    [selectedPlant, latestReading]
  );

  const todayEnergy = useMemo(
    () => integrateTodayEnergyKwh(plantReadings),
    [plantReadings]
  );

  const attention = useMemo(
    () =>
      derivePlantAttention({
        plant: selectedPlant,
        latestReading,
        plantStatus,
        alerts: plantAlerts,
        forecasts: plantForecasts,
        readingsError: sectionErrors.readings,
        alertsError: sectionErrors.alerts,
        forecastsError: sectionErrors.forecasts,
      }),
    [
      selectedPlant,
      latestReading,
      plantStatus,
      plantAlerts,
      plantForecasts,
      sectionErrors.readings,
      sectionErrors.alerts,
      sectionErrors.forecasts,
    ]
  );

  const recommendedActions = useMemo(
    () =>
      deriveRecommendedActions({
        plant: selectedPlant,
        latestReading,
        plantStatus,
        alerts: plantAlerts,
        forecasts: plantForecasts,
        readingsError: sectionErrors.readings,
        alertsError: sectionErrors.alerts,
        forecastsError: sectionErrors.forecasts,
      }),
    [
      selectedPlant,
      latestReading,
      plantStatus,
      plantAlerts,
      plantForecasts,
      sectionErrors.readings,
      sectionErrors.alerts,
      sectionErrors.forecasts,
    ]
  );

  const comparisonSeries = useMemo(
    () => buildPlantComparisonSeries(plantReadings, plantForecasts, 36),
    [plantReadings, plantForecasts]
  );

  const operationalEvents = useMemo(
    () =>
      buildPlantOperationalActivity({
        plantId: selectedPlantId,
        readings: plantReadings,
        forecasts: plantForecasts,
        alerts: plantAlerts,
        maxItems: 8,
      }),
    [selectedPlantId, plantReadings, plantForecasts, plantAlerts]
  );

  const highestSeverityAlert = activeAlerts[0] || null;
  const encodedPlantId = selectedPlant ? encodeURIComponent(selectedPlant.plant_id) : '';
  const hasPartialErrors = Boolean(
    sectionErrors.readings || sectionErrors.forecasts || sectionErrors.alerts
  );

  if (plantsLoading && plants.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader
          eyebrow="Operations Centre"
          title="Solar Plant Operations Centre"
          subtitle="Loading registered solar plants and live telemetry..."
        />
        <div className={`skeleton ${styles.skeletonBand}`} />
        <div className={styles.kpiGrid4}>
          <StatCard label="Latest Actual Power" loading />
          <StatCard label="Capacity Utilization" loading />
          <StatCard label="Today's Generation" loading />
          <StatCard label="Active Alerts" loading />
        </div>
        <div className={`skeleton ${styles.skeletonChart}`} />
      </div>
    );
  }

  if (plantsError && plants.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader
          eyebrow="Operations Centre"
          title="Solar Plant Operations Centre"
          subtitle="Check how your solar plant is performing today and what actions may be needed."
        />
        <ErrorState
          title="Failed to load solar plants"
          message="We couldn't load your registered solar plants. Check your connection and try again."
          error={plantsError}
          onRetry={refresh}
        />
      </div>
    );
  }

  if (!plantsLoading && plants.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader
          eyebrow="Operations Centre"
          title="Solar Plant Operations Centre"
          subtitle="Get started by adding your first solar plant."
        />
        <EmptyState
          icon={Sun}
          title="No solar plants registered"
          description="You haven't added any solar power sites yet."
          whyItMatters="TEJAS needs at least one plant location and size before tracking generation, creating forecasts, or checking alerts."
          nextStep="Click Register Solar Plant to add your first facility in about a minute."
          action={
            <Link to="/plants" className="btn btn-primary">
              Register Solar Plant
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        eyebrow="Operations Centre"
        title="Solar Plant Operations Centre"
        subtitle="See current electricity output, capacity usage, forecasts, and recommended actions for your selected solar plant."
        actions={
          <div className={styles.headerMeta}>
            {lastUpdated ? (
              <span className={styles.updatedTag}>Updated {formatTimestamp(lastUpdated)}</span>
            ) : null}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={refresh}
              disabled={plantsLoading || telemetryLoading}
              title="Reload the latest plant information, readings, forecasts, and alerts"
            >
              <RefreshCw size={14} />
              Refresh
            </button>
          </div>
        }
      />

      <HelpPanel
        storageKey="tejas.help.overview"
        title="How This Overview Works"
        summary="This screen gives you a clear health check for one solar plant at a time, without requiring solar or technical expertise."
        needs="At least one registered solar plant in Solar Plants."
        firstAction="Pick a plant from the dropdown list directly below."
        outcome="You will see current electricity output, today's total energy, any active alerts, and suggested next steps."
      />

      {/* Plant Selector & Real Specifications */}
      <section className={`surface-card ${styles.selectorCard}`} aria-label="Plant Selection">
        <div className={styles.selectorTop}>
          <div className={styles.selectorField}>
            <label htmlFor="overview-plant-select" className={styles.selectorLabel}>
              Select Solar Plant
            </label>
            <select
              id="overview-plant-select"
              className={styles.selectorSelect}
              value={selectedPlantId}
              onChange={(e) => selectPlant(e.target.value)}
            >
              {plants.map((plant) => (
                <option key={plant.plant_id} value={plant.plant_id}>
                  {plant.plant_name} ({plant.plant_id})
                </option>
              ))}
            </select>
            <FieldHelp description="All cards, charts, alerts, and actions below automatically update for the plant you choose here." />
          </div>

          {selectedPlant ? (
            <div className={styles.plantIdentity}>
              <h2 className={styles.plantNameHeading}>{selectedPlant.plant_name}</h2>
              <span className={`mono ${styles.plantIdBadge}`}>{selectedPlant.plant_id}</span>
            </div>
          ) : null}
        </div>

        {selectedPlant ? (
          <div className={styles.specsGrid}>
            <div className={styles.specItem}>
              <span className={styles.specLabel}>Installed Capacity</span>
              <span className={`tabular-nums ${styles.specValue}`}>
                {Number.isFinite(Number(selectedPlant.installed_capacity_mw))
                  ? `${Number(selectedPlant.installed_capacity_mw).toLocaleString()} MW`
                  : '—'}
              </span>
            </div>
            <div className={styles.specItem}>
              <span className={styles.specLabel}>Location</span>
              <span className={styles.specValue}>{formatPlantLocation(selectedPlant)}</span>
            </div>
            <div className={styles.specItem}>
              <span className={styles.specLabel}>Plant Type</span>
              <span className={styles.specValue}>{selectedPlant.plant_type || '—'}</span>
            </div>
            <div className={styles.specItem}>
              <span className={styles.specLabel}>Array Geometry</span>
              <span className={styles.specValue}>{formatPlantGeometry(selectedPlant)}</span>
            </div>
          </div>
        ) : null}
      </section>

      {/* A. Prioritized Plant Attention Banner */}
      {attention ? (
        <section
          aria-label="Plant Attention"
          className={`${styles.attentionBanner} ${
            ATTENTION_TONE_CLASS[attention.tone] || styles.toneNeutral
          }`}
        >
          <div className={styles.attentionMain}>
            <AttentionIcon priority={attention.priority} />
            <div className={styles.attentionBody}>
              <div className={styles.attentionTopLine}>
                <span className={styles.attentionBadge}>{attention.badge}</span>
                <h2 className={styles.attentionTitle}>{attention.title}</h2>
              </div>
              <p className={styles.attentionDetail}>{attention.detail}</p>
              {attention.secondary?.length > 0 ? (
                <div className={styles.secondaryTags}>
                  {attention.secondary.map((note) => (
                    <span key={note} className={styles.secondaryTag}>
                      {note}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {hasPartialErrors ? (
        <div className={styles.partialErrorsBar} role="status">
          {sectionErrors.readings ? (
            <span className={styles.partialErrorPill}>
              Actual readings failed to load: {sectionErrors.readings.message || 'API error'}
            </span>
          ) : null}
          {sectionErrors.forecasts ? (
            <span className={styles.partialErrorPill}>
              Saved forecasts failed to load: {sectionErrors.forecasts.message || 'API error'}
            </span>
          ) : null}
          {sectionErrors.alerts ? (
            <span className={styles.partialErrorPill}>
              Plant alerts failed to load: {sectionErrors.alerts.message || 'API error'}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* B. Four Meaningful Operational Metrics */}
      <section className={styles.kpiGrid4} aria-label="Plant Performance Metrics">
        <StatCard
          label="Latest Actual Power"
          loading={telemetryLoading}
          icon={Zap}
          tone={PLANT_STATUS_TONE[plantStatus.status] || 'accent'}
          value={
            sectionErrors.readings
              ? 'Unavailable'
              : latestReading && Number.isFinite(Number(latestReading.actual_power_kw))
                ? Number(latestReading.actual_power_kw).toLocaleString()
                : 'No Reading'
          }
          unit={
            !sectionErrors.readings &&
            latestReading &&
            Number.isFinite(Number(latestReading.actual_power_kw))
              ? 'kW'
              : undefined
          }
          trend={
            <StatusIndicator
              tone={PLANT_STATUS_TONE[plantStatus.status] || 'neutral'}
              label={plantStatus.status}
            />
          }
          subtext={
            sectionErrors.readings
              ? 'Could not retrieve readings for this plant.'
              : latestReading
                ? `Recorded ${formatTimestamp(latestReading.timestamp)}`
                : 'No generation data has been recorded for this plant yet.'
          }
          helpText="Latest electricity output measured at the plant in kilowatts (kW)."
          helpDetailsTitle="Understanding Actual Power"
          helpDetails="Kilowatts (kW) measure instantaneous power being produced right now (1,000 kW = 1 MW). Record a reading under Generation if none appears."
        />

        <StatCard
          label="Capacity Utilization"
          loading={telemetryLoading}
          icon={Gauge}
          tone={utilizationPercent !== null && utilizationPercent >= 25 ? 'success' : 'info'}
          value={
            sectionErrors.readings
              ? 'Unavailable'
              : utilizationPercent !== null
                ? utilizationPercent.toLocaleString()
                : '—'
          }
          unit={!sectionErrors.readings && utilizationPercent !== null ? '%' : undefined}
          subtext={
            utilizationPercent !== null && selectedPlant && latestReading
              ? `${Number(latestReading.actual_power_kw).toLocaleString()} kW of ${(
                  Number(selectedPlant.installed_capacity_mw) * 1000
                ).toLocaleString()} kW rated`
              : 'Requires installed capacity (MW) and a valid actual reading.'
          }
          helpText="Shows how much of your plant's installed power capacity is currently being used."
          helpDetailsTitle="Understanding Capacity Utilization"
          helpDetails="At night or under heavy cloud cover, utilization is low or 0%. Around clear noon sun, higher percentages indicate strong plant output."
        />

        <StatCard
          label="Today's Generation"
          loading={telemetryLoading}
          icon={Sun}
          tone={todayEnergy.canIntegrateEnergy ? 'accent' : 'info'}
          value={
            sectionErrors.readings
              ? 'Unavailable'
              : todayEnergy.canIntegrateEnergy && todayEnergy.energyKwh !== null
                ? todayEnergy.energyKwh.toLocaleString()
                : 'Unavailable'
          }
          unit={
            !sectionErrors.readings &&
            todayEnergy.canIntegrateEnergy &&
            todayEnergy.energyKwh !== null
              ? 'kWh'
              : undefined
          }
          subtext={
            sectionErrors.readings
              ? 'Readings unavailable for energy integration.'
              : todayEnergy.reason
          }
          helpText="Total electrical energy produced today in kilowatt-hours (kWh)."
          helpDetailsTitle="How Today's Energy Is Calculated"
          helpDetails="TEJAS calculates energy across time when at least two timestamped readings are recorded today, rather than guessing energy from a single number."
        />

        <StatCard
          label="Active Alerts"
          loading={telemetryLoading}
          icon={AlertTriangle}
          tone={activeAlerts.length > 0 ? 'danger' : 'success'}
          value={sectionErrors.alerts ? 'Unavailable' : String(activeAlerts.length)}
          subtext={
            sectionErrors.alerts
              ? 'Alerts service unreachable.'
              : highestSeverityAlert
                ? `${String(highestSeverityAlert.severity || 'open').toUpperCase()}: ${highestSeverityAlert.message}`
                : 'No unresolved alerts for this plant.'
          }
          helpText="Open warnings flagged when actual output dropped well below expected generation."
          helpDetailsTitle="What Alerts Mean"
          helpDetails="Active alerts highlight potential inverter trips, shading, or sensor discrepancies that should be reviewed in Monitoring & Analytics."
        />
      </section>

      {/* C. Generation Performance Chart */}
      <ChartCard
        title="Generation Performance: Actual vs Forecast"
        subtitle={
          selectedPlant
            ? `Hourly recorded power (kW) compared with modelled forecast (kW) for ${selectedPlant.plant_name} (${selectedPlant.plant_id}).`
            : 'Hourly recorded power vs modelled forecast'
        }
        guide="Amber area = actual electricity produced at the plant. Dashed blue line = estimated forecast. Missing hours stay blank rather than filled with guesses."
        loading={telemetryLoading}
        error={
          sectionErrors.readings && sectionErrors.forecasts ? sectionErrors.readings : null
        }
        onRetry={refresh}
        height={comparisonSeries.length > 0 ? 300 : 120}
      >
        {comparisonSeries.length === 0 ? (
          <div className={styles.chartEmptyBox}>
            <p className={styles.chartEmptyTitle}>
              No telemetry readings or saved forecasts yet for {selectedPlant?.plant_name}
            </p>
            <p className={styles.chartEmptyDesc}>
              TEJAS will plot Actual Power (kW) and Modelled Forecast (kW) separately once readings
              or forecasts are recorded. Missing telemetry is never fabricated.
            </p>
            <div className={styles.chartEmptyActions}>
              <Link
                to={`/readings?plant_id=${encodedPlantId}&action=record`}
                className="btn btn-primary btn-sm"
              >
                Add First Reading
              </Link>
              <Link to={`/forecasts?plant_id=${encodedPlantId}`} className="btn btn-secondary btn-sm">
                Generate Forecast
              </Link>
            </div>
          </div>
        ) : (
          <div>
            {plantReadings.length === 0 ? (
              <div className={styles.chartNoticeBar}>
                <span>
                  No actual generation readings recorded yet for {selectedPlant?.plant_name}.
                  Displaying saved modelled forecasts only.
                </span>
                <Link
                  to={`/readings?plant_id=${encodedPlantId}&action=record`}
                  className="btn btn-secondary btn-sm"
                >
                  Add First Reading
                </Link>
              </div>
            ) : null}

            <div className={styles.chartWrap}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={comparisonSeries}
                  margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.14)" />
                  <XAxis
                    dataKey="timeLabel"
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                    tickLine={false}
                    axisLine={{ stroke: 'rgba(148, 163, 184, 0.2)' }}
                  />
                  <YAxis
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    unit=" kW"
                  />
                  <Tooltip content={<ComparisonTooltip />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {plantReadings.length > 0 ? (
                    <Area
                      type="monotone"
                      dataKey="actual_power_kw"
                      name="Actual Power (kW)"
                      stroke="#f59e0b"
                      strokeWidth={2.5}
                      fill="rgba(245, 158, 11, 0.18)"
                      connectNulls={false}
                      dot={{ r: 3 }}
                      activeDot={{ r: 5 }}
                    />
                  ) : null}
                  {plantForecasts.length > 0 ? (
                    <Line
                      type="monotone"
                      dataKey="predicted_power_kw"
                      name="Modelled Forecast (kW)"
                      stroke="#38bdf8"
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      connectNulls={false}
                      dot={{ r: 2.5 }}
                    />
                  ) : null}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </ChartCard>

      {/* D & E. Recommended Actions + Compact Plant Snapshots + Operational Activity */}
      <div className={styles.opsGrid}>
        <div className={styles.leftColumn}>
          <section className={`surface-card ${styles.panel}`} aria-label="Recommended Actions">
            <div className={styles.panelHeader}>
              <h2 className={styles.panelTitle}>Recommended Actions</h2>
              <span className={styles.panelMeta}>Condition-driven next steps</span>
            </div>

            <div className={styles.actionsList}>
              {recommendedActions.map((action) => (
                <div key={action.id} className={styles.actionRow}>
                  <div className={styles.actionText}>
                    <span className={styles.actionReason}>{action.reason}</span>
                  </div>
                  <Link
                    to={action.to}
                    className={ACTION_VARIANT_CLASS[action.variant] || 'btn btn-secondary btn-sm'}
                  >
                    {action.label}
                    <ArrowRight size={13} />
                  </Link>
                </div>
              ))}
            </div>
          </section>

          <div className={styles.snapshotGrid}>
            <section className={`surface-card ${styles.panel}`} aria-label="Recent Actual Readings">
              <div className={styles.panelHeader}>
                <h2 className={styles.panelTitle}>Recent Actual Readings</h2>
                <Link to={`/readings?plant_id=${encodedPlantId}`} className={styles.panelMeta}>
                  View all
                </Link>
              </div>

              {sectionErrors.readings ? (
                <div className={styles.compactEmpty}>
                  <span>Could not load readings for this plant.</span>
                </div>
              ) : plantReadings.length === 0 ? (
                <div className={styles.compactEmpty}>
                  <span>No readings recorded</span>
                  <Link
                    to={`/readings?plant_id=${encodedPlantId}&action=record`}
                    className="btn btn-secondary btn-sm"
                  >
                    <Activity size={13} />
                    Record
                  </Link>
                </div>
              ) : (
                <div className={styles.compactList}>
                  {plantReadings.slice(0, 4).map((r) => (
                    <div key={r.id ?? r.timestamp} className={styles.compactRow}>
                      <div className={styles.compactRowMain}>
                        <span className={`tabular-nums ${styles.compactRowValue}`}>
                          {Number(r.actual_power_kw).toLocaleString()} kW
                        </span>
                        <span className={styles.compactRowSub}>{formatTimestamp(r.timestamp)}</span>
                      </div>
                      <span className={styles.compactRowSub}>{r.source || 'telemetry'}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className={`surface-card ${styles.panel}`} aria-label="Plant Alerts">
              <div className={styles.panelHeader}>
                <h2 className={styles.panelTitle}>Plant Alerts</h2>
                <Link to={`/alerts?plant_id=${encodedPlantId}`} className={styles.panelMeta}>
                  Open Alerts
                </Link>
              </div>

              {sectionErrors.alerts ? (
                <div className={styles.compactEmpty}>
                  <span>Could not load plant alerts.</span>
                </div>
              ) : plantAlerts.length === 0 ? (
                <div className={styles.compactEmpty}>
                  <span>No alerts recorded for this plant.</span>
                </div>
              ) : (
                <div className={styles.compactList}>
                  {plantAlerts.slice(0, 4).map((alert) => (
                    <div key={alert.id ?? alert.triggered_at} className={styles.compactRow}>
                      <div className={styles.compactRowMain}>
                        <span className={styles.compactRowValue}>
                          {alert.message || 'Operational alert'}
                        </span>
                        <span className={styles.compactRowSub}>
                          {String(alert.severity || 'medium').toUpperCase()} ·{' '}
                          {alert.status || 'open'} · {formatTimestamp(alert.triggered_at)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>

        <ActivityFeed events={operationalEvents} />
      </div>
    </div>
  );
}
