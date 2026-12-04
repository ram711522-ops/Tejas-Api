import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Flame,
  GitCompareArrows,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  Thermometer,
  Trash2,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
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
import { previewComparison, runComparison } from '../api/deviationsApi';
import { fetchAllForecastsInRange } from '../api/forecastsApi';
import { listPlants } from '../api/plantsApi';
import { deleteReading, fetchAllReadingsInRange } from '../api/readingsApi';
import { ChartCard } from '../components/charts/ChartCard';
import { DataTable } from '../components/data-display/DataTable';
import { StatCard } from '../components/data-display/StatCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog';
import { ErrorState } from '../components/feedback/ErrorState';
import { ReadingFormModal } from '../components/forms/ReadingFormModal';
import { ModuleSubNav } from '../components/layout/ModuleSubNav';
import { GENERATION_TABS } from '../components/layout/moduleTabs';
import { PageHeader } from '../components/layout/PageHeader';
import { useToast } from '../context/ToastContext';
import { alignForecastsAndReadings } from '../utils/analytics';
import { formatRelativeTime, formatTimestamp, getPresetDateRange, toUtcIso } from '../utils/date';
import styles from './ActualReadingsPage.module.css';

function ReadingTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  return (
    <div
      style={{
        backgroundColor: 'var(--bg-surface-elevated)',
        border: '1px solid var(--border-strong)',
        borderLeft: '3px solid var(--color-accent)',
        borderRadius: 'var(--radius-sm)',
        padding: '10px 12px',
        fontSize: 12,
      }}
    >
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
        {formatTimestamp(pt.timestamp)} · {pt.plant_id}
      </div>
      <div className="mono" style={{ color: 'var(--color-accent)', marginTop: 4 }}>
        Actual: {Number(pt.actual_power_kw).toLocaleString()} kW
      </div>
      {pt.predicted_power_kw !== undefined ? (
        <div className="mono" style={{ color: 'var(--color-predicted)', marginTop: 2 }}>
          Predicted: {Number(pt.predicted_power_kw).toLocaleString()} kW
        </div>
      ) : null}
      {pt.residual_kw !== undefined ? (
        <div className="mono" style={{ color: 'var(--text-primary)', marginTop: 2 }}>
          Diff: {pt.residual_kw >= 0 ? '+' : ''}
          {pt.residual_kw} kW
        </div>
      ) : null}
      {pt.module_temperature !== undefined ? (
        <div className="mono" style={{ color: '#fb7185', marginTop: 2 }}>
          Module Temp: {Number(pt.module_temperature).toFixed(1)} °C
        </div>
      ) : null}
    </div>
  );
}

function getReadingVerdictMeta(compare) {
  if (!compare) {
    return { tone: 'neutral', label: 'Awaiting Check', bannerClass: styles.verdictNeutral };
  }
  if (!compare.daytime) {
    return { tone: 'neutral', label: 'Low Irradiance · Skipped', bannerClass: styles.verdictNeutral };
  }
  if (!compare.deviation_detected) {
    return { tone: 'success', label: 'Close to Prediction · Nominal', bannerClass: '' };
  }
  if (compare.severity === 'high') {
    return { tone: 'danger', label: 'High Deviation', bannerClass: styles.verdictDanger };
  }
  return { tone: 'warning', label: 'Moderate Deviation', bannerClass: styles.verdictWarning };
}

