import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  Area,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { previewComparison, runComparison } from '../api/deviationsApi';
import { fetchAllForecastsInRange } from '../api/forecastsApi';
import { listPlants } from '../api/plantsApi';
import { fetchAllReadingsInRange } from '../api/readingsApi';
import { ChartCard } from '../components/charts/ChartCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { LoadingState } from '../components/feedback/LoadingState';
import { FieldHelp, HelpPanel } from '../components/help';
import { ModuleSubNav } from '../components/layout/ModuleSubNav';
import { MONITORING_TABS } from '../components/layout/moduleTabs';
import { PageHeader } from '../components/layout/PageHeader';
import { useToast } from '../context/ToastContext';
import { alignForecastsAndReadings } from '../utils/analytics';
import { formatTimestamp, getPresetDateRange } from '../utils/date';
import styles from './ComparisonPage.module.css';

function getComparisonVerdict(compare) {
  if (!compare) {
    return { tone: 'neutral', label: 'Not Run Yet', boxClass: styles.verdictNeutral };
  }
  if (compare.data_quality_warning) {
    return { tone: 'warning', label: 'DATA QUALITY WARNING', boxClass: styles.verdictWarning };
  }
  if (!compare.daytime) {
    return { tone: 'neutral', label: 'Low Irradiance (Skipped)', boxClass: styles.verdictNeutral };
  }
  if (!compare.deviation_detected) {
    return { tone: 'success', label: 'Within Normal Range', boxClass: styles.verdictSuccess };
  }
  if (compare.severity === 'high') {
    return { tone: 'danger', label: 'High Deviation Detected', boxClass: styles.verdictDanger };
  }
  return { tone: 'warning', label: 'Moderate Deviation Detected', boxClass: styles.verdictWarning };
}

function PairTooltip({ active, payload }) {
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
      <div className="mono" style={{ color: 'var(--color-predicted)', marginTop: 2 }}>
        Predicted: {Number(pt.predicted_power_kw).toLocaleString()} kW
      </div>
      <div className="mono" style={{ color: 'var(--text-primary)', marginTop: 2 }}>
        Difference: {pt.residual_kw >= 0 ? '+' : ''}
        {pt.residual_kw} kW
      </div>
    </div>
  );
}

