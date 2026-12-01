import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  Compass,
  Cpu,
  Gauge,
  GitCompareArrows,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Sun,
  Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { getPlantWeather } from '../api/weatherApi';
import { AlertCard } from '../components/alerts/AlertCard';
import { PowerGenerationChart } from '../components/charts/PowerGenerationChart';
import { ActivityFeed } from '../components/dashboard/ActivityFeed';
import { PredictionPerformanceCard } from '../components/dashboard/PredictionPerformanceCard';
import { SolarObservatoryHero } from '../components/dashboard/SolarObservatoryHero';
import { WeatherPanel } from '../components/dashboard/WeatherPanel';
import { PlantCard } from '../components/data-display/PlantCard';
import { StatCard } from '../components/data-display/StatCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { LoadingState } from '../components/feedback/LoadingState';
import { PageHeader } from '../components/layout/PageHeader';
import { useSettings } from '../context/SettingsContext';
import { useDashboardData } from '../hooks/useDashboardData';
import { usePolling } from '../hooks/usePolling';
import { formatTimestamp } from '../utils/date';
import { buildActivityEvents, deriveDashboardSummary } from '../utils/dashboardSelectors';
import styles from './OverviewDashboardPage.module.css';

const DATE_WINDOWS = [
  { key: '24h', label: '24H' },
  { key: '7d', label: '7D' },
  { key: '30d', label: '30D' },
];

const FEATURE_CARDS = [
  {
    title: 'Solar Plant Management',
    description: 'Register and manage multiple solar installations, locations and capacities.',
    action: 'Manage Plants',
    to: '/plants',
    icon: Cpu,
    tone: 'accent',
  },
  {
    title: 'Historical Generation Analysis',
    description:
      'Choose a date, inspect hourly generation in a table and identify the hours with maximum generation.',
    action: 'Explore Historical Data',
    to: '/historical',
    icon: CalendarDays,
    tone: 'info',
  },
  {
    title: 'Future Prediction & Forecasts',
    description:
      'Select a plant, date and hour to retrieve weather forecast data, estimate future electricity generation with the ML model, and manage saved forecasts.',
    action: 'Predict & Manage Forecasts',
    to: '/forecasts',
    icon: CalendarClock,
    tone: 'accent',
  },
  {
    title: 'Performance Comparison',
    description: 'Compare predicted generation with actual generation and identify deviations.',
    action: 'Compare Performance',
    to: '/readings',
    icon: GitCompareArrows,
    tone: 'success',
  },
  {
    title: 'Alerts & Monitoring',
    description: 'View abnormal generation alerts, acknowledge issues and resolve them.',
    action: 'View Alerts',
    to: '/alerts',
    icon: AlertTriangle,
    tone: 'warning',
  },
];

const EXPLORE_STEPS = [
  {
    step: '01',
    label: 'Register or select a solar plant.',
    to: '/plants',
  },
  {
    step: '02',
    label: 'Explore historical generation.',
    to: '/historical',
  },
  {
    step: '03',
    label: 'Generate a future power prediction and save forecasts.',
    to: '/forecasts',
  },
  {
    step: '04',
    label: 'Compare predicted and actual generation.',
    to: '/readings',
  },
  {
    step: '05',
    label: 'Review operational alerts.',
    to: '/alerts',
  },
];