export function ActualReadingsPage() {
  const { addToast } = useToast();
  const [searchParams] = useSearchParams();
  const requestedPlantId = searchParams.get('plant_id') || '';
  const requestedAction = searchParams.get('action') || '';

  const [plants, setPlants] = useState([]);
  const [readings, setReadings] = useState([]);
  const [forecasts, setForecasts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filters & search
  const [searchQuery, setSearchQuery] = useState('');
  const [plantFilter, setPlantFilter] = useState(requestedPlantId || 'all');
  const [dateWindow, setDateWindow] = useState('7d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [chartMode, setChartMode] = useState('comparison');
  const [pageSkip, setPageSkip] = useState(0);
  const pageSize = 25;

  // Backend /compare comparison workflow state
  const [comparePlantId, setComparePlantId] = useState(requestedPlantId);
  const [compareReadingId, setCompareReadingId] = useState('');
  const [compareResult, setCompareResult] = useState(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState(null);
  const skipAutoCompareRef = useRef(false);

  // CRUD modals
  const [modalOpen, setModalOpen] = useState(requestedAction === 'record');
  const [modalMode, setModalMode] = useState('create');
  const [editingReading, setEditingReading] = useState(null);
  const [deletingReading, setDeletingReading] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const executeCompare = useCallback(
    async (plantIdTarget, { reading_id, forecast_id, persistAlert = false } = {}) => {
      if (!plantIdTarget) return;
      setCompareLoading(true);
      setCompareError(null);
      try {
        const res = persistAlert
          ? await runComparison(plantIdTarget, {
              reading_id: reading_id ? Number(reading_id) : undefined,
              forecast_id: forecast_id ? Number(forecast_id) : undefined,
              create_alert: true,
            })
          : await previewComparison(plantIdTarget, {
              reading_id: reading_id ? Number(reading_id) : undefined,
              forecast_id: forecast_id ? Number(forecast_id) : undefined,
            });
        setCompareResult(res);
        if (persistAlert) {
          addToast({
            tone: res.alert_generated ? 'warning' : 'success',
            title: res.alert_generated ? 'Deviation Alert Created' : 'Comparison Complete',
            message: res.alert_generated
              ? `Alert #${res.alert?.id ?? ''} logged for ${plantIdTarget}.`.trim()
              : `${plantIdTarget}: audit completed cleanly.`,
          });
        }
      } catch (err) {
        setCompareResult(null);
        setCompareError(err);
      } finally {
        setCompareLoading(false);
      }
    },
    [addToast]
  );

  const loadData = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      try {
        let range;
        if (dateWindow === 'custom' && customStart && customEnd) {
          range = {
            start_date: toUtcIso(new Date(customStart)),
            end_date: toUtcIso(new Date(customEnd)),
          };
        } else {
          range = getPresetDateRange(dateWindow === 'custom' ? '7d' : dateWindow);
        }

        const plantParam = plantFilter === 'all' ? undefined : plantFilter;
        const [plantList, readingList, forecastList] = await Promise.all([
          listPlants(undefined, { force }),
          fetchAllReadingsInRange({ plant_id: plantParam, ...range }, undefined, { force }),
          fetchAllForecastsInRange({ plant_id: plantParam, ...range }, undefined, { force }).catch(
            () => []
          ),
        ]);

        setPlants(plantList);
        setReadings(readingList);
        setForecasts(forecastList);
        setComparePlantId((prev) => {
          if (prev && plantList.some((p) => p.plant_id === prev)) return prev;
          if (requestedPlantId && plantList.some((p) => p.plant_id === requestedPlantId)) {
            return requestedPlantId;
          }
          return plantList[0]?.plant_id || '';
        });
        setPageSkip(0);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [plantFilter, dateWindow, customStart, customEnd, requestedPlantId]
  );

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (!comparePlantId) return;
    if (skipAutoCompareRef.current) {
      skipAutoCompareRef.current = false;
      return;
    }
    executeCompare(comparePlantId, {
      reading_id: undefined,
      forecast_id: undefined,
      persistAlert: false,
    });
  }, [comparePlantId, executeCompare]);

  const filteredReadings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = readings.filter((r) => {
      if (sourceFilter !== 'all' && String(r.source) !== sourceFilter) return false;
      if (q) {
        const hay = [r.id, r.plant_id, r.source, formatTimestamp(r.timestamp)]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...base].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }, [readings, sourceFilter, searchQuery]);

  const metrics = useMemo(() => {
    if (filteredReadings.length === 0) {
      return { peakKw: null, avgPowerKw: null, avgIrr: null, peakModTemp: null };
    }
    let peakKw = 0;
    let sumPower = 0;
    let sumIrr = 0;
    let peakModTemp = -Infinity;
    for (const r of filteredReadings) {
      const pwr = Number(r.actual_power_kw) || 0;
      peakKw = Math.max(peakKw, pwr);
      sumPower += pwr;
      sumIrr += Number(r.irradiation) || 0;
      peakModTemp = Math.max(peakModTemp, Number(r.module_temperature) || -Infinity);
    }
    return {
      peakKw,
      avgPowerKw: sumPower / filteredReadings.length,
      avgIrr: sumIrr / filteredReadings.length,
      peakModTemp: Number.isFinite(peakModTemp) ? peakModTemp : null,
    };
  }, [filteredReadings]);

  const alignedPairs = useMemo(() => {
    return alignForecastsAndReadings(forecasts, filteredReadings, 30).map((p) => ({
      ...p,
      label: new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(p.timestamp)),
    }));
  }, [forecasts, filteredReadings]);

  const thermalSeries = useMemo(() => {
    return [...filteredReadings]
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
      .map((r) => ({
        ...r,
        label: new Intl.DateTimeFormat(undefined, {
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(r.timestamp)),
      }));
  }, [filteredReadings]);

  const pagedRows = useMemo(
    () => filteredReadings.slice(pageSkip, pageSkip + pageSize),
    [filteredReadings, pageSkip]
  );

  const handleConfirmDelete = async () => {
    if (!deletingReading) return;
    setDeleteLoading(true);
    try {
      await deleteReading(deletingReading.id);
      addToast({
        tone: 'success',
        title: 'Reading Deleted',
        message: `Removed reading #${deletingReading.id}.`,
      });
      setDeletingReading(null);
      await loadData(true);
    } catch (err) {
      addToast({
        tone: 'error',
        title: 'Delete Failed',
        message: err?.message || 'Unable to delete reading record.',
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const columns = [
    { key: 'id', label: 'ID', mono: true },
    { key: 'plant_id', label: 'Plant', mono: true },
    {
      key: 'timestamp',
      label: 'Reading Time',
      render: (r) => (
        <div>
          <div>{formatTimestamp(r.timestamp)}</div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {formatRelativeTime(r.timestamp)}
          </div>
        </div>
      ),
    },
    {
      key: 'actual_power_kw',
      label: 'Actual Power (kW)',
      align: 'right',
      numeric: true,
      render: (r) => (
        <strong className="mono" style={{ color: 'var(--color-accent)' }}>
          {Number(r.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 1 })} kW
        </strong>
      ),
    },
    {
      key: 'irradiation',
      label: 'Irradiation (kW/m²)',
      align: 'right',
      numeric: true,
      render: (r) => Number(r.irradiation).toFixed(2),
    },
    {
      key: 'module_temperature',
      label: 'Module (°C)',
      align: 'right',
      numeric: true,
      render: (r) => Number(r.module_temperature).toFixed(1),
    },
    {
      key: 'ambient_temperature',
      label: 'Ambient (°C)',
      align: 'right',
      numeric: true,
      render: (r) => Number(r.ambient_temperature).toFixed(1),
    },
    {
      key: 'source',
      label: 'Source',
      render: (r) => <StatusIndicator tone="neutral" label={r.source} />,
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
            title="Compare this reading against forecast"
            aria-label={`Compare reading ${row.id}`}
            onClick={() => {
              if (row.plant_id !== comparePlantId) {
                skipAutoCompareRef.current = true;
                setComparePlantId(row.plant_id);
              }
              setCompareReadingId(String(row.id));
              executeCompare(row.plant_id, {
                reading_id: row.id,
                forecast_id: undefined,
                persistAlert: false,
              });
            }}
          >
            <GitCompareArrows size={13} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Edit reading ${row.id}`}
            onClick={() => {
              setModalMode('edit');
              setEditingReading(row);
              setModalOpen(true);
            }}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Delete reading ${row.id}`}
            style={{ color: 'var(--color-danger)' }}
            onClick={() => setDeletingReading(row)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ),
    },
  ];

  const activeChartMode =
    chartMode === 'comparison' && alignedPairs.length === 0 && thermalSeries.length > 0
      ? 'thermal'
      : chartMode;

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="GENERATION · ACTUAL READINGS"
        title="Actual Readings"
        subtitle="Record, filter, edit, and verify measured solar generation readings alongside irradiance and temperature values."
        actions={
          <>
            <Link to="/comparison" className="btn btn-secondary btn-sm">
              <GitCompareArrows size={14} />
              <span>Compare Performance</span>
            </Link>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => loadData(true)}
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={plants.length === 0}
              onClick={() => {
                setModalMode('create');
                setEditingReading(null);
                setModalOpen(true);
              }}
            >
              <Plus size={15} />
              <span>Add Reading</span>
            </button>
          </>
        }
      />

      <ModuleSubNav label="Generation sections" items={GENERATION_TABS} />

      {/* Summary Statistics (Derived Strictly From Filtered Readings) */}
      <section className="grid-kpis" aria-label="Telemetry summary">
        <StatCard
          label="Filtered Readings"
          value={filteredReadings.length.toLocaleString()}
          trend={
            metrics.avgPowerKw !== null
              ? `Mean ${metrics.avgPowerKw.toLocaleString(undefined, { maximumFractionDigits: 1 })} kW`
              : undefined
          }
          subtext={`Window: ${dateWindow.toUpperCase()}`}
          icon={Activity}
          tone="info"
          loading={loading}
        />
        <StatCard
          label="Peak AC Output"
          value={
            metrics.peakKw !== null
              ? metrics.peakKw.toLocaleString(undefined, { maximumFractionDigits: 1 })
              : '—'
          }
          unit={metrics.peakKw !== null ? 'kW' : undefined}
          subtext="Maximum observed generation"
          icon={Sun}
          tone="accent"
          highlight={metrics.peakKw !== null}
          loading={loading}
        />
        <StatCard
          label="Mean Irradiation"
          value={metrics.avgIrr !== null ? metrics.avgIrr.toFixed(3) : '—'}
          unit={metrics.avgIrr !== null ? 'kW/m²' : undefined}
          subtext="Average pyranometer flux"
          icon={Flame}
          tone="success"
          loading={loading}
        />
        <StatCard
          label="Peak Module Temp"
          value={metrics.peakModTemp !== null ? metrics.peakModTemp.toFixed(1) : '—'}
          unit={metrics.peakModTemp !== null ? '°C' : undefined}
          subtext="Highest array surface reading"
          icon={Thermometer}
          tone="warning"
          loading={loading}
        />
      </section>

      {/* Backend Performance Comparison & Deviation Check */}
      {plants.length > 0 ? (
        <section className={styles.comparePanel} aria-label="Backend forecast comparison">
          <div className={styles.compareHeader}>
            <div>
              <h2 className={styles.compareTitle}>Prediction vs. Actual Verification</h2>
              <p className={styles.compareSub}>
                Real-time backend comparison checking recorded output against saved forecast thresholds
              </p>
            </div>
            <div className={styles.compareControls}>
              <div className={styles.ctrlGroup}>
                <label htmlFor="rd-cmp-plant" className={styles.ctrlLabel}>
                  Plant
                </label>
                <select
                  id="rd-cmp-plant"
                  className="select-field"
                  value={comparePlantId}
                  onChange={(e) => {
                    setComparePlantId(e.target.value);
                    setCompareReadingId('');
                  }}
                >
                  {plants.map((p) => (
                    <option key={p.plant_id} value={p.plant_id}>
                      {p.plant_id} — {p.plant_name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!comparePlantId || compareLoading}
                onClick={() =>
                  executeCompare(comparePlantId, {
                    reading_id: compareReadingId ? Number(compareReadingId) : undefined,
                    forecast_id: undefined,
                    persistAlert: false,
                  })
                }
              >
                {compareLoading ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <GitCompareArrows size={14} />
                )}
                <span>Check Latest</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!comparePlantId || compareLoading}
                onClick={() =>
                  executeCompare(comparePlantId, {
                    reading_id: compareReadingId ? Number(compareReadingId) : undefined,
                    forecast_id: undefined,
                    persistAlert: true,
                  })
                }
              >
                <ShieldAlert size={14} />
                <span>Audit &amp; Flag Alert</span>
              </button>
            </div>
          </div>

          {compareError ? (
            <div className={`${styles.verdictBanner} ${styles.verdictNeutral}`}>
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {compareError?.message ||
                  'Comparison check requires both a saved forecast and an actual reading.'}
              </span>
            </div>
          ) : compareResult ? (
            (() => {
              const verdict = getReadingVerdictMeta(compareResult);
              return (
                <>
                  <div className={styles.compareGrid}>
                    <div className={styles.compareCell}>
                      <span className={styles.compareCellLabel}>Predicted Power</span>
                      <span className={styles.compareCellVal} style={{ color: 'var(--color-predicted)' }}>
                        {Number(compareResult.predicted_power_kw).toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        })}{' '}
                        kW
                      </span>
                      <span className={styles.compareCellMeta}>
                        Forecast #{compareResult.forecast_id ?? '—'}
                      </span>
                    </div>

                    <div className={styles.compareCell}>
                      <span className={styles.compareCellLabel}>Actual Power</span>
                      <span className={styles.compareCellVal} style={{ color: 'var(--color-accent)' }}>
                        {Number(compareResult.actual_power_kw).toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        })}{' '}
                        kW
                      </span>
                      <span className={styles.compareCellMeta}>
                        Reading #{compareResult.reading_id ?? '—'}
                      </span>
                    </div>

                    <div className={styles.compareCell}>
                      <span className={styles.compareCellLabel}>Residual</span>
                      <span className={styles.compareCellVal}>
                        {compareResult.residual_kw >= 0 ? '+' : ''}
                        {Number(compareResult.residual_kw).toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        })}{' '}
                        kW
                      </span>
                      <span className={styles.compareCellMeta}>
                        Backend Threshold: {Number(compareResult.threshold_kw).toLocaleString()} kW
                      </span>
                    </div>

                    <div className={styles.compareCell}>
                      <span className={styles.compareCellLabel}>Deviation</span>
                      <span className={styles.compareCellVal}>
                        {compareResult.deviation_percent !== null &&
                        compareResult.deviation_percent !== undefined
                          ? `${compareResult.deviation_percent}%`
                          : '—'}
                      </span>
                      <span className={styles.compareCellMeta}>
                        Irradiance: {Number(compareResult.irradiation).toFixed(2)} kW/m²
                      </span>
                    </div>

                    <div className={styles.compareCell}>
                      <span className={styles.compareCellLabel}>Status</span>
                      <div style={{ marginTop: 2 }}>
                        <StatusIndicator tone={verdict.tone} label={verdict.label} />
                      </div>
                      <span className={styles.compareCellMeta}>
                        {compareResult.severity
                          ? `Severity: ${compareResult.severity}`
                          : 'Within threshold'}
                      </span>
                    </div>
                  </div>

                  <div className={`${styles.verdictBanner} ${verdict.bannerClass}`}>
                    <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                      {compareResult.reason}
                    </span>
                    {compareResult.alert_generated && compareResult.alert?.id ? (
                      <Link
                        to={`/alerts?plant_id=${encodeURIComponent(comparePlantId)}`}
                        className="btn btn-secondary btn-sm"
                      >
                        <CheckCircle2 size={13} />
                        <span>Alert #{compareResult.alert.id} Created</span>
                      </Link>
                    ) : null}
                  </div>
                </>
              );
            })()
          ) : null}
        </section>
      ) : null}

      {/* Prediction vs Actual Comparison & Telemetry Correlation Chart */}
      <ChartCard
        title={
          activeChartMode === 'comparison'
            ? 'Prediction vs Actual Power Trajectory'
            : 'Actual Power & Thermal Correlation'
        }
        subtitle={
          activeChartMode === 'comparison'
            ? 'Aligned forecast and reading pairs within ±30 min tolerance (kW)'
            : 'Measured AC generation (kW) plotted against module temperature (°C)'
        }
        actions={
          <div className={styles.chartTabs} role="tablist" aria-label="Chart view mode">
            <button
              type="button"
              role="tab"
              aria-selected={activeChartMode === 'comparison'}
              className={`${styles.chartTabBtn} ${
                activeChartMode === 'comparison' ? styles.chartTabBtnActive : ''
              }`}
              onClick={() => setChartMode('comparison')}
            >
              Prediction vs Actual ({alignedPairs.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeChartMode === 'thermal'}
              className={`${styles.chartTabBtn} ${
                activeChartMode === 'thermal' ? styles.chartTabBtnActive : ''
              }`}
              onClick={() => setChartMode('thermal')}
            >
              Thermal &amp; Power ({thermalSeries.length})
            </button>
          </div>
        }
        loading={loading}
        error={error?.message || null}
        isEmpty={
          activeChartMode === 'comparison'
            ? alignedPairs.length === 0
            : thermalSeries.length === 0
        }
        emptyTitle="No generation telemetry in window"
        emptyDescription="Expand the date window or log a reading to visualize power comparison curves."
        onRetry={() => loadData(true)}
        height={275}
      >
        <div style={{ width: '100%', height: 275 }}>
          <ResponsiveContainer width="100%" height="100%">
            {activeChartMode === 'comparison' ? (
              <ComposedChart
                data={alignedPairs}
                margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="cmpActualFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.34} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                <XAxis dataKey="label" stroke="var(--text-muted)" fontSize={10} tickLine={false} axisLine={false} minTickGap={26} />
                <YAxis
                  stroke="var(--text-muted)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} MW` : `${v} kW`)}
                />
                <Tooltip content={<ReadingTooltip />} />
                <Legend
                  verticalAlign="top"
                  align="right"
                  height={28}
                  wrapperStyle={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
                />
                <Area
                  type="monotone"
                  dataKey="actual_power_kw"
                  name="Actual Power (kW)"
                  stroke="#f59e0b"
                  strokeWidth={2}
                  fill="url(#cmpActualFill)"
                />
                <Line
                  type="monotone"
                  dataKey="predicted_power_kw"
                  name="Predicted Power (kW)"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                />
              </ComposedChart>
            ) : (
              <ComposedChart
                data={thermalSeries}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="rdPowerGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.34} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                <XAxis dataKey="label" stroke="var(--text-muted)" fontSize={10} tickLine={false} axisLine={false} minTickGap={26} />
                <YAxis
                  yAxisId="kw"
                  stroke="var(--text-muted)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} MW` : `${v} kW`)}
                />
                <YAxis
                  yAxisId="temp"
                  orientation="right"
                  stroke="#fb7185"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `${v}°`}
                />
                <Tooltip content={<ReadingTooltip />} />
                <Legend
                  verticalAlign="top"
                  align="right"
                  height={28}
                  wrapperStyle={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
                />
                <Area
                  yAxisId="kw"
                  type="monotone"
                  dataKey="actual_power_kw"
                  name="Actual Power (kW)"
                  stroke="#f59e0b"
                  strokeWidth={2}
                  fill="url(#rdPowerGrad)"
                />
                <Line
                  yAxisId="temp"
                  type="monotone"
                  dataKey="module_temperature"
                  name="Module Temp (°C)"
                  stroke="#fb7185"
                  strokeWidth={1.75}
                  dot={false}
                />
              </ComposedChart>
            )}
          </ResponsiveContainer>
        </div>
      </ChartCard>

      {/* Search, Plant & Date/Time Filter Toolbar */}
      <section className={styles.toolbar} aria-label="Reading filters">
        <div className={styles.toolbarTop}>
          <div className={styles.filtersLeft}>
            <div className={styles.searchWrap}>
              <Search size={14} className={styles.searchIcon} />
              <input
                type="search"
                className={`input-field ${styles.searchInput}`}
                placeholder="Search plant ID, source, or ID..."
                aria-label="Search actual readings"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPageSkip(0);
                }}
              />
            </div>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter readings by plant"
              value={plantFilter}
              onChange={(e) => setPlantFilter(e.target.value)}
            >
              <option value="all">All Plants</option>
              {plants.map((p) => (
                <option key={p.plant_id} value={p.plant_id}>
                  {p.plant_id}
                </option>
              ))}
            </select>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter readings by window"
              value={dateWindow}
              onChange={(e) => setDateWindow(e.target.value)}
            >
              <option value="24h">Last 24h</option>
              <option value="7d">Last 7d</option>
              <option value="30d">Last 30d</option>
              <option value="custom">Custom Range</option>
            </select>

            <select
              className={`select-field ${styles.filterSelect}`}
              aria-label="Filter readings by source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPageSkip(0);
              }}
            >
              <option value="all">All Sources</option>
              <option value="scada">scada</option>
              <option value="inverter">inverter</option>
              <option value="meter">meter</option>
              <option value="historical_dataset">historical_dataset</option>
              <option value="manual">manual</option>
            </select>
          </div>

          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {filteredReadings.length} reading{filteredReadings.length === 1 ? '' : 's'}
          </span>
        </div>

        {dateWindow === 'custom' ? (
          <div className={styles.customRangeRow}>
            <div className={styles.ctrlGroup}>
              <label htmlFor="rd-start" className={styles.ctrlLabel}>
                Start UTC / Local
              </label>
              <input
                id="rd-start"
                type="datetime-local"
                className="input-field mono"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
              />
            </div>
            <div className={styles.ctrlGroup}>
              <label htmlFor="rd-end" className={styles.ctrlLabel}>
                End UTC / Local
              </label>
              <input
                id="rd-end"
                type="datetime-local"
                className="input-field mono"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!customStart || !customEnd}
              onClick={() => loadData(true)}
            >
              Apply Range
            </button>
          </div>
        ) : null}
      </section>

      {error ? (
        <ErrorState title="Failed to load readings" error={error} onRetry={() => loadData(true)} />
      ) : (
        <DataTable
          columns={columns}
          rows={pagedRows}
          loading={loading}
          emptyTitle="No readings logged"
          emptyDescription="Add a solar generation reading or adjust your search, plant, and date filters."
          pagination={
            filteredReadings.length > pageSize
              ? {
                  skip: pageSkip,
                  hasMore: pageSkip + pageSize < filteredReadings.length,
                  onPrev: () => setPageSkip((s) => Math.max(0, s - pageSize)),
                  onNext: () => setPageSkip((s) => s + pageSize),
                }
              : null
          }
        />
      )}

      <ReadingFormModal
        open={modalOpen}
        mode={modalMode}
        initialReading={editingReading}
        plants={plants}
        defaultPlantId={plantFilter !== 'all' ? plantFilter : plants[0]?.plant_id}
        onClose={() => setModalOpen(false)}
        onSuccess={async (saved, m) => {
          addToast({
            tone: 'success',
            title: m === 'edit' ? 'Reading Updated' : 'Reading Saved',
            message: `${saved.plant_id}: ${Number(saved.actual_power_kw).toFixed(1)} kW (${saved.source})`,
          });
          if (saved?.plant_id && saved.plant_id !== comparePlantId) {
            skipAutoCompareRef.current = true;
            setComparePlantId(saved.plant_id);
          }
          if (saved?.id) {
            setCompareReadingId(String(saved.id));
          }
          await loadData(true);
          if (saved?.plant_id) {
            await executeCompare(saved.plant_id, {
              reading_id: saved.id,
              forecast_id: undefined,
              persistAlert: false,
            });
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingReading)}
        title={`Delete reading #${deletingReading?.id}?`}
        description="This permanently removes the reading record from MySQL."
        confirmLabel="Delete Reading"
        loading={deleteLoading}
        onCancel={() => setDeletingReading(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