export function ComparisonPage() {
  const { addToast } = useToast();
  const [searchParams] = useSearchParams();
  const initialPlantParam = searchParams.get('plant_id') || '';
  const initialReadingParam = searchParams.get('reading_id') || '';

  const [plants, setPlants] = useState([]);
  const [readings, setReadings] = useState([]);
  const [forecasts, setForecasts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [selectedPlantId, setSelectedPlantId] = useState(initialPlantParam);
  const [selectedReadingId, setSelectedReadingId] = useState(initialReadingParam);
  const [selectedForecastId, setSelectedForecastId] = useState('');

  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState(null);
  const [compareResult, setCompareResult] = useState(null);

  const loadData = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      try {
        const range = getPresetDateRange('30d');
        const [plantList, readingList, forecastList] = await Promise.all([
          listPlants(undefined, { force }),
          fetchAllReadingsInRange(range, undefined, { force }),
          fetchAllForecastsInRange(range, undefined, { force }).catch(() => []),
        ]);
        setPlants(plantList);
        setReadings(readingList);
        setForecasts(forecastList);
        setSelectedPlantId((prev) => {
          if (prev && plantList.some((p) => p.plant_id === prev)) return prev;
          if (initialPlantParam && plantList.some((p) => p.plant_id === initialPlantParam)) {
            return initialPlantParam;
          }
          return plantList[0]?.plant_id || '';
        });
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [initialPlantParam]
  );

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  const plantReadings = useMemo(
    () =>
      readings
        .filter((r) => r.plant_id === selectedPlantId)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()),
    [readings, selectedPlantId]
  );

  const plantForecasts = useMemo(
    () =>
      forecasts
        .filter((f) => f.plant_id === selectedPlantId)
        .sort(
          (a, b) => new Date(b.forecast_timestamp).getTime() - new Date(a.forecast_timestamp).getTime()
        ),
    [forecasts, selectedPlantId]
  );

  const alignedPairs = useMemo(() => {
    return alignForecastsAndReadings(plantForecasts, plantReadings, 30).map((p) => ({
      ...p,
      label: new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(p.timestamp)),
    }));
  }, [plantForecasts, plantReadings]);

  const executeCompare = useCallback(
    async (persistAlert) => {
      if (!selectedPlantId) return;
      setCompareLoading(true);
      setCompareError(null);
      try {
        const params = {
          reading_id: selectedReadingId ? Number(selectedReadingId) : undefined,
          forecast_id: selectedForecastId ? Number(selectedForecastId) : undefined,
        };
        const res = persistAlert
          ? await runComparison(selectedPlantId, { ...params, create_alert: true })
          : await previewComparison(selectedPlantId, params);
        setCompareResult(res);

        if (res.data_quality_warning) {
          addToast({
            tone: 'warning',
            title: 'Data Quality Warning',
            message: `${selectedPlantId}: input data is suspicious; reading cannot be reliably assessed and alerts were suppressed.`,
          });
        } else if (persistAlert) {
          addToast({
            tone: res.alert_generated ? 'warning' : 'success',
            title: res.alert_generated ? 'Deviation Alert Created' : 'Comparison Complete',
            message: res.alert_generated
              ? `Alert #${res.alert?.id ?? ''} logged for ${selectedPlantId}.`.trim()
              : `Comparison audit finished for ${selectedPlantId}.`,
          });
        } else {
          addToast({
            tone: res.deviation_detected ? 'warning' : 'info',
            title: 'Comparison Complete',
            message: `${selectedPlantId}: ${
              res.deviation_detected ? 'deviation detected' : 'within normal operating range'
            }.`,
          });
        }
      } catch (err) {
        setCompareResult(null);
        setCompareError(err);
      } finally {
        setCompareLoading(false);
      }
    },
    [selectedPlantId, selectedReadingId, selectedForecastId, addToast]
  );

  useEffect(() => {
    if (!selectedPlantId) return;
    executeCompare(false);
    // Run automatic preview when plant changes only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPlantId]);

  const verdict = getComparisonVerdict(compareResult);
  const isDataQualityWarning = Boolean(compareResult?.data_quality_warning);

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="MONITORING & ANALYTICS · COMPARISON"
        title="Prediction vs. Actual Comparison"
        subtitle="Compare actual measured plant generation against saved forecasts and flag operational deviations."
        actions={
          <>
            <Link to="/alerts" className="btn btn-secondary btn-sm">
              <AlertTriangle size={14} />
              <span>View Alerts</span>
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
          </>
        }
      />

      <ModuleSubNav label="Monitoring and Analytics sections" items={MONITORING_TABS} />

      <HelpPanel
        storageKey="tejas.help.comparison"
        title="Comparing Expected vs. Actual Solar Generation"
        summary="Check whether a solar plant produced as much electricity as expected. Large unexpected drops during daylight trigger operational alerts."
        needs="At least one saved forecast and one actual reading for the selected plant."
        firstAction="Select a plant (and optionally a specific reading or forecast), then click Compare Predicted vs Actual."
        outcome="You will see the kW difference, allowed tolerance range, and an option to save a deviation alert if a shortfall is found."
      />

      {loading && plants.length === 0 ? (
        <LoadingState variant="cards" cards={4} message="Loading plants, readings, and forecasts..." />
      ) : error && plants.length === 0 ? (
        <ErrorState
          title="Failed to load comparison data"
          error={error}
          onRetry={() => loadData(true)}
        />
      ) : plants.length === 0 ? (
        <EmptyState
          title="No solar plants registered"
          description="Register a solar plant and record at least one forecast and reading to compare generation."
          action={
            <Link to="/plants" className="btn btn-primary btn-sm">
              Go to Solar Plants
            </Link>
          }
        />
      ) : (
        <>
          <section className={styles.controlsCard} aria-label="Comparison selector">
            <div className={styles.controlsGrid}>
              <div className={styles.field}>
                <label htmlFor="cmp-page-plant" className={styles.label}>
                  Solar Plant
                </label>
                <select
                  id="cmp-page-plant"
                  className="select-field"
                  value={selectedPlantId}
                  onChange={(e) => {
                    setSelectedPlantId(e.target.value);
                    setSelectedReadingId('');
                    setSelectedForecastId('');
                    setCompareError(null);
                  }}
                >
                  {plants.map((p) => (
                    <option key={p.plant_id} value={p.plant_id}>
                      {p.plant_id} — {p.plant_name}
                    </option>
                  ))}
                </select>
                <FieldHelp description="Pick the solar site you want to audit." />
              </div>

              <div className={styles.field}>
                <label htmlFor="cmp-page-reading" className={styles.label}>
                  Actual Reading
                </label>
                <select
                  id="cmp-page-reading"
                  className="select-field"
                  value={selectedReadingId}
                  onChange={(e) => setSelectedReadingId(e.target.value)}
                >
                  <option value="">Latest recorded reading</option>
                  {plantReadings.map((r) => (
                    <option key={r.id} value={r.id}>
                      #{r.id} · {Number(r.actual_power_kw).toFixed(0)} kW ({formatTimestamp(r.timestamp)})
                    </option>
                  ))}
                </select>
                <FieldHelp description="Measured output from the plant's meter/inverter." />
              </div>

              <div className={styles.field}>
                <label htmlFor="cmp-page-forecast" className={styles.label}>
                  Saved Forecast
                </label>
                <select
                  id="cmp-page-forecast"
                  className="select-field"
                  value={selectedForecastId}
                  onChange={(e) => setSelectedForecastId(e.target.value)}
                >
                  <option value="">Latest saved forecast</option>
                  {plantForecasts.map((f) => (
                    <option key={f.id} value={f.id}>
                      #{f.id} · {Number(f.predicted_power_kw).toFixed(0)} kW (
                      {formatTimestamp(f.forecast_timestamp)})
                    </option>
                  ))}
                </select>
                <FieldHelp description="Expected electricity estimate to compare against." />
              </div>
            </div>

            <div className={styles.actionRow}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!selectedPlantId || compareLoading}
                onClick={() => executeCompare(false)}
              >
                {compareLoading ? <Loader2 size={14} className="spin" /> : <GitCompareArrows size={14} />}
                <span>Compare Predicted vs Actual</span>
              </button>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!selectedPlantId || compareLoading}
                onClick={() => executeCompare(true)}
              >
                <ShieldAlert size={14} />
                <span>Compare &amp; Save Alert</span>
              </button>
            </div>
          </section>

          {compareError ? (
            <ErrorState
              title="Comparison unavailable for selection"
              error={compareError}
              onRetry={() => executeCompare(false)}
            />
          ) : compareResult ? (
            <section className={styles.resultCard} aria-label="Comparison result">
              <div className={styles.metricsGrid}>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Predicted Power</span>
                  <span className={styles.metricVal} style={{ color: 'var(--color-predicted)' }}>
                    {Number(compareResult.predicted_power_kw).toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}{' '}
                    <span className={styles.unit}>kW</span>
                  </span>
                  <span className={styles.metricSub}>Forecast #{compareResult.forecast_id}</span>
                </div>

                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Actual Power</span>
                  <span className={styles.metricVal} style={{ color: 'var(--color-accent)' }}>
                    {Number(compareResult.actual_power_kw).toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}{' '}
                    <span className={styles.unit}>kW</span>
                  </span>
                  <span className={styles.metricSub}>Reading #{compareResult.reading_id}</span>
                </div>

                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Difference (Actual − Predicted)</span>
                  <span className={styles.metricVal}>
                    {compareResult.residual_kw >= 0 ? '+' : ''}
                    {Number(compareResult.residual_kw).toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}{' '}
                    <span className={styles.unit}>kW</span>
                  </span>
                  <span className={styles.metricSub}>
                    Threshold ±{Number(compareResult.threshold_kw).toLocaleString()} kW
                  </span>
                </div>

                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Deviation Percentage</span>
                  <span className={styles.metricVal}>
                    {compareResult.deviation_percent !== null &&
                    compareResult.deviation_percent !== undefined
                      ? `${compareResult.deviation_percent}%`
                      : '—'}
                  </span>
                  <span className={styles.metricSub}>
                    Irradiance: {Number(compareResult.irradiation).toFixed(2)} kW/m²
                  </span>
                </div>
              </div>

              <div className={`${styles.verdictBanner} ${verdict.boxClass}`}>
                <div className={styles.verdictContent}>
                  <div className={styles.verdictBadgeRow}>
                    <StatusIndicator tone={verdict.tone} label={verdict.label} />
                    {isDataQualityWarning ? (
                      <StatusIndicator tone="neutral" label="Suspicious Input · Alert Suppressed" />
                    ) : null}
                    <span className={styles.reasonText}>{compareResult.reason}</span>
                  </div>
                  {isDataQualityWarning ? (
                    <div className={styles.dqDetails}>
                      <p className={styles.dqSummary}>
                        This reading cannot be reliably assessed against expected generation because its
                        input data is suspicious. Normal-range status is withheld and operational
                        deviation alerts are suppressed.
                      </p>
                      {Array.isArray(compareResult.data_quality_reasons) &&
                      compareResult.data_quality_reasons.length > 0 ? (
                        <ul className={styles.dqList}>
                          {compareResult.data_quality_reasons.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {compareResult.alert_generated ? (
                  <Link to="/alerts" className="btn btn-secondary btn-sm">
                    <CheckCircle2 size={13} />
                    <span>Open Alert #{compareResult.alert?.id}</span>
                  </Link>
                ) : null}
              </div>
            </section>
          ) : (
            <EmptyState
              icon={GitCompareArrows}
              title="Ready to compare forecast and actual generation"
              description="Select a plant, reading, and forecast pair, then click Compare Predicted vs Actual."
            />
          )}

          <ChartCard
            title="Aligned Predicted vs. Actual Power Curve"
            subtitle="Matched forecast and actual reading pairs within ±30 minutes for the selected plant"
            guide="Amber area shows measured plant power (kW); dashed blue line shows expected forecast power (kW). Wider gaps indicate under- or over-generation."
            loading={loading}
            isEmpty={alignedPairs.length === 0}
            emptyTitle="No aligned forecast/reading pairs in last 30 days"
            emptyDescription="Record an actual reading and save a forecast near the same hour to visualize comparison trends."
            height={280}
          >
            <div style={{ width: '100%', height: 280 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={alignedPairs} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cmpPageActual" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.32} />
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
                  <Tooltip content={<PairTooltip />} />
                  <Legend verticalAlign="top" align="right" height={28} wrapperStyle={{ fontFamily: 'var(--font-mono)', fontSize: 11 }} />
                  <Area
                    type="monotone"
                    dataKey="actual_power_kw"
                    name="Actual Power (kW)"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    fill="url(#cmpPageActual)"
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
              </ResponsiveContainer>
            </div>
          </ChartCard>
        </>
      )}
    </div>
  );
}
