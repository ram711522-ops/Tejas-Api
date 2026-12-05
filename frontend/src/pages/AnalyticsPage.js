import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderBarChart, renderComposedChart, renderScatterChart } from '../utils/charts.js';
import { listAlerts, previewComparison } from '../api/alertsApi.js';
import { fetchAllForecastsInRange } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { fetchAllReadingsInRange } from '../api/readingsApi.js';
import {
  alignForecastsAndReadings,
  buildDeviationBreakdown,
  buildPlantComparisonData,
  computeAccuracyMetrics,
  matchesTimeOfDayWindow,
} from '../utils/analytics.js';
import { formatTimestamp, getPresetDateRange, toUtcIso } from '../utils/date.js';
import { MONITORING_TABS } from '../components/layout/moduleTabs.js';
import { ModuleSubNav } from '../components/layout/ModuleSubNav.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ErrorState } from '../components/feedback/Feedback.js';

export function mountAnalyticsPage(container, { searchParams }) {
  let destroyed = false;
  const initialPlantId = searchParams?.get('plant_id') || '';

  let loading = true;
  let error = null;
  let plants = [];
  let forecasts = [];
  let readings = [];
  let alerts = [];

  let plantFilter = initialPlantId || 'all';
  let dateWindow = '30d';
  let customStart = '';
  let customEnd = '';
  let timeOfDay = 'all';
  let daytimeOnly = true;
  let activeTab = 'overview';

  let comparePlantId = initialPlantId || '';
  let compareResult = null;
  let compareError = null;
  let compareLoading = false;

  const page = el('div', { className: 'anp-root' });
  container.appendChild(page);

  const runLiveCompare = async (pid) => {
    if (!pid) return;
    compareLoading = true;
    compareError = null;
    render();
    try {
      const res = await previewComparison(pid);
      if (destroyed) return;
      compareResult = res;
    } catch (err) {
      if (destroyed) return;
      compareResult = null;
      compareError = err;
    } finally {
      if (!destroyed) {
        compareLoading = false;
        render();
      }
    }
  };

  const loadData = async (force = false) => {
    loading = true;
    error = null;
    render();
    try {
      let range;
      if (dateWindow === 'custom' && customStart && customEnd) {
        range = { start_date: toUtcIso(customStart), end_date: toUtcIso(customEnd) };
      } else {
        range = getPresetDateRange(dateWindow === 'custom' ? '30d' : dateWindow);
      }
      const queryFilter = {
        plant_id: plantFilter === 'all' ? undefined : plantFilter,
        ...range,
      };
      const [pList, fList, rList, aList] = await Promise.all([
        listPlants(undefined, { force }),
        fetchAllForecastsInRange(queryFilter, undefined, { force }),
        fetchAllReadingsInRange(queryFilter, undefined, { force }),
        listAlerts({ plant_id: plantFilter === 'all' ? undefined : plantFilter, limit: 200 }, undefined, { force }),
      ]);
      if (destroyed) return;
      plants = pList;
      forecasts = fList;
      readings = rList;
      alerts = aList;
      if (!comparePlantId && plants.length > 0) {
        comparePlantId = plantFilter !== 'all' ? plantFilter : plants[0].plant_id;
      }
      loading = false;
      render();
      if (comparePlantId && !compareResult && !compareError) {
        runLiveCompare(comparePlantId);
      }
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
      render();
    }
  };

  const render = () => {
    clearEl(page);

    const scopedReadings = readings.filter((r) => matchesTimeOfDayWindow(r.timestamp, timeOfDay));
    const scopedForecasts = forecasts.filter((f) => matchesTimeOfDayWindow(f.forecast_timestamp, timeOfDay));
    const pairs = alignForecastsAndReadings(scopedForecasts, scopedReadings, 30);
    const accuracy = computeAccuracyMetrics(pairs, { daytimeOnly });
    const plantCompareData = buildPlantComparisonData(plants, scopedReadings, scopedForecasts, alerts);
    const devBreakdown = buildDeviationBreakdown(alerts, plants);

    page.appendChild(
      PageHeader({
        breadcrumb: 'MONITORING & ANALYTICS · ANALYTICS',
        title: 'Solar Fleet Analytics',
        subtitle: 'Accuracy metrics (MAE, RMSE, MAPE, Bias), irradiance correlation, plant benchmarking, and deviation breakdown.',
        actions: el(
          'button',
          { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => loadData(true) },
          iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }),
          el('span', null, 'Refresh')
        ),
      })
    );

    page.appendChild(ModuleSubNav({ items: MONITORING_TABS, currentPath: '/analytics' }));

    // Toolbar
    const pSel = el(
      'select',
      { className: 'select-field anp-filterSelect', 'aria-label': 'Filter analytics by plant', value: plantFilter, onChange: (e) => { plantFilter = e.target.value; loadData(false); } },
      el('option', { value: 'all' }, 'All Plants'),
      ...plants.map((p) => el('option', { value: p.plant_id }, p.plant_id))
    );
    pSel.value = plantFilter;

    const wSel = el(
      'select',
      {
        className: 'select-field anp-filterSelect',
        'aria-label': 'Date window',
        value: dateWindow,
        onChange: (e) => { dateWindow = e.target.value; if (dateWindow !== 'custom') loadData(false); else render(); },
      },
      el('option', { value: '24h' }, 'Last 24h'),
      el('option', { value: '7d' }, 'Last 7d'),
      el('option', { value: '30d' }, 'Last 30d'),
      el('option', { value: 'custom' }, 'Custom Range')
    );
    wSel.value = dateWindow;

    const todSel = el(
      'select',
      { className: 'select-field anp-filterSelect', 'aria-label': 'Time of day window', value: timeOfDay, onChange: (e) => { timeOfDay = e.target.value; render(); } },
      el('option', { value: 'all' }, 'All Hours'),
      el('option', { value: 'morning' }, 'Morning (05–11)'),
      el('option', { value: 'solar_peak' }, 'Solar Peak (11–15)'),
      el('option', { value: 'afternoon' }, 'Afternoon (15–19)')
    );
    todSel.value = timeOfDay;

    page.appendChild(
      el(
        'section',
        { className: 'anp-toolbar' },
        el(
          'div',
          { className: 'anp-toolbarTop' },
          el(
            'div',
            { className: 'anp-filtersLeft' },
            pSel,
            wSel,
            todSel,
            el(
              'label',
              { className: 'anp-daytimeToggle' },
              el('input', { type: 'checkbox', checked: daytimeOnly, onChange: (e) => { daytimeOnly = e.target.checked; render(); } }),
              el('span', null, 'Daytime Only (>0.05 kW/m²)')
            )
          ),
          el('span', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${pairs.length} matched pair${pairs.length === 1 ? '' : 's'}`)
        ),
        dateWindow === 'custom'
          ? el(
              'div',
              { className: 'anp-customRangeRow' },
              el('div', { className: 'anp-ctrlGroup' }, el('label', { className: 'anp-ctrlLabel' }, 'Start'), el('input', { type: 'datetime-local', className: 'input-field mono', value: customStart, onInput: (e) => { customStart = e.target.value; } })),
              el('div', { className: 'anp-ctrlGroup' }, el('label', { className: 'anp-ctrlLabel' }, 'End'), el('input', { type: 'datetime-local', className: 'input-field mono', value: customEnd, onInput: (e) => { customEnd = e.target.value; } })),
              el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: !customStart || !customEnd, onClick: () => loadData(true) }, 'Apply Range')
            )
          : null
      )
    );

    if (error && !loading) {
      page.appendChild(ErrorState({ title: 'Failed to load analytics', error, onRetry: () => loadData(true) }));
      return;
    }

    page.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Accuracy KPIs' },
        StatCard({ label: 'Mean Absolute Error', value: accuracy.maeKw !== null ? accuracy.maeKw.toLocaleString() : '—', unit: accuracy.maeKw !== null ? 'kW' : undefined, subtext: `Across ${accuracy.count} matched pairs`, icon: 'gauge', tone: 'info', loading }),
        StatCard({ label: 'Root Mean Sq Error', value: accuracy.rmseKw !== null ? accuracy.rmseKw.toLocaleString() : '—', unit: accuracy.rmseKw !== null ? 'kW' : undefined, subtext: 'Penalizes large residual spikes', icon: 'trending-up', tone: 'accent', loading }),
        StatCard({ label: 'Mean Abs Pct Error', value: accuracy.mapePercent !== null ? `${accuracy.mapePercent}%` : '—', subtext: daytimeOnly ? 'Daytime active hours' : 'All positive readings', icon: 'bar-chart-3', tone: 'success', loading }),
        StatCard({ label: 'Mean Bias', value: accuracy.meanBiasKw !== null ? `${accuracy.meanBiasKw >= 0 ? '+' : ''}${accuracy.meanBiasKw}` : '—', unit: accuracy.meanBiasKw !== null ? 'kW' : undefined, subtext: 'Actual − Predicted average', icon: 'activity', tone: 'warning', loading })
      )
    );

    // Tab bar
    page.appendChild(
      el(
        'div',
        { className: 'anp-tabBar', role: 'tablist', 'aria-label': 'Analytics sections' },
        el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'overview'), className: `anp-tabBtn ${activeTab === 'overview' ? 'anp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'overview'; render(); } }, 'Accuracy & Correlation'),
        el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'plants'), className: `anp-tabBtn ${activeTab === 'plants' ? 'anp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'plants'; render(); } }, 'Plant Comparison'),
        el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'deviations'), className: `anp-tabBtn ${activeTab === 'deviations' ? 'anp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'deviations'; render(); } }, 'Deviation Breakdown')
      )
    );

    if (activeTab === 'overview') {
      const residualData = pairs.slice(-40).map((p) => ({
        label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit' }).format(new Date(p.timestamp)),
        actual_power_kw: p.actual_power_kw,
        predicted_power_kw: p.predicted_power_kw,
      }));
      const trajMount = el('div', { style: { width: '100%', height: '275px' } });
      if (residualData.length > 0 && !loading) {
        renderComposedChart(trajMount, residualData, {
          height: 255,
          xKey: 'label',
          series: [
            { key: 'actual_power_kw', name: 'Actual (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2, unit: 'kW' },
            { key: 'predicted_power_kw', name: 'Predicted (kW)', type: 'line', color: '#38bdf8', strokeWidth: 2, dashed: true, unit: 'kW' },
          ],
        });
      }

      const scatterMount = el('div', { style: { width: '100%', height: '275px' } });
      const scatterPts = scopedReadings.slice(-120).map((r) => ({
        plant_id: r.plant_id,
        irradiation: Number(r.irradiation),
        actual_power_kw: Number(r.actual_power_kw),
      }));
      if (scatterPts.length > 0 && !loading) {
        renderScatterChart(scatterMount, scatterPts, { height: 255 });
      }

      page.appendChild(
        el(
          'div',
          { className: 'anp-splitCharts' },
          ChartCard({ title: 'Matched Trajectory (kW)', subtitle: 'Forecast vs actual pairs within ±30 min', loading, isEmpty: residualData.length === 0, height: 280, children: trajMount }),
          ChartCard({ title: 'Irradiation vs Actual Generation', subtitle: 'Empirical solar yield response curve', loading, isEmpty: scatterPts.length === 0, height: 280, children: scatterMount })
        )
      );

      // Live Backend Compare Workbench
      if (plants.length > 0) {
        const cmpSel = el(
          'select',
          {
            className: 'select-field',
            value: comparePlantId,
            onChange: (e) => { comparePlantId = e.target.value; runLiveCompare(comparePlantId); },
          },
          ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name}`))
        );
        cmpSel.value = comparePlantId;

        page.appendChild(
          el(
            'section',
            { className: 'anp-compareWorkbench' },
            el(
              'div',
              { className: 'anp-compareHeader' },
              el('div', null, el('h2', { className: 'anp-compareTitle' }, 'Live Deviation Check Workbench'), el('p', { className: 'anp-compareSub' }, 'Queries GET /plants/{id}/compare for the latest forecast vs reading')),
              el(
                'div',
                { className: 'anp-compareControls' },
                el('div', { className: 'anp-ctrlGroup' }, el('span', { className: 'anp-ctrlLabel' }, 'Plant'), cmpSel),
                el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: compareLoading, onClick: () => runLiveCompare(comparePlantId) }, iconEl(compareLoading ? 'loader' : 'refresh-cw', { size: 13, className: compareLoading ? 'spin' : '' }), el('span', null, 'Check'))
              )
            ),
            compareError
              ? el('div', { style: { fontSize: '12.5px', color: 'var(--text-secondary)' } }, compareError.message)
              : compareResult
                ? el(
                    'div',
                    { className: 'anp-compareMetrics' },
                    el('div', { className: 'anp-compareCell' }, el('span', { className: 'anp-compareLabel' }, 'Predicted'), el('span', { className: 'anp-compareValue', style: { color: 'var(--color-predicted)' } }, `${Number(compareResult.predicted_power_kw).toLocaleString()} kW`)),
                    el('div', { className: 'anp-compareCell' }, el('span', { className: 'anp-compareLabel' }, 'Actual'), el('span', { className: 'anp-compareValue', style: { color: 'var(--color-accent)' } }, `${Number(compareResult.actual_power_kw).toLocaleString()} kW`)),
                    el('div', { className: 'anp-compareCell' }, el('span', { className: 'anp-compareLabel' }, 'Residual'), el('span', { className: 'anp-compareValue' }, `${compareResult.residual_kw >= 0 ? '+' : ''}${compareResult.residual_kw} kW`)),
                    el('div', { className: 'anp-compareCell' }, el('span', { className: 'anp-compareLabel' }, 'Verdict'), StatusIndicator({ tone: compareResult.deviation_detected ? 'danger' : 'success', label: compareResult.deviation_detected ? `Deviation (${compareResult.severity})` : 'Normal' }))
                  )
                : null
          )
        );
      }
    } else if (activeTab === 'plants') {
      const barMount = el('div', { style: { width: '100%', height: '300px' } });
      if (plantCompareData.length > 0 && !loading) {
        renderBarChart(barMount, plantCompareData, {
          height: 280,
          xKey: 'plant_id',
          unit: 'kW',
          bars: [
            { key: 'avg_actual_kw', name: 'Mean Actual (kW)', color: '#f59e0b' },
            { key: 'avg_predicted_kw', name: 'Mean Predicted (kW)', color: '#38bdf8' },
            { key: 'peak_actual_kw', name: 'Peak Actual (kW)', color: '#34d399' },
          ],
        });
      }
      page.appendChild(
        ChartCard({
          title: 'Multi-Plant Generation Benchmark',
          subtitle: 'Mean actual, mean predicted, and peak output (kW) across registered plants',
          loading,
          isEmpty: plantCompareData.length === 0,
          height: 300,
          children: barMount,
        })
      );
    } else {
      const alertBarMount = el('div', { style: { width: '100%', height: '290px' } });
      if (devBreakdown.byPlant.length > 0 && !loading) {
        renderBarChart(alertBarMount, devBreakdown.byPlant, {
          height: 270,
          xKey: 'plant_id',
          stacked: true,
          unit: 'alerts',
          bars: [
            { key: 'high', name: 'High Severity', color: '#f87171' },
            { key: 'medium', name: 'Medium Severity', color: '#fbbf24' },
            { key: 'low', name: 'Low Severity', color: '#38bdf8' },
          ],
        });
      }
      page.appendChild(
        ChartCard({
          title: 'Alert Frequency by Plant & Severity',
          subtitle: `${devBreakdown.total} total alerts · ${devBreakdown.openCount} unresolved`,
          loading,
          isEmpty: devBreakdown.byPlant.length === 0,
          height: 290,
          children: alertBarMount,
        })
      );

      page.appendChild(
        el(
          'section',
          { className: 'anp-scopePanel' },
          el('h3', { className: 'anp-scopeColTitle' }, 'Severity Summary'),
          el(
            'div',
            { className: 'anp-scopeList' },
            `High Severity Alerts: ${devBreakdown.severityCounts.high} · Medium Severity: ${devBreakdown.severityCounts.medium} · Low Severity: ${devBreakdown.severityCounts.low}`
          )
        )
      );
    }
  };

  loadData(false);

  return {
    destroy: () => {
      destroyed = true;
    },
  };
}