export function OverviewDashboardPage() {
  const { settings } = useSettings();
  const [dateWindow, setDateWindow] = useState(settings.defaultDateWindow || '7d');
  const [selectedPlantId, setSelectedPlantId] = useState('');
  const [extraWeatherByPlant, setExtraWeatherByPlant] = useState({});

  const { data, loading, error, lastUpdated, refresh } = useDashboardData(dateWindow);

  usePolling(() => {
    if (!loading) {
      refresh();
    }
  }, settings.pollingIntervalMs);

  const plantsList = data?.plants || [];

  useEffect(() => {
    if (plantsList.length === 0) {
      if (selectedPlantId) setSelectedPlantId('');
      return;
    }
    if (!selectedPlantId || !plantsList.some((p) => p.plant_id === selectedPlantId)) {
      setSelectedPlantId(plantsList[0].plant_id);
    }
  }, [plantsList, selectedPlantId]);

  const mergedWeatherByPlant = useMemo(
    () => ({ ...(data?.weatherByPlant || {}), ...extraWeatherByPlant }),
    [data?.weatherByPlant, extraWeatherByPlant]
  );

  useEffect(() => {
    if (!selectedPlantId) return;
    if (mergedWeatherByPlant[selectedPlantId]) return;
    let active = true;
    getPlantWeather(selectedPlantId)
      .then((res) => {
        if (active && res?.plant_id) {
          setExtraWeatherByPlant((prev) => ({ ...prev, [res.plant_id]: res }));
        }
      })
      .catch(() => {
        // Non-fatal on overview when a plant weather lookup fails
      });
    return () => {
      active = false;
    };
  }, [selectedPlantId, mergedWeatherByPlant]);

  const summary = useMemo(() => {
    if (!data) return null;
    return deriveDashboardSummary({
      plants: data.plants,
      forecasts: data.forecasts,
      readings: data.readings,
      alerts: data.alerts,
      dateWindow,
      freshnessThresholdHours: settings.readingFreshnessHours,
    });
  }, [data, dateWindow, settings.readingFreshnessHours]);

  const activityEvents = useMemo(() => {
    if (!data) return [];
    return buildActivityEvents(data.forecasts, data.readings, data.alerts, 5);
  }, [data]);

  const systemOk = Boolean(data?.health?.model_loaded && data?.health?.database?.connected);

  const getOverviewBadge = () => {
    if (error) return { tone: 'danger', label: 'API Offline' };
    if (loading && !data) return { tone: 'neutral', label: 'Connecting...' };
    if (systemOk) return { tone: 'success', label: 'Live Telemetry' };
    return { tone: 'warning', label: 'Degraded' };
  };

  const overviewBadge = getOverviewBadge();

  const headerActions = (
    <div className={styles.headerControls}>
      <div className={styles.segmented} role="group" aria-label="Dashboard date range">
        {DATE_WINDOWS.map((win) => (
          <button
            key={win.key}
            type="button"
            className={`${styles.segBtn} ${dateWindow === win.key ? styles.segBtnActive : ''}`}
            onClick={() => setDateWindow(win.key)}
            aria-pressed={dateWindow === win.key}
          >
            {win.label}
          </button>
        ))}
      </div>

      <StatusIndicator
        tone={overviewBadge.tone}
        label={overviewBadge.label}
        title={
          lastUpdated
            ? `Refreshed ${formatTimestamp(lastUpdated)}`
            : `Backend target: ${settings.apiBaseUrl}`
        }
      />

      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={refresh}
        disabled={loading}
      >
        <RefreshCw size={14} className={loading ? 'spin' : ''} />
        <span>Refresh</span>
      </button>
    </div>
  );

  const renderFeatureCardsAndWorkflow = () => (
    <>
      <section className={styles.sectionBlock} aria-label="Core TEJAS Capabilities">
        <div className={styles.sectionHeader}>
          <div>
            <span className="eyebrow">Platform Capabilities</span>
            <h2 className={styles.sectionTitle}>Key Features</h2>
            <p className={styles.sectionSubtitle}>
              Direct access to every TEJAS solar monitoring, forecasting, and diagnostics workflow
            </p>
          </div>
        </div>

        <div className={styles.featureGrid}>
          {FEATURE_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <article key={card.title} className={styles.featureCard}>
                <div className={styles.featureTop}>
                  <div className={`${styles.featureIcon} ${styles[`tone_${card.tone}`] || ''}`}>
                    <Icon size={18} />
                  </div>
                  <h3 className={styles.featureTitle}>{card.title}</h3>
                </div>
                <p className={styles.featureDesc}>{card.description}</p>
                <div className={styles.featureFooter}>
                  <Link to={card.to} className="btn btn-secondary btn-sm">
                    <span>{card.action}</span>
                    <ArrowRight size={13} />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className={styles.explorePanel} aria-label="Explore TEJAS">
        <div className={styles.exploreHeader}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Compass size={17} style={{ color: 'var(--color-accent)' }} />
            <div>
              <h2 className={styles.sectionTitle}>Explore TEJAS</h2>
              <p className={styles.sectionSubtitle}>
                Recommended demonstration sequence from plant setup through prediction and alert triage
              </p>
            </div>
          </div>
        </div>

        <ol className={styles.exploreList}>
          {EXPLORE_STEPS.map((item) => (
            <li key={item.step} className={styles.exploreStep}>
              <Link to={item.to} className={styles.exploreLink}>
                <span className={styles.exploreBadge}>{item.step}</span>
                <span className={styles.exploreLabel}>{item.label}</span>
                <ArrowRight size={13} className={styles.exploreArrow} />
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.explorePanel} aria-label="Solar Site Suitability Highlight">
        <div className={styles.exploreHeader}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Compass size={17} style={{ color: 'var(--color-accent)' }} />
            <div>
              <h2 className={styles.sectionTitle}>Solar Site Suitability &amp; Recommendations</h2>
              <p className={styles.sectionSubtitle}>
                On-demand district screening combining 20-year irradiance, modelled PV yield,
                terrain slope, and optional mapped grid proximity
              </p>
            </div>
          </div>
          <Link to="/site-suitability" className="btn btn-secondary btn-sm">
            <span>Open Site Suitability</span>
            <ArrowRight size={13} />
          </Link>
        </div>
      </section>
    </>
  );

  const renderBody = () => {
    if (loading && !data) {
      return (
        <>
          <LoadingState variant="cards" cards={4} message="Loading Energy Overview..." />
          <div className={styles.heroGrid}>
            <LoadingState variant="chart" message="Loading generation chart..." />
            <LoadingState variant="skeleton" rows={6} message="Loading weather and accuracy..." />
          </div>
        </>
      );
    }

    if (error) {
      return (
        <ErrorState
          title="Failed to load live telemetry from TEJAS backend"
          error={error}
          onRetry={refresh}
        />
      );
    }

    if (!data || data.plants.length === 0) {
      return (
        <>
          <section className={styles.welcomeCard} aria-label="Welcome to TEJAS">
            <div>
              <span className="eyebrow">Solar Energy Intelligence</span>
              <h2 className={styles.welcomeTitle}>TEJAS Solar Intelligence Platform</h2>
              <p className={styles.welcomeSubtitle}>
                Monitor solar energy generation, analyse historical performance, predict future
                output and identify operational deviations.
              </p>
            </div>
          </section>

          <EmptyState
            icon={Cpu}
            title="No solar plants registered"
            description="Register at least one solar plant to begin tracking generation readings, forecasts, weather, and deviation alerts."
            action={
              <Link to="/plants" className="btn btn-primary">
                <span>Go to Plants</span>
                <ArrowRight size={15} />
              </Link>
            }
          />

          {renderFeatureCardsAndWorkflow()}
        </>
      );
    }

    const activePlantId =
      selectedPlantId && data.plants.some((p) => p.plant_id === selectedPlantId)
        ? selectedPlantId
        : data.plants[0].plant_id;

    const selectedPlant =
      data.plants.find((p) => p.plant_id === activePlantId) || data.plants[0];

    const selectedPlantCard = summary.plantCards.find(
      (item) => item.plant.plant_id === activePlantId
    );

    const activeWeatherEntry =
      mergedWeatherByPlant[activePlantId] ||
      Object.values(mergedWeatherByPlant)[0] ||
      null;

    const utilizationPct =
      summary.currentGenerationKw !== null && summary.totalCapacityKw > 0
        ? `${((summary.currentGenerationKw / summary.totalCapacityKw) * 100).toFixed(1)}% cap`
        : null;

    const residualLabel =
      summary.netResidualKw !== null
        ? `${summary.netResidualKw >= 0 ? '+' : ''}${summary.netResidualKw.toLocaleString()} kW vs pred`
        : null;

    const deviationTone =
      summary.highSeverityActive > 0
        ? 'danger'
        : summary.activeAlertsCount > 0
        ? 'warning'
        : 'success';

    const deviationHeadline = summary.activeAlertsCount > 0 ? 'Deviation Active' : 'Nominal';

    return (
      <>
        {/* A. Welcome Section & Plant Selector */}
        <section className={styles.welcomeCard} aria-label="Welcome to TEJAS">
          <div className={styles.welcomeMain}>
            <span className="eyebrow">Solar Energy Management &amp; ML Forecasting</span>
            <h2 className={styles.welcomeTitle}>TEJAS Solar Intelligence Platform</h2>
            <p className={styles.welcomeSubtitle}>
              Monitor solar energy generation, analyse historical performance, predict future
              output and identify operational deviations.
            </p>
          </div>

          <div className={styles.welcomeControls}>
            <div className={styles.selectorWrap}>
              <label htmlFor="overview-plant-select" className={styles.selectorLabel}>
                Active Solar Plant
              </label>
              <select
                id="overview-plant-select"
                aria-label="Select solar plant"
                className="select-field"
                value={activePlantId}
                onChange={(e) => setSelectedPlantId(e.target.value)}
              >
                {data.plants.map((plant) => (
                  <option key={plant.plant_id} value={plant.plant_id}>
                    {plant.plant_id} — {plant.plant_name} · {plant.installed_capacity_mw} MW
                  </option>
                ))}
              </select>
            </div>

            {selectedPlant ? (
              <div className={styles.selectedPlantMeta}>
                <span>
                  Capacity:{' '}
                  <strong>
                    {(Number(selectedPlant.installed_capacity_mw) * 1000).toLocaleString()} kW
                  </strong>{' '}
                  ({selectedPlant.installed_capacity_mw} MW)
                </span>
                <span>
                  Coordinates: {Number(selectedPlant.latitude).toFixed(3)}°,{' '}
                  {Number(selectedPlant.longitude).toFixed(3)}°
                </span>
                <span>
                  Latest reading:{' '}
                  {selectedPlantCard?.currentPowerKw !== null &&
                  selectedPlantCard?.currentPowerKw !== undefined
                    ? `${selectedPlantCard.currentPowerKw.toLocaleString()} kW`
                    : 'No reading in window'}
                </span>
              </div>
            ) : null}

            <div className={styles.welcomeActions}>
              <Link
                to={`/historical?plant_id=${encodeURIComponent(activePlantId)}`}
                className="btn btn-secondary btn-sm"
              >
                <CalendarDays size={13} />
                <span>Historical Data</span>
              </Link>
              <Link
                to={`/forecasts?plant_id=${encodeURIComponent(activePlantId)}`}
                className="btn btn-primary btn-sm"
              >
                <Sparkles size={13} />
                <span>Predict Future Power</span>
              </Link>
              <Link to="/site-suitability" className="btn btn-secondary btn-sm">
                <Compass size={13} />
                <span>Site Suitability</span>
              </Link>
            </div>
          </div>
        </section>

        {/* B. Key Performance Indicators */}
        <section className={`grid-kpis ${styles.kpiRail5}`} aria-label="Key Performance Indicators">
          <StatCard
            label="Total Registered Plants"
            value={data.plants.length}
            subtext={`${summary.reportingPlantsCount} plant${
              summary.reportingPlantsCount === 1 ? '' : 's'
            } with recent readings`}
            icon={Cpu}
            tone="neutral"
            loading={loading}
          />

          <StatCard
            label="Total Installed Capacity"
            value={summary.totalCapacityKw.toLocaleString()}
            unit="kW"
            trend={`${summary.totalCapacityMw} MW`}
            subtext={`${data.plants.length} registered solar installations`}
            icon={Gauge}
            tone="success"
            loading={loading}
          />

          <StatCard
            label="Current Generation"
            value={
              summary.currentGenerationKw !== null
                ? summary.currentGenerationKw.toLocaleString(undefined, { maximumFractionDigits: 1 })
                : '—'
            }
            unit={summary.currentGenerationKw !== null ? 'kW' : undefined}
            trend={utilizationPct}
            subtext={
              summary.reportingPlantsCount > 0
                ? `Reported by ${summary.reportingPlantsCount} of ${data.plants.length} plants`
                : 'No actual readings recorded yet'
            }
            icon={Sun}
            tone="accent"
            highlight
            loading={loading}
          />

          <StatCard
            label="Predicted Generation"
            value={
              summary.predictedGenerationKw !== null
                ? summary.predictedGenerationKw.toLocaleString(undefined, {
                    maximumFractionDigits: 1,
                  })
                : '—'
            }
            unit={summary.predictedGenerationKw !== null ? 'kW' : undefined}
            trend={residualLabel}
            subtext={
              summary.forecastPlantsCount > 0
                ? `ML forecasts across ${summary.forecastPlantsCount} plants`
                : 'No saved forecasts yet'
            }
            icon={Zap}
            tone="info"
            loading={loading}
          />

          <StatCard
            label="Performance / Deviation"
            value={deviationHeadline}
            trend={
              summary.accuracy.maeKw !== null ? `MAE ${summary.accuracy.maeKw} kW` : 'No matched pairs'
            }
            subtext={`${summary.openAlertsCount} open • ${summary.activeAlertsCount} active alert${
              summary.activeAlertsCount === 1 ? '' : 's'
            }`}
            icon={summary.activeAlertsCount > 0 ? ShieldAlert : Activity}
            tone={deviationTone}
            loading={loading}
          />
        </section>

        {/* C & D. Main Feature Cards + Explore TEJAS Demonstration Sequence */}
        {renderFeatureCardsAndWorkflow()}

        {/* Live Solar Observatory Stage */}
        <SolarObservatoryHero
          summary={summary}
          plantsCount={data.plants.length}
          weatherEntry={activeWeatherEntry}
          dateWindow={dateWindow}
        />

        {/* Full-bleed Generation Curve + Atmospheric & SVR Alignment Band */}
        <div className={styles.heroGrid}>
          <PowerGenerationChart
            data={summary.generationSeries}
            dateWindow={dateWindow}
            onChangeWindow={setDateWindow}
            loading={loading}
            error={error}
            onRetry={refresh}
          />

          <div className={styles.sideStack}>
            <WeatherPanel
              weatherByPlant={mergedWeatherByPlant}
              selectedPlantId={activePlantId}
              onSelectPlant={setSelectedPlantId}
            />
            <PredictionPerformanceCard summary={summary} comparison={data.comparison} />
          </div>
        </div>

        {/* Fleet Horizon Matrix + Alerts & Activity Stream */}
        <div className={styles.bottomGrid}>
          <section className={styles.bandPanel}>
            <div className={styles.sectionHeader}>
              <div>
                <span className="eyebrow">Fleet Telemetry Matrix</span>
                <h2 className={styles.sectionTitle}>Plant Performance</h2>
                <p className={styles.sectionSubtitle}>
                  Data availability &amp; generation summary from recorded readings (not live SCADA telemetry)
                </p>
              </div>
              <Link to="/plants" className={styles.sectionLink}>
                <span>All Plants</span>
                <ArrowRight size={13} />
              </Link>
            </div>

            <div className={styles.plantsGrid}>
              {summary.plantCards.map((item) => (
                <PlantCard
                  key={item.plant.plant_id}
                  plant={item.plant}
                  currentPowerKw={item.currentPowerKw}
                  latestReadingTimestamp={item.latestReadingTimestamp}
                  status={item.status}
                  statusReason={item.reason}
                  activeAlertCount={item.activeAlertCount}
                />
              ))}
            </div>
          </section>

          <div className={styles.sideStack}>
            <section className={styles.bandPanel}>
              <div className={styles.sectionHeader}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <AlertTriangle size={15} style={{ color: 'var(--color-accent)' }} />
                  <div>
                    <h2 className={styles.sectionTitle}>Recent Alerts</h2>
                    <p className={styles.sectionSubtitle}>Active residual & deviation events</p>
                  </div>
                </div>
                <Link to="/alerts" className={styles.sectionLink}>
                  <span>View all alerts</span>
                  <ArrowRight size={13} />
                </Link>
              </div>

              {data.alerts.length === 0 ? (
                <EmptyState
                  title="No alerts recorded"
                  description="All monitored plants are operating within configured deviation thresholds."
                />
              ) : (
                <div className={styles.alertsList}>
                  {data.alerts.slice(0, 3).map((alert) => (
                    <AlertCard key={alert.id} alert={alert} />
                  ))}
                </div>
              )}
            </section>

            <ActivityFeed events={activityEvents} />
          </div>
        </div>
      </>
    );
  };

  return (
    <div className={styles.root}>
      <PageHeader
        eyebrow="SECTOR 01 · SOLAR OBSERVATORY"
        title="Energy Overview"
        subtitle="Real-time fleet solar output, ML forecast alignment, atmospheric radiation telemetry, and anomaly protection."
        actions={headerActions}
      />
      {renderBody()}
    </div>
  );
}
