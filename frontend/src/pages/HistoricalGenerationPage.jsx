import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Award,
  CalendarDays,
  Cpu,
  Flame,
  RefreshCw,
  Sun,
  TrendingUp,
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
import { listPlants } from '../api/plantsApi';
import { fetchAllReadingsInRange, listReadings } from '../api/readingsApi';
import { ChartCard } from '../components/charts/ChartCard';
import { DataTable } from '../components/data-display/DataTable';
import { StatCard } from '../components/data-display/StatCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { LoadingState } from '../components/feedback/LoadingState';
import { FieldHelp, HelpPanel } from '../components/help';
import { ModuleSubNav } from '../components/layout/ModuleSubNav';
import { GENERATION_TABS } from '../components/layout/moduleTabs';
import { PageHeader } from '../components/layout/PageHeader';
import { computeGenerationSummary } from '../utils/analytics';
import { formatHour12Label, getLocalYmdDate } from '../utils/date';
import styles from './HistoricalGenerationPage.module.css';

function toLocalYmd(isoString) {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getLocalDayUtcBounds(ymd) {
  const [year, month, day] = ymd.split('-').map(Number);
  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  return {
    start_date: start.toISOString(),
    end_date: end.toISOString(),
  };
}

function HistoricalTooltip({ active, payload }) {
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
        {pt.hourLabel} ({pt.readingCount} reading{pt.readingCount === 1 ? '' : 's'})
      </div>
      <div className="mono" style={{ fontWeight: 700, color: 'var(--color-accent)', marginTop: 4 }}>
        Avg Power: {pt.avgPowerKw.toLocaleString()} kW
      </div>
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-primary)', marginTop: 2 }}>
        Max Power: {pt.maxPowerKw.toLocaleString()} kW
      </div>
      <div className="mono" style={{ fontSize: 11, color: 'var(--color-teal)', marginTop: 2 }}>
        Avg Irradiation: {pt.avgIrradiation.toFixed(3)} kW/m²
      </div>
    </div>
  );
}

