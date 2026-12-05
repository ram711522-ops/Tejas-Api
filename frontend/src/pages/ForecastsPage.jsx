import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Eye,
  Gauge,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { deleteForecast, fetchAllForecastsInRange } from '../api/forecastsApi';
import { listPlants } from '../api/plantsApi';
import { ChartCard } from '../components/charts/ChartCard';
import { DataTable } from '../components/data-display/DataTable';
import { StatCard } from '../components/data-display/StatCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog';
import { ErrorState } from '../components/feedback/ErrorState';
import { FuturePredictionPanel } from '../components/forecasts/FuturePredictionPanel';
import { ForecastFormModal } from '../components/forms/ForecastFormModal';
import { HelpPanel } from '../components/help';
import { PageHeader } from '../components/layout/PageHeader';
import { useToast } from '../context/ToastContext';
import { formatRelativeTime, formatTimestamp, getPresetDateRange } from '../utils/date';
import { formatModelDisplayLabel } from '../utils/modelDisplay';
import styles from './ForecastsPage.module.css';

function formatForecastDate(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(date);
}

function formatForecastTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function ForecastTooltip({ active, payload, plantMap }) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  const plant = plantMap?.get(pt.plant_id);
  const plantLabel = plant ? `${plant.plant_name} (${pt.plant_id})` : pt.plant_id;

  return (
    <div
      style={{
        backgroundColor: 'var(--bg-surface-elevated)',
        border: '1px solid var(--border-strong)',
        borderLeft: '3px solid var(--color-predicted)',
        borderRadius: 'var(--radius-sm)',
        padding: '10px 12px',
        fontSize: 12,
      }}
    >
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
        {formatTimestamp(pt.forecast_timestamp)} · {plantLabel}
      </div>
      <div className="mono" style={{ fontWeight: 700, color: 'var(--color-predicted)', marginTop: 4 }}>
        Predicted: {Number(pt.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW
      </div>
      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
        Source: {pt.source}
        {pt.model_version ? ` · Engine: ${formatModelDisplayLabel(pt.model_version)}` : ''}
      </div>
    </div>
  );
}

export function ForecastsPage() {
  const { addToast } = useToast();
  const [searchParams] = useSearchParams();
  const initialPlantId = searchParams.get('plant_id') || '';

  // Core fleet & database-backed forecast history
  const [plants, setPlants] = useState([]);
  const [plantsLoading, setPlantsLoading] = useState(true);
  const [plantsError, setPlantsError] = useState(null);

  const [forecasts, setForecasts] = useState([]);
  const [forecastsLoading, setForecastsLoading] = useState(true);
  const [forecastsError, setForecastsError] = useState(null);

  // Saved Forecast History filters
  const [searchQuery, setSearchQuery] = useState('');
  const [plantFilter, setPlantFilter] = useState('all');
  const [dateWindow, setDateWindow] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [pageSkip, setPageSkip] = useState(0);
  const pageSize = 25;

  // Forecast management dialogs (Create/Edit/Review/Delete)
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingForecast, setEditingForecast] = useState(null);
  const [reviewingForecast, setReviewingForecast] = useState(null);
  const [deletingForecast, setDeletingForecast] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const loadPlants = useCallback(async (force = false) => {
    setPlantsLoading(true);
    setPlantsError(null);
    try {
      const plantList = await listPlants(undefined, { force });
      setPlants(plantList);
    } catch (err) {
      setPlantsError(err);
    } finally {
      setPlantsLoading(false);
    }
  }, []);

  const loadForecasts = useCallback(
    async (force = false) => {
      setForecastsLoading(true);
      setForecastsError(null);
      try {
        let range = {};
        if (dateWindow === 'upcoming') {
          range = { start_date: new Date().toISOString() };
        } else if (dateWindow === '24h' || dateWindow === '7d' || dateWindow === '30d') {
          range = getPresetDateRange(dateWindow);
        }

        const forecastList = await fetchAllForecastsInRange(
          {
            plant_id: plantFilter === 'all' ? undefined : plantFilter,
            ...range,
          },
          undefined,
          { force }
        );
        setForecasts(forecastList);
        setPageSkip(0);
      } catch (err) {
        setForecastsError(err);
      } finally {
        setForecastsLoading(false);
      }
    },
    [plantFilter, dateWindow]
  );

  const refreshAll = useCallback(
    async (force = true) => {
      await Promise.all([loadPlants(force), loadForecasts(force)]);
    },
    [loadPlants, loadForecasts]
  );

  useEffect(() => {
    loadPlants(false);
  }, [loadPlants]);

  useEffect(() => {
    loadForecasts(false);
  }, [loadForecasts]);

  useEffect(() => {
    if (!reviewingForecast) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setReviewingForecast(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reviewingForecast]);

  const plantMap = useMemo(() => {
    const map = new Map();
    for (const p of plants) {
      map.set(p.plant_id, p);
    }
    return map;
  }, [plants]);

  const filteredForecasts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = forecasts.filter((f) => {
      if (sourceFilter !== 'all' && String(f.source) !== sourceFilter) return false;
      if (q) {
        const plantName = plantMap.get(f.plant_id)?.plant_name;
        const haystack = [
          f.id,
          f.plant_id,
          plantName,
          f.source,
          formatModelDisplayLabel(f.model_version),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort(
      (a, b) => new Date(b.forecast_timestamp).getTime() - new Date(a.forecast_timestamp).getTime()
    );
  }, [forecasts, sourceFilter, searchQuery, plantMap]);

  const overviewMetrics = useMemo(() => {
    if (filteredForecasts.length === 0) {
      return { latest: null, peakKw: null, peakItem: null, meanKw: null };
    }
    let peakKw = -Infinity;
    let peakItem = null;
    let sum = 0;
    for (const f of filteredForecasts) {
      const val = Number(f.predicted_power_kw) || 0;
      sum += val;
      if (val > peakKw) {
        peakKw = val;
        peakItem = f;
      }
    }
    return {
      latest: filteredForecasts[0],
      peakKw: Number.isFinite(peakKw) ? peakKw : null,
      peakItem,
      meanKw: sum / filteredForecasts.length,
    };
  }, [filteredForecasts]);

  const pagedRows = useMemo(
    () => filteredForecasts.slice(pageSkip, pageSkip + pageSize),
    [filteredForecasts, pageSkip]
  );

  const chartSeries = useMemo(() => {
    return [...filteredForecasts]
      .sort(
        (a, b) => new Date(a.forecast_timestamp).getTime() - new Date(b.forecast_timestamp).getTime()
      )
      .map((item) => ({
        ...item,
        label: new Intl.DateTimeFormat(undefined, {
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(item.forecast_timestamp)),
      }));
  }, [filteredForecasts]);

  const handleFutureForecastSaved = useCallback(
    async (saved) => {
      const plantName = plantMap.get(saved.plant_id)?.plant_name || saved.plant_id;
      addToast({
        tone: 'success',
        title: 'Forecast Saved to History',
        message: `${plantName}: ${Number(saved.predicted_power_kw).toFixed(1)} kW saved as forecast #${saved.id}.`,
      });

      const savedMs = new Date(saved.forecast_timestamp).getTime();
      const windowHidesFuture =
        (dateWindow === '24h' || dateWindow === '7d' || dateWindow === '30d') &&
        Number.isFinite(savedMs) &&
        savedMs > Date.now();

      if (windowHidesFuture) {
        setDateWindow('all');
      } else {
        await loadForecasts(true);
      }
    },
    [addToast, dateWindow, loadForecasts, plantMap]
  );

  const handleConfirmDelete = async () => {
    if (!deletingForecast) return;
    setDeleteLoading(true);
    try {
      const deletedId = deletingForecast.id;
      await deleteForecast(deletedId);
      addToast({
        tone: 'success',
        title: 'Forecast Deleted',
        message: `Removed forecast #${deletedId}.`,
      });
      if (reviewingForecast?.id === deletedId) {
        setReviewingForecast(null);
      }
      setDeletingForecast(null);
      await loadForecasts(true);
    } catch (err) {
      addToast({
        tone: 'error',
        title: 'Delete Failed',
        message: err?.message || 'Unable to delete forecast record.',
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const columns = [
    { key: 'id', label: 'ID', mono: true },
    {
      key: 'plant_id',
      label: 'Plant',
      render: (r) => {
        const plant = plantMap.get(r.plant_id);
        return (
          <div>
            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
              {plant?.plant_name || r.plant_id}
            </div>
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {r.plant_id}
            </div>
          </div>
        );
      },
    },
    {
      key: 'forecast_date',
      label: 'Date',
      mono: true,
      render: (r) => formatForecastDate(r.forecast_timestamp),
    },
    {
      key: 'forecast_time',
      label: 'Time',
      render: (r) => (
        <div>
          <div className="mono">{formatForecastTime(r.forecast_timestamp)}</div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {formatRelativeTime(r.forecast_timestamp)}
          </div>
        </div>
      ),
    },
    {
      key: 'predicted_power_kw',
      label: 'Predicted Generation (kW)',
      align: 'right',
      numeric: true,
      render: (r) => (
        <div>
          <strong className="mono" style={{ color: 'var(--color-predicted)' }}>
            {Number(r.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW
          </strong>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {(Number(r.predicted_power_kw) / 1000).toFixed(2)} MW
          </div>
        </div>
      ),
    },
    {
      key: 'source',
      label: 'Source',
      render: (r) => (
        <StatusIndicator
          tone={r.source === 'ml_model' ? 'info' : r.source === 'external' ? 'success' : 'neutral'}
          label={r.source}
        />
      ),
    },
    {
      key: 'model_version',
      label: 'Prediction Engine',
      render: (r) => formatModelDisplayLabel(r.model_version),
    },
    {
      key: 'created_at',
      label: 'Logged At',
      render: (r) => formatTimestamp(r.created_at),
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      render: (row) => (
        <div className={styles.rowActions}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Review forecast ${row.id}`}
            title="Review saved forecast"
            onClick={() => setReviewingForecast(row)}
          >
            <Eye size={13} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Edit forecast ${row.id}`}
            title="Edit forecast"
            onClick={() => {
              setModalMode('edit');
              setEditingForecast(row);
              setModalOpen(true);
            }}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Delete forecast ${row.id}`}
            title="Delete forecast"
            style={{ color: 'var(--color-danger)' }}
            onClick={() => setDeletingForecast(row)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ),
    },
  ];

  const reviewedPlant = reviewingForecast ? plantMap.get(reviewingForecast.plant_id) : null;
  const reviewedCapacityKw = reviewedPlant ? Number(reviewedPlant.installed_capacity_mw) * 1000 : null;
  const reviewedUtilPct =
    reviewingForecast && reviewedCapacityKw && reviewedCapacityKw > 0
      ? ((Number(reviewingForecast.predicted_power_kw) / reviewedCapacityKw) * 100).toFixed(1)
      : null;

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="FORECASTS"
        title="Future Prediction & Forecasts"
        subtitle="A forecast is an estimate of how much electricity your solar plant may generate in the future based on upcoming weather."
        actions={
          <>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => refreshAll(true)}
              disabled={plantsLoading || forecastsLoading}
              title="Reload plants and saved forecasts from the server"
            >
              <RefreshCw
                size={14}
                className={plantsLoading || forecastsLoading ? 'spin' : ''}
              />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={plants.length === 0}
              onClick={() => {
                setModalMode('create');
                setEditingForecast(null);
                setModalOpen(true);
              }}
              title="Manually record a forecast estimate into forecast history"
            >
              <Plus size={15} />
              <span>Log Forecast</span>
            </button>
          </>
        }
      />

      <HelpPanel
        storageKey="tejas.help.forecasts"
        title="Understanding Solar Forecasts"
        summary="A forecast is an estimate of how much electricity your solar plant may generate in the future. Predictions are estimates only — never real plant readings."
        needs="A registered solar plant, a future date, and an hour of the day."
        firstAction="Choose a plant, date, and hour below to calculate an output preview."
        outcome="You will see expected output in kilowatts (kW), the forecast weather conditions behind it, and an option to save it for later comparison."
      />

      {/* Section A: Generate Future Prediction */}
      <div className={styles.sectionBlock}>
        {plantsError && plants.length === 0 ? (
          <ErrorState
            title="Failed to load solar plants for future prediction"
            error={plantsError}
            onRetry={() => loadPlants(true)}
          />
        ) : (
          <FuturePredictionPanel
            plants={plants}
            plantsLoading={plantsLoading}
            initialPlantId={initialPlantId}
            onForecastSaved={handleFutureForecastSaved}
          />
        )}
      </div>

      {/* Section B: Saved Forecast History */}
      <section className={styles.historySection} aria-label="Section B: Saved Forecast History">
        <div className={styles.historyHeaderCard}>
          <div>
            <span className="eyebrow">SECTION B · SAVED FORECAST HISTORY</span>
            <h2 className={styles.sectionTitle}>Saved Forecast History</h2>
            <p className={styles.sectionSubtitle}>
              Database-backed history of saved ML predictions and manually logged forecasts across
              registered solar plants.
            </p>
          </div>
          <div className={styles.historyHeaderActions}>
            <div className={styles.sectionBadge}>
              <History size={15} style={{ color: 'var(--color-predicted)' }} />
              <span className="mono">{forecasts.length} Total Records</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => loadForecasts(true)}
              disabled={forecastsLoading}
            >
              <RefreshCw size={13} className={forecastsLoading ? 'spin' : ''} />
              <span>Refresh History</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Rail */}
        <section className="grid-kpis" aria-label="Forecast overview">
          <StatCard
            label="Forecast Records"
            value={filteredForecasts.length.toLocaleString()}
            subtext={`Window: ${
              dateWindow === 'all' ? 'ALL DATES' : dateWindow.toUpperCase()
            } • ${
              plantFilter === 'all'
                ? 'All plants'
                : plantMap.get(plantFilter)?.plant_name || plantFilter
            }`}
            icon={Sparkles}
            tone="info"
            loading={forecastsLoading}
          />
          <StatCard
            label="Latest Forecast"
            value={
              overviewMetrics.latest
                ? Number(overviewMetrics.latest.predicted_power_kw).toLocaleString(undefined, {
                    maximumFractionDigits: 1,
                  })
                : '—'
            }
            unit={overviewMetrics.latest ? 'kW' : undefined}
            trend={
              overviewMetrics.latest
                ? plantMap.get(overviewMetrics.latest.plant_id)?.plant_name ||
                  overviewMetrics.latest.plant_id
                : undefined
            }
            subtext={
              overviewMetrics.latest
                ? `${overviewMetrics.latest.source} • ${formatRelativeTime(
                    overviewMetrics.latest.forecast_timestamp
                  )}`
                : 'No forecasts in selected window'
            }
            icon={Zap}
            tone="accent"
            highlight={Boolean(overviewMetrics.latest)}
            loading={forecastsLoading}
          />
          <StatCard
            label="Peak Forecast Output"
            value={
              overviewMetrics.peakKw !== null
                ? overviewMetrics.peakKw.toLocaleString(undefined, { maximumFractionDigits: 1 })
                : '—'
            }
            unit={overviewMetrics.peakKw !== null ? 'kW' : undefined}
            trend={
              overviewMetrics.peakItem
                ? plantMap.get(overviewMetrics.peakItem.plant_id)?.plant_name ||
                  overviewMetrics.peakItem.plant_id
                : undefined
            }
            subtext={
              overviewMetrics.peakItem
                ? formatTimestamp(overviewMetrics.peakItem.forecast_timestamp)
                : 'No peak available'
            }
            icon={TrendingUp}
            tone="success"
            loading={forecastsLoading}
          />
          <StatCard
            label="Mean Forecast Power"
            value={
              overviewMetrics.meanKw !== null
                ? overviewMetrics.meanKw.toLocaleString(undefined, { maximumFractionDigits: 1 })
                : '—'
            }
            unit={overviewMetrics.meanKw !== null ? 'kW' : undefined}
            subtext="Average across filtered records"
            icon={Gauge}
            tone="neutral"
            loading={forecastsLoading}
          />
        </section>

        {/* Saved Forecast Filters */}
        <section className={styles.toolbar} aria-label="Forecast history filters">
          <div className={styles.filtersLeft}>
            <div className={styles.searchWrap}>
              <Search size={14} className={styles.searchIcon} />
              <input
                type="search"
                className={`input-field ${styles.searchInput}`}
                placeholder="Search plant name, ID, model, or source..."
                aria-label="Search forecast history"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPageSkip(0);
                }}
              />
            </div>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter forecasts by plant"
              value={plantFilter}
              onChange={(e) => setPlantFilter(e.target.value)}
            >
              <option value="all">All Plants</option>
              {plants.map((p) => (
                <option key={p.plant_id} value={p.plant_id}>
                  {p.plant_id} — {p.plant_name}
                </option>
              ))}
            </select>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter forecasts by window"
              value={dateWindow}
              onChange={(e) => setDateWindow(e.target.value)}
            >
              <option value="all">All Dates (Past &amp; Future)</option>
              <option value="upcoming">Upcoming / Future</option>
              <option value="24h">Last 24h</option>
              <option value="7d">Last 7d</option>
              <option value="30d">Last 30d</option>
            </select>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter forecasts by source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPageSkip(0);
              }}
            >
              <option value="all">All Sources</option>
              <option value="ml_model">ml_model</option>
              <option value="external">external</option>
              <option value="manual">manual</option>
            </select>
          </div>

          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {filteredForecasts.length} record{filteredForecasts.length === 1 ? '' : 's'}
          </span>
        </section>

        {forecastsError ? (
          <ErrorState
            title="Failed to load forecast history"
            error={forecastsError}
            onRetry={() => loadForecasts(true)}
          />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={pagedRows}
              loading={forecastsLoading}
              emptyTitle="No saved forecasts found"
              emptyDescription="No forecast is available for this plant yet. Create a forecast to compare expected generation with actual output."
              emptyWhyItMatters="Saved forecasts let TEJAS alert you later if real plant output drops far below expectations."
              emptyNextStep="Generate and save a prediction above, clear your filters, or click Log Forecast."
              pagination={
                filteredForecasts.length > pageSize
                  ? {
                      skip: pageSkip,
                      hasMore: pageSkip + pageSize < filteredForecasts.length,
                      onPrev: () => setPageSkip((s) => Math.max(0, s - pageSize)),
                      onNext: () => setPageSkip((s) => s + pageSize),
                    }
                  : null
              }
            />

            {chartSeries.length > 0 ? (
              <ChartCard
                title="Saved Forecast Trajectory"
                subtitle="Chronological saved predictions (kW) from GET /forecasts"
                loading={forecastsLoading}
                isEmpty={false}
                height={260}
              >
                <div style={{ width: '100%', height: 260 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartSeries} margin={{ top: 8, right: 16, left: 4, bottom: 0 }}>
                      <defs>
                        <linearGradient id="fcAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--border-subtle)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        stroke="var(--text-muted)"
                        fontSize={10}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={28}
                      />
                      <YAxis
                        stroke="var(--text-muted)"
                        fontSize={10}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} MW` : `${v} kW`)}
                      />
                      <Tooltip content={<ForecastTooltip plantMap={plantMap} />} />
                      <Legend
                        verticalAlign="top"
                        align="right"
                        height={28}
                        wrapperStyle={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
                      />
                      <Area
                        type="monotone"
                        dataKey="predicted_power_kw"
                        name="Predicted Solar Output (kW)"
                        stroke="#38bdf8"
                        strokeWidth={2}
                        fill="url(#fcAreaGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </ChartCard>
            ) : null}
          </>
        )}
      </section>

      {/* Review Saved Forecast Modal */}
      {reviewingForecast ? (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-forecast-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReviewingForecast(null);
          }}
        >
          <div className={styles.reviewModal}>
            <div className={styles.reviewHeader}>
              <div>
                <span className="eyebrow">SAVED FORECAST DETAILS</span>
                <h2 id="review-forecast-title" className={styles.reviewTitle}>
                  Forecast #{reviewingForecast.id} —{' '}
                  {reviewedPlant?.plant_name || reviewingForecast.plant_id}
                </h2>
                <p className={styles.reviewSubtitle}>
                  Plant ID: <span className="mono">{reviewingForecast.plant_id}</span>
                  {reviewedPlant
                    ? ` · Installed Capacity: ${(
                        Number(reviewedPlant.installed_capacity_mw) * 1000
                      ).toLocaleString()} kW (${reviewedPlant.installed_capacity_mw} MW)`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="Close forecast review"
                onClick={() => setReviewingForecast(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className={styles.reviewHero}>
              <div>
                <span className="eyebrow">Predicted Generation</span>
                <div className={styles.reviewPower}>
                  {Number(reviewingForecast.predicted_power_kw).toLocaleString(undefined, {
                    maximumFractionDigits: 2,
                  })}{' '}
                  <span className="mono" style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
                    kW
                  </span>
                  <span className={styles.reviewMw}>
                    ({(Number(reviewingForecast.predicted_power_kw) / 1000).toFixed(2)} MW)
                  </span>
                </div>
              </div>
              <StatusIndicator
                tone={
                  reviewingForecast.source === 'ml_model'
                    ? 'info'
                    : reviewingForecast.source === 'external'
                    ? 'success'
                    : 'neutral'
                }
                label={reviewingForecast.source}
              />
            </div>

            <dl className={styles.reviewGrid}>
              <div className={styles.reviewCell}>
                <dt>Forecast Date</dt>
                <dd className="mono">{formatForecastDate(reviewingForecast.forecast_timestamp)}</dd>
              </div>
              <div className={styles.reviewCell}>
                <dt>Forecast Time</dt>
                <dd className="mono">{formatForecastTime(reviewingForecast.forecast_timestamp)}</dd>
              </div>
              <div className={styles.reviewCell}>
                <dt>Capacity Utilization</dt>
                <dd className="mono">{reviewedUtilPct !== null ? `${reviewedUtilPct}%` : '—'}</dd>
              </div>
              <div className={styles.reviewCell}>
                <dt>Prediction Engine</dt>
                <dd>{formatModelDisplayLabel(reviewingForecast.model_version)}</dd>
              </div>
              <div className={styles.reviewCell}>
                <dt>UTC Timestamp</dt>
                <dd className="mono">{reviewingForecast.forecast_timestamp}</dd>
              </div>
              <div className={styles.reviewCell}>
                <dt>Logged At</dt>
                <dd className="mono">{formatTimestamp(reviewingForecast.created_at)}</dd>
              </div>
            </dl>

            <div className={styles.reviewActions}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const target = reviewingForecast;
                  setReviewingForecast(null);
                  setModalMode('edit');
                  setEditingForecast(target);
                  setModalOpen(true);
                }}
              >
                <Pencil size={13} />
                <span>Edit Forecast</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setReviewingForecast(null)}
              >
                <span>Close</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ForecastFormModal
        open={modalOpen}
        mode={modalMode}
        initialForecast={editingForecast}
        plants={plants}
        defaultPlantId={plantFilter !== 'all' ? plantFilter : initialPlantId || plants[0]?.plant_id}
        onClose={() => setModalOpen(false)}
        onSuccess={async (saved, m) => {
          addToast({
            tone: 'success',
            title: m === 'edit' ? 'Forecast Updated' : 'Forecast Created',
            message: `${saved.plant_id}: ${Number(saved.predicted_power_kw).toFixed(1)} kW`,
          });
          await loadForecasts(true);
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingForecast)}
        title={`Delete forecast #${deletingForecast?.id}?`}
        description="This permanently removes the forecast record from MySQL."
        confirmLabel="Delete Forecast"
        loading={deleteLoading}
        onCancel={() => setDeletingForecast(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
