import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderComposedChart } from '../utils/charts.js';
import { listPlants } from '../api/plantsApi.js';
import { fetchAllReadingsInRange } from '../api/readingsApi.js';
import { computeGenerationSummary } from '../utils/analytics.js';
import { formatHour12Label, formatTimestamp, getLocalYmdDate } from '../utils/date.js';
import { GENERATION_TABS } from '../components/layout/moduleTabs.js';
import { ModuleSubNav } from '../components/layout/ModuleSubNav.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { ErrorState, LoadingState } from '../components/feedback/Feedback.js';

function getDayBoundsUtc(ymdStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymdStr)) return null;
  const [y, m, d] = ymdStr.split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d, 23, 59, 59, 999);
  return { start_date: start.toISOString(), end_date: end.toISOString() };
}

export function mountHistoricalGenerationPage(container) {
  let destroyed = false;
  let plants = [];
  let plantsLoading = true;
  let plantId = '';
  let selectedDate = getLocalYmdDate(0);

  let readings = [];
  let loading = false;
  let error = null;

  const page = el('div', { className: 'hgp-root' });
  container.appendChild(page);

  const loadReadingsForDay = async (force = false) => {
    const bounds = getDayBoundsUtc(selectedDate);
    if (!plantId || !bounds) return;
    loading = true;
    error = null;
    render();
    try {
      const list = await fetchAllReadingsInRange(
        { plant_id: plantId, start_date: bounds.start_date, end_date: bounds.end_date, pageSize: 500, maxPages: 2 },
        undefined,
        { force }
      );
      if (destroyed) return;
      readings = list.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    } catch (err) {
      if (destroyed) return;
      error = err;
    } finally {
      if (!destroyed) {
        loading = false;
        render();
      }
    }
  };

  const loadInitial = async () => {
    plantsLoading = true;
    render();
    try {
      plants = await listPlants();
      if (destroyed) return;
      if (plants.length > 0 && !plantId) {
        plantId = plants[0].plant_id;
      }
      plantsLoading = false;
      if (plantId) await loadReadingsForDay(false);
      else render();
    } catch (err) {
      if (destroyed) return;
      error = err;
      plantsLoading = false;
      render();
    }
  };

  const render = () => {
    clearEl(page);

    page.appendChild(
      PageHeader({
        breadcrumb: 'GENERATION · HISTORICAL GENERATION',
        title: 'Historical Solar Generation',
        subtitle: 'Inspect recorded hourly generation, irradiation, and thermal telemetry for any solar plant on a selected calendar date.',
        actions: el(
          'button',
          { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading || !plantId, onClick: () => loadReadingsForDay(true) },
          iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }),
          el('span', null, 'Refresh')
        ),
      })
    );

    page.appendChild(ModuleSubNav({ items: GENERATION_TABS, currentPath: '/historical' }));

    const plantSelect = el(
      'select',
      {
        id: 'hgp-plant',
        className: 'select-field',
        disabled: plantsLoading,
        value: plantId,
        onChange: (e) => {
          plantId = e.target.value;
          loadReadingsForDay(false);
        },
      },
      plants.length === 0
        ? el('option', { value: '' }, plantsLoading ? 'Loading plants...' : 'No plants registered')
        : plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name} (${p.installed_capacity_mw} MW)`))
    );
    plantSelect.value = plantId;

    const selectedPlant = plants.find((p) => p.plant_id === plantId) || null;

    page.appendChild(
      el(
        'section',
        { className: 'surface-card hgp-controlsCard', 'aria-label': 'Historical date selection' },
        el(
          'div',
          { className: 'hgp-controlsGrid' },
          el('div', { className: 'hgp-field' }, el('label', { for: 'hgp-plant', className: 'hgp-label' }, 'Solar Plant'), plantSelect),
          el(
            'div',
            { className: 'hgp-field' },
            el('label', { for: 'hgp-date', className: 'hgp-label' }, 'Calendar Date'),
            el('input', {
              id: 'hgp-date',
              type: 'date',
              className: 'input-field mono',
              value: selectedDate,
              onChange: (e) => {
                selectedDate = e.target.value;
                loadReadingsForDay(false);
              },
            })
          ),
          el(
            'div',
            { className: 'hgp-actionsCol' },
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm hgp-dateJumpBtn', onClick: () => { selectedDate = getLocalYmdDate(0); loadReadingsForDay(false); } }, 'Today'),
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm hgp-dateJumpBtn', onClick: () => { selectedDate = getLocalYmdDate(-1); loadReadingsForDay(false); } }, 'Yesterday')
          )
        ),
        selectedPlant
          ? el('div', { className: 'hgp-plantMeta' }, `${selectedPlant.plant_name} (${selectedPlant.plant_id}) · Capacity: ${selectedPlant.installed_capacity_mw} MW · Coordinates: ${Number(selectedPlant.latitude).toFixed(3)}°, ${Number(selectedPlant.longitude).toFixed(3)}°`)
          : null
      )
    );

    if (error && !loading) {
      page.appendChild(ErrorState({ title: 'Failed to load historical readings', error, onRetry: () => loadReadingsForDay(true) }));
      return;
    }

    if (plantsLoading && plants.length === 0) {
      page.appendChild(LoadingState({ variant: 'cards', cards: 4, message: 'Loading plants...' }));
      return;
    }

    const summary = computeGenerationSummary(readings);
    let peakRecord = null;
    for (const r of readings) {
      if (!peakRecord || Number(r.actual_power_kw) > Number(peakRecord.actual_power_kw)) peakRecord = r;
    }

    page.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Daily generation metrics' },
        StatCard({ label: 'Peak Generation', value: summary.maxKw !== null ? summary.maxKw.toLocaleString() : '—', unit: summary.maxKw !== null ? 'kW' : undefined, subtext: peakRecord ? formatTimestamp(peakRecord.timestamp) : 'No readings on date', icon: 'sun', tone: 'accent', highlight: Boolean(peakRecord), loading }),
        StatCard({ label: 'Average Output', value: summary.averageKw !== null ? summary.averageKw.toLocaleString() : '—', unit: summary.averageKw !== null ? 'kW' : undefined, subtext: 'Mean across recorded readings', icon: 'zap', tone: 'info', loading }),
        StatCard({ label: 'Sampled Cumulative', value: summary.totalSampledKw !== null ? summary.totalSampledKw.toLocaleString() : '—', unit: summary.totalSampledKw !== null ? 'kW sum' : undefined, subtext: `${summary.count} logged telemetry points`, icon: 'activity', tone: 'success', loading }),
        StatCard({ label: 'Minimum Output', value: summary.minKw !== null ? summary.minKw.toLocaleString() : '—', unit: summary.minKw !== null ? 'kW' : undefined, subtext: 'Lowest observed reading on date', icon: 'gauge', tone: 'warning', loading })
      )
    );

    if (peakRecord) {
      const hr = new Date(peakRecord.timestamp).getHours();
      page.appendChild(
        el(
          'div',
          { className: 'hgp-peakCallout' },
          iconEl('sun', { size: 15, style: { color: 'var(--color-accent)' } }),
          el('div', { className: 'hgp-peakRow' }, el('span', null, 'Peak power reached'), el('strong', { className: 'mono' }, `${Number(peakRecord.actual_power_kw).toLocaleString()} kW`), el('span', null, `around ${formatHour12Label(hr)} · Irradiation ${Number(peakRecord.irradiation).toFixed(3)} kW/m²`))
        )
      );
    }

    const chartData = readings.map((r) => {
      const d = new Date(r.timestamp);
      return {
        label: new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d),
        actual_power_kw: Number(r.actual_power_kw),
        irradiation: Number(r.irradiation),
      };
    });

    const chartMount = el('div', { style: { width: '100%', height: '275px' } });
    if (chartData.length > 0 && !loading) {
      renderComposedChart(chartMount, chartData, {
        height: 260,
        xKey: 'label',
        series: [
          { key: 'actual_power_kw', name: 'Actual Power (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2.2, unit: 'kW' },
          { key: 'irradiation', name: 'Irradiation (kW/m²)', type: 'line', color: '#2dd4bf', strokeWidth: 1.75, yAxis: 'right', unit: 'kW/m²' },
        ],
        rightAxis: { color: '#2dd4bf', formatter: (v) => v.toFixed(2) },
      });
    }

    page.appendChild(
      ChartCard({
        title: `Generation Curve — ${selectedDate}`,
        subtitle: 'Measured AC power output (kW) with site irradiation (kW/m²)',
        loading,
        isEmpty: chartData.length === 0,
        emptyTitle: `No readings recorded on ${selectedDate}`,
        emptyDescription: 'Choose another calendar date or record telemetry on the Actual Readings page.',
        height: 280,
        children: chartMount,
      })
    );

    const cols = [
      { key: 'id', label: 'ID', mono: true },
      { key: 'timestamp', label: 'Timestamp', render: (r) => formatTimestamp(r.timestamp) },
      { key: 'actual_power_kw', label: 'Actual (kW)', align: 'right', numeric: true, render: (r) => Number(r.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
      { key: 'irradiation', label: 'Irradiation (kW/m²)', align: 'right', numeric: true, render: (r) => Number(r.irradiation).toFixed(3) },
      { key: 'ambient_temperature', label: 'Ambient (°C)', align: 'right', numeric: true, render: (r) => Number(r.ambient_temperature).toFixed(1) },
      { key: 'module_temperature', label: 'Module (°C)', align: 'right', numeric: true, render: (r) => Number(r.module_temperature).toFixed(1) },
      { key: 'source', label: 'Source', mono: true },
    ];

    page.appendChild(
      el(
        'section',
        { className: 'surface-card', style: { padding: '18px' } },
        el(
          'div',
          { className: 'hgp-tableHeader', style: { marginBottom: '12px' } },
          el('div', null, el('h2', { className: 'hgp-tableTitle' }, 'Hourly Telemetry Log'), el('p', { className: 'hgp-tableSub' }, `${readings.length} readings recorded for ${plantId} on ${selectedDate}`))
        ),
        DataTable({ columns: cols, rows: readings, loading, emptyTitle: 'No hourly records for selected date' })
      )
    );
  };

  loadInitial();

  return {
    destroy: () => {
      destroyed = true;
    },
  };
}