export function HistoricalGenerationPage() {
  const [searchParams] = useSearchParams();
  const requestedPlant = searchParams.get('plant_id') || '';
  const requestedDate = searchParams.get('date') || '';

  const [plants, setPlants] = useState([]);
  const [selectedPlantId, setSelectedPlantId] = useState(requestedPlant);
  const [selectedDate, setSelectedDate] = useState(
    /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : getLocalYmdDate(0)
  );

  const [readings, setReadings] = useState([]);
  const [latestRecordedDate, setLatestRecordedDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [readingsLoading, setReadingsLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadPlants = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const plantList = await listPlants();
      setPlants(plantList);
      setSelectedPlantId((prev) => {
        if (prev && plantList.some((p) => p.plant_id === prev)) return prev;
        if (requestedPlant && plantList.some((p) => p.plant_id === requestedPlant)) {
          return requestedPlant;
        }
        return plantList[0]?.plant_id || '';
      });
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [requestedPlant]);

  useEffect(() => {
    loadPlants();
  }, [loadPlants]);

  const loadDailyReadings = useCallback(
    async (plantId, ymd, force = false) => {
      if (!plantId || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
        setReadings([]);
        return;
      }

      setReadingsLoading(true);
      setError(null);
      try {
        const bounds = getLocalDayUtcBounds(ymd);
        const [dayReadings, latestList] = await Promise.all([
          fetchAllReadingsInRange(
            { plant_id: plantId, ...bounds },
            undefined,
            { force }
          ),
          listReadings({ plant_id: plantId, limit: 1 }, undefined, { force }).catch(() => []),
        ]);

        // Filter strictly to the selected local calendar date
        const filtered = dayReadings.filter((r) => toLocalYmd(r.timestamp) === ymd);
        setReadings(filtered);

        if (Array.isArray(latestList) && latestList.length > 0) {
          setLatestRecordedDate(toLocalYmd(latestList[0].timestamp));
        } else {
          setLatestRecordedDate('');
        }
      } catch (err) {
        setError(err);
        setReadings([]);
      } finally {
        setReadingsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!selectedPlantId || !selectedDate) return;
    loadDailyReadings(selectedPlantId, selectedDate, false);
  }, [selectedPlantId, selectedDate, loadDailyReadings]);

  const selectedPlant = useMemo(
    () => plants.find((p) => p.plant_id === selectedPlantId) || null,
    [plants, selectedPlantId]
  );

  const genSummary = useMemo(() => computeGenerationSummary(readings), [readings]);

  const hourlyRows = useMemo(() => {
    if (readings.length === 0) return [];
    const buckets = new Map();

    for (const r of readings) {
      const dt = new Date(r.timestamp);
      if (Number.isNaN(dt.getTime())) continue;
      const hour = dt.getHours();
      if (!buckets.has(hour)) {
        buckets.set(hour, {
          hour,
          readings: [],
        });
      }
      buckets.get(hour).readings.push(r);
    }

    const rows = [...buckets.values()]
      .sort((a, b) => a.hour - b.hour)
      .map((bucket) => {
        const count = bucket.readings.length;
        let powerSum = 0;
        let maxPower = -Infinity;
        let irrSum = 0;
        let ambSum = 0;
        let modSum = 0;

        for (const item of bucket.readings) {
          const pwr = Number(item.actual_power_kw) || 0;
          powerSum += pwr;
          if (pwr > maxPower) maxPower = pwr;
          irrSum += Number(item.irradiation) || 0;
          ambSum += Number(item.ambient_temperature) || 0;
          modSum += Number(item.module_temperature) || 0;
        }

        return {
          id: `${selectedPlantId}-${selectedDate}-${bucket.hour}`,
          hour: bucket.hour,
          hourShort: `${String(bucket.hour).padStart(2, '0')}:00`,
          hourLabel: formatHour12Label(bucket.hour),
          readingCount: count,
          avgPowerKw: Number((powerSum / count).toFixed(2)),
          maxPowerKw: Number(maxPower.toFixed(2)),
          avgIrradiation: Number((irrSum / count).toFixed(3)),
          avgAmbientTemp: Number((ambSum / count).toFixed(1)),
          avgModuleTemp: Number((modSum / count).toFixed(1)),
        };
      });

    return rows;
  }, [readings, selectedPlantId, selectedDate]);

  const peakHourRow = useMemo(() => {
    if (hourlyRows.length === 0) return null;
    return hourlyRows.reduce((best, row) => {
      if (!best) return row;
      if (row.maxPowerKw > best.maxPowerKw) return row;
      if (row.maxPowerKw === best.maxPowerKw && row.avgPowerKw > best.avgPowerKw) return row;
      return best;
    }, null);
  }, [hourlyRows]);

  const peakIrradiation = useMemo(() => {
    if (readings.length === 0) return null;
    return Math.max(...readings.map((r) => Number(r.irradiation) || 0));
  }, [readings]);

  const columns = [
    {
      key: 'hourLabel',
      label: 'Hour (Local Time)',
      mono: true,
      render: (row) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>{row.hourLabel}</span>
          {peakHourRow && row.hour === peakHourRow.hour ? (
            <StatusIndicator tone="success" label="Max Hour" />
          ) : null}
        </div>
      ),
    },
    {
      key: 'readingCount',
      label: 'Readings',
      align: 'right',
      numeric: true,
    },
    {
      key: 'avgPowerKw',
      label: 'Avg Power (kW)',
      align: 'right',
      numeric: true,
      render: (row) => (
        <strong className="mono" style={{ color: 'var(--color-accent)' }}>
          {row.avgPowerKw.toLocaleString(undefined, { maximumFractionDigits: 2 })} kW
        </strong>
      ),
    },
    {
      key: 'maxPowerKw',
      label: 'Max Power (kW)',
      align: 'right',
      numeric: true,
      render: (row) => (
        <span className="mono">
          {row.maxPowerKw.toLocaleString(undefined, { maximumFractionDigits: 2 })} kW
        </span>
      ),
    },
    {
      key: 'avgIrradiation',
      label: 'Irradiation (kW/m²)',
      align: 'right',
      numeric: true,
      render: (row) => row.avgIrradiation.toFixed(3),
    },
    {
      key: 'avgAmbientTemp',
      label: 'Ambient (°C)',
      align: 'right',
      numeric: true,
      render: (row) => row.avgAmbientTemp.toFixed(1),
    },
    {
      key: 'avgModuleTemp',
      label: 'Module (°C)',
      align: 'right',
      numeric: true,
      render: (row) => row.avgModuleTemp.toFixed(1),
    },
  ];

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="GENERATION · HISTORICAL GENERATION"
        title="Historical Generation"
        subtitle="Select a solar plant and calendar date to inspect recorded hourly electricity generation and highlight peak hours."
        actions={
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => loadDailyReadings(selectedPlantId, selectedDate, true)}
            disabled={loading || readingsLoading || !selectedPlantId}
          >
            <RefreshCw size={14} className={readingsLoading ? 'spin' : ''} />
            <span>Refresh</span>
          </button>
        }
      />

      <ModuleSubNav label="Generation sections" items={GENERATION_TABS} />

      <HelpPanel
        storageKey="tejas.help.historical"
        title="Viewing Past Daily Solar Generation"
        summary="Inspect hour-by-hour actual electricity produced by a plant on any calendar date and spot the peak sunlight generation hour."
        needs="At least one registered solar plant with recorded readings on the chosen date."
        firstAction="Select a solar plant and calendar date, then click Load Historical Readings."
        outcome="You will see daily summary totals, the highest output hour, an hourly chart, and a breakdown table."
      />

      {loading ? (
        <LoadingState variant="cards" cards={4} message="Loading solar plants..." />
      ) : error && plants.length === 0 ? (
        <ErrorState
          title="Failed to load solar plants"
          error={error}
          onRetry={loadPlants}
        />
      ) : plants.length === 0 ? (
        <EmptyState
          icon={Cpu}
          title="No solar plants registered"
          description="Register a solar plant first to query its historical electricity generation records."
          action={
            <Link to="/plants" className="btn btn-primary btn-sm">
              <span>Register Solar Plant</span>
            </Link>
          }
        />
      ) : (
        <>
          {/* Plant & Date Selection Controls */}
          <section className={styles.controlsCard} aria-label="Historical generation filters">
            <div className={styles.controlsGrid}>
              <div className={styles.field}>
                <label htmlFor="hist-plant" className={styles.label}>
                  01 · Select Solar Plant
                </label>
                <select
                  id="hist-plant"
                  className="select-field"
                  value={selectedPlantId}
                  onChange={(e) => setSelectedPlantId(e.target.value)}
                >
                  {plants.map((plant) => (
                    <option key={plant.plant_id} value={plant.plant_id}>
                      {plant.plant_id} — {plant.plant_name} ({plant.installed_capacity_mw} MW)
                    </option>
                  ))}
                </select>
                <FieldHelp description="Pick which solar plant's daily history you want to inspect." />
              </div>

              <div className={styles.field}>
                <label htmlFor="hist-date" className={styles.label}>
                  02 · Select Date
                </label>
                <input
                  id="hist-date"
                  type="date"
                  className="input-field mono"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
                <FieldHelp description="Choose any past or current date to load hourly generation totals." />
              </div>

              <div className={styles.actionsCol}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={readingsLoading || !selectedPlantId || !selectedDate}
                  onClick={() => loadDailyReadings(selectedPlantId, selectedDate, true)}
                >
                  <CalendarDays size={15} />
                  <span>{readingsLoading ? 'Loading Readings...' : 'Load Historical Readings'}</span>
                </button>
              </div>
            </div>

            {selectedPlant ? (
              <div className={styles.plantMeta}>
                <span>
                  Plant: <strong>{selectedPlant.plant_name}</strong> ({selectedPlant.plant_id})
                </span>
                <span>
                  Installed Capacity:{' '}
                  <strong>
                    {(Number(selectedPlant.installed_capacity_mw) * 1000).toLocaleString()} kW
                  </strong>{' '}
                  ({selectedPlant.installed_capacity_mw} MW)
                </span>
                {latestRecordedDate ? (
                  <span>
                    Latest recorded date:{' '}
                    <button
                      type="button"
                      className={styles.dateJumpBtn}
                      onClick={() => setSelectedDate(latestRecordedDate)}
                    >
                      {latestRecordedDate}
                    </button>
                  </span>
                ) : null}
              </div>
            ) : null}
          </section>

          {error ? (
            <ErrorState
              title="Failed to retrieve historical readings"
              error={error}
              onRetry={() => loadDailyReadings(selectedPlantId, selectedDate, true)}
            />
          ) : (
            <>
              {/* Daily Summary KPIs */}
              <section className="grid-kpis" aria-label="Daily generation summary">
                <StatCard
                  label="Recorded Samples"
                  value={readings.length}
                  subtext={
                    hourlyRows.length > 0
                      ? `Across ${hourlyRows.length} hour${hourlyRows.length === 1 ? '' : 's'} on ${selectedDate}`
                      : `No readings on ${selectedDate}`
                  }
                  icon={Activity}
                  tone="neutral"
                  loading={readingsLoading}
                />

                <StatCard
                  label="Maximum Generation Hour"
                  value={peakHourRow ? peakHourRow.hourShort : '—'}
                  trend={
                    peakHourRow
                      ? `${peakHourRow.maxPowerKw.toLocaleString()} kW peak`
                      : undefined
                  }
                  subtext={
                    peakHourRow
                      ? `${peakHourRow.hourLabel} (avg ${peakHourRow.avgPowerKw.toLocaleString()} kW)`
                      : 'Awaiting readings for selected date'
                  }
                  icon={Award}
                  tone="success"
                  highlight={Boolean(peakHourRow)}
                  loading={readingsLoading}
                />

                <StatCard
                  label="Average Power"
                  value={
                    genSummary.averageKw !== null
                      ? genSummary.averageKw.toLocaleString(undefined, {
                          maximumFractionDigits: 1,
                        })
                      : '—'
                  }
                  unit={genSummary.averageKw !== null ? 'kW' : undefined}
                  subtext="Mean recorded AC power on selected date"
                  icon={Flame}
                  tone="accent"
                  loading={readingsLoading}
                />

                <StatCard
                  label="Peak Irradiation"
                  value={peakIrradiation !== null ? peakIrradiation.toFixed(3) : '—'}
                  unit={peakIrradiation !== null ? 'kW/m²' : undefined}
                  subtext="Maximum solar irradiance recorded on date"
                  icon={Sun}
                  tone="info"
                  loading={readingsLoading}
                />
              </section>

              {peakHourRow ? (
                <div className={styles.peakCallout} role="status">
                  <TrendingUp size={16} style={{ color: 'var(--color-success)', flexShrink: 0 }} />
                  <span>
                    <strong>Maximum Generation Hour:</strong> {peakHourRow.hourLabel} reached{' '}
                    <strong>{peakHourRow.maxPowerKw.toLocaleString()} kW</strong> (hourly average{' '}
                    {peakHourRow.avgPowerKw.toLocaleString()} kW at{' '}
                    {peakHourRow.avgIrradiation.toFixed(3)} kW/m² mean irradiation).
                  </span>
                </div>
              ) : null}

              {/* Daytime Generation Chart */}
              <ChartCard
                title={`Hourly Solar Generation — ${selectedPlant?.plant_name || selectedPlantId} (${selectedDate})`}
                subtitle="Hourly average actual AC power (kW) and solar irradiation (kW/m²) from recorded readings"
                loading={readingsLoading}
                isEmpty={!readingsLoading && hourlyRows.length === 0}
                emptyMessage={`No historical generation records found for ${selectedPlantId} on ${selectedDate}.`}
                height={320}
              >
                <ResponsiveContainer width="100%" height={320}>
                  <ComposedChart
                    data={hourlyRows}
                    margin={{ top: 10, right: 18, left: 4, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id="histActualGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.34} />
                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="var(--grid-line)" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="hourShort"
                      tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                      axisLine={{ stroke: 'var(--border-subtle)' }}
                      tickLine={false}
                    />
                    <YAxis
                      yAxisId="kw"
                      tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      unit=" kW"
                      width={72}
                    />
                    <YAxis
                      yAxisId="irr"
                      orientation="right"
                      tick={{ fill: 'var(--color-teal)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                    <Tooltip content={<HistoricalTooltip />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area
                      yAxisId="kw"
                      type="monotone"
                      dataKey="avgPowerKw"
                      name="Avg Actual Power (kW)"
                      stroke="#f59e0b"
                      strokeWidth={2.2}
                      fill="url(#histActualGrad)"
                    />
                    <Line
                      yAxisId="irr"
                      type="monotone"
                      dataKey="avgIrradiation"
                      name="Avg Irradiation (kW/m²)"
                      stroke="#2dd4bf"
                      strokeWidth={1.8}
                      dot={{ r: 3 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </ChartCard>

              {/* Empty helper when selected date has no records */}
              {!readingsLoading && hourlyRows.length === 0 ? (
                <EmptyState
                  icon={CalendarDays}
                  title={`No readings recorded for ${selectedPlantId} on ${selectedDate}`}
                  description={
                    latestRecordedDate
                      ? `The most recent historical reading for ${selectedPlantId} was recorded on ${latestRecordedDate}.`
                      : 'No historical actual readings have been logged for this plant yet.'
                  }
                  action={
                    latestRecordedDate && latestRecordedDate !== selectedDate ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setSelectedDate(latestRecordedDate)}
                      >
                        <span>Jump to {latestRecordedDate}</span>
                      </button>
                    ) : (
                      <Link to="/readings" className="btn btn-secondary btn-sm">
                        <span>Log Actual Reading</span>
                      </Link>
                    )
                  }
                />
              ) : (
                <section aria-label="Hourly historical generation breakdown">
                  <div className={styles.tableHeader}>
                    <div>
                      <h2 className={styles.tableTitle}>Hourly Generation Breakdown</h2>
                      <p className={styles.tableSub}>
                        Structured hourly summary for {selectedDate} — peak generation hour is highlighted
                      </p>
                    </div>
                  </div>
                  <DataTable
                    columns={columns}
                    rows={hourlyRows}
                    loading={readingsLoading}
                    rowClassName={(row) =>
                      peakHourRow && row.hour === peakHourRow.hour ? styles.peakRow : ''
                    }
                    emptyTitle="No hourly data available"
                    emptyDescription="Select a date with recorded readings."
                  />
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
