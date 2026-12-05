import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderBarChart } from '../utils/charts.js';
import { listAlerts, previewComparison, runComparison } from '../api/alertsApi.js';
import { listForecasts } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { listReadings } from '../api/readingsApi.js';
import { alignForecastsAndReadings } from '../utils/analytics.js';
import { formatTimestamp } from '../utils/date.js';
import { addToast } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { MONITORING_TABS } from '../components/layout/moduleTabs.js';
import { ModuleSubNav } from '../components/layout/ModuleSubNav.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { AlertCard } from '../components/alerts/AlertCard.js';
import { EmptyState, ErrorState } from '../components/feedback/Feedback.js';

function getVerdictMeta(result) {
  if (!result) return null;
  if (result.deviation_detected) {
    const isHigh = String(result.severity || '').toLowerCase() === 'high';
    return {
      tone: isHigh ? 'danger' : 'warning',
      label: `Deviation Detected (${String(result.severity || 'flagged').toUpperCase()})`,
      bannerClass: isHigh ? 'cmp-verdictDanger' : 'cmp-verdictWarning',
    };
  }
  return {
    tone: result.daytime ? 'success' : 'neutral',
    label: result.daytime ? 'Normal Operating Range' : 'Nighttime / Low Irradiation',
    bannerClass: result.daytime ? 'cmp-verdictSuccess' : 'cmp-verdictNeutral',
  };
}

export function mountComparisonPage(container, { searchParams }) {
  let destroyed = false;
  const initialPlantId = searchParams?.get('plant_id') || '';

  let plants = [];
  let selectedPlantId = initialPlantId || '';
  let forecasts = [];
  let readings = [];
  let alerts = [];
  let selectedForecastId = '';
  let selectedReadingId = '';
  let result = null;
  let loading = true;
  let evaluating = false;
  let error = null;

  const page = el('div', { className: 'cmp-root' });
  container.appendChild(page);

  const loadPlantContext = async (pid, force = false) => {
    if (!pid) return;
    loading = true;
    error = null;
    render();
    try {
      const [fRes, rRes, aRes, cRes] = await Promise.allSettled([
        listForecasts({ plant_id: pid, limit: 100 }, undefined, { force }),
        listReadings({ plant_id: pid, limit: 100 }, undefined, { force }),
        listAlerts({ plant_id: pid, limit: 50 }, undefined, { force }),
        previewComparison(pid, {
          forecast_id: selectedForecastId ? Number(selectedForecastId) : undefined,
          reading_id: selectedReadingId ? Number(selectedReadingId) : undefined,
        }),
      ]);
      if (destroyed) return;
      forecasts = fRes.status === 'fulfilled' ? fRes.value : [];
      readings = rRes.status === 'fulfilled' ? rRes.value : [];
      alerts = aRes.status === 'fulfilled' ? aRes.value : [];
      if (cRes.status === 'fulfilled') {
        result = cRes.value;
      } else {
        result = null;
        if (cRes.reason?.status !== 404) error = cRes.reason;
      }
      loading = false;
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
    }
    render();
  };

  const init = async () => {
    loading = true;
    render();
    try {
      plants = await listPlants();
      if (destroyed) return;
      if (plants.length > 0 && (!selectedPlantId || !plants.some((p) => p.plant_id === selectedPlantId))) {
        selectedPlantId = plants[0].plant_id;
      }
      if (selectedPlantId) await loadPlantContext(selectedPlantId, false);
      else {
        loading = false;
        render();
      }
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
      render();
    }
  };

  const handleRunCompare = async (persistAlert) => {
    if (!selectedPlantId) return;
    evaluating = true;
    error = null;
    render();
    try {
      const payload = {
        ...(selectedForecastId ? { forecast_id: Number(selectedForecastId) } : {}),
        ...(selectedReadingId ? { reading_id: Number(selectedReadingId) } : {}),
      };
      const res = persistAlert
        ? await runComparison(selectedPlantId, { ...payload, create_alert: true })
        : await previewComparison(selectedPlantId, payload);
      if (destroyed) return;
      result = res;
      if (persistAlert) {
        if (res.alert_generated) {
          alerts = await listAlerts({ plant_id: selectedPlantId, limit: 50 }, undefined, { force: true });
          addToast({ tone: 'warning', title: 'Alert Generated', message: `${res.severity?.toUpperCase()} alert created: ${res.reason}` });
        } else if (res.deviation_detected) {
          addToast({ tone: 'info', title: 'Deviation Already Recorded', message: 'An alert already exists for this forecast & reading pair.' });
        } else {
          addToast({ tone: 'success', title: 'Within Range', message: res.reason || 'Deviation within acceptable threshold.' });
        }
      }
    } catch (err) {
      if (destroyed) return;
      result = null;
      error = err;
      addToast({ tone: 'error', title: 'Comparison Error', message: err?.message || 'Comparison failed.' });
    } finally {
      if (!destroyed) {
        evaluating = false;
        render();
      }
    }
  };

  const render = () => {
    clearEl(page);

    page.appendChild(
      PageHeader({
        breadcrumb: 'MONITORING & ANALYTICS · COMPARISON',
        title: 'Prediction vs Actual Comparison',
        subtitle: 'Compare predicted solar output against measured plant readings and run automated deviation checks.',
        actions: el(
          'button',
          { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading || !selectedPlantId, onClick: () => loadPlantContext(selectedPlantId, true) },
          iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }),
          el('span', null, 'Refresh')
        ),
      })
    );

    page.appendChild(ModuleSubNav({ items: MONITORING_TABS, currentPath: '/comparison' }));

    const plantSelect = el(
      'select',
      {
        id: 'cmp-plant',
        className: 'select-field',
        value: selectedPlantId,
        onChange: (e) => {
          selectedPlantId = e.target.value;
          selectedForecastId = '';
          selectedReadingId = '';
          loadPlantContext(selectedPlantId, false);
        },
      },
      plants.length === 0 ? el('option', { value: '' }, 'No plants registered') : plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name}`))
    );
    plantSelect.value = selectedPlantId;

    const forecastSelect = el(
      'select',
      { id: 'cmp-fc', className: 'select-field mono', value: selectedForecastId, onChange: (e) => { selectedForecastId = e.target.value; } },
      el('option', { value: '' }, 'Latest saved forecast'),
      ...forecasts.map((f) => el('option', { value: String(f.id) }, `#${f.id} · ${Number(f.predicted_power_kw).toFixed(1)} kW (${formatTimestamp(f.forecast_timestamp)})`))
    );
    forecastSelect.value = selectedForecastId;

    const readingSelect = el(
      'select',
      { id: 'cmp-rd', className: 'select-field mono', value: selectedReadingId, onChange: (e) => { selectedReadingId = e.target.value; } },
      el('option', { value: '' }, 'Latest actual reading'),
      ...readings.map((r) => el('option', { value: String(r.id) }, `#${r.id} · ${Number(r.actual_power_kw).toFixed(1)} kW (${formatTimestamp(r.timestamp)})`))
    );
    readingSelect.value = selectedReadingId;

    page.appendChild(
      el(
        'section',
        { className: 'surface-card cmp-controlsCard', 'aria-label': 'Comparison selector' },
        el(
          'div',
          { className: 'cmp-controlsGrid' },
          el('div', { className: 'cmp-field' }, el('label', { for: 'cmp-plant', className: 'cmp-label' }, 'Solar Plant'), plantSelect),
          el('div', { className: 'cmp-field' }, el('label', { for: 'cmp-fc', className: 'cmp-label' }, 'Forecast Record'), forecastSelect),
          el('div', { className: 'cmp-field' }, el('label', { for: 'cmp-rd', className: 'cmp-label' }, 'Actual Reading'), readingSelect),
          el(
            'div',
            { className: 'cmp-actionRow' },
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: evaluating || !selectedPlantId, onClick: () => handleRunCompare(false) }, iconEl(evaluating ? 'loader' : 'git-compare', { size: 14, className: evaluating ? 'spin' : '' }), el('span', null, 'Preview Check')),
            el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: evaluating || !selectedPlantId, onClick: () => handleRunCompare(true) }, iconEl('shield-alert', { size: 14 }), el('span', null, 'Run & Flag Alert'))
          )
        )
      )
    );

    if (error && !loading) {
      page.appendChild(ErrorState({ title: 'Comparison failed', error, onRetry: () => handleRunCompare(false) }));
    } else if (result) {
      const verdict = getVerdictMeta(result);
      page.appendChild(
        el(
          'section',
          { className: 'surface-card cmp-resultCard', 'aria-label': 'Comparison result' },
          el(
            'div',
            { className: `cmp-verdictBanner ${verdict.bannerClass}` },
            el(
              'div',
              null,
              el('div', { className: 'eyebrow' }, `VERIFICATION RESULT · ${result.plant_id}`),
              el('p', { className: 'cmp-reasonText', style: { marginTop: '4px' } }, result.reason)
            ),
            StatusIndicator({ tone: verdict.tone, label: verdict.label })
          ),
          el(
            'div',
            { className: 'cmp-metricsGrid' },
            el('div', { className: 'cmp-metricCell' }, el('span', { className: 'cmp-metricLabel' }, 'Predicted Power'), el('div', { className: 'cmp-metricVal', style: { color: 'var(--color-predicted)' } }, Number(result.predicted_power_kw).toLocaleString(), el('span', { className: 'cmp-unit' }, 'kW')), el('span', { className: 'cmp-metricSub' }, `Forecast #${result.forecast_id} · ${formatTimestamp(result.forecast_timestamp)}`)),
            el('div', { className: 'cmp-metricCell' }, el('span', { className: 'cmp-metricLabel' }, 'Actual Power'), el('div', { className: 'cmp-metricVal', style: { color: 'var(--color-accent)' } }, Number(result.actual_power_kw).toLocaleString(), el('span', { className: 'cmp-unit' }, 'kW')), el('span', { className: 'cmp-metricSub' }, `Reading #${result.reading_id} · ${formatTimestamp(result.reading_timestamp)}`)),
            el('div', { className: 'cmp-metricCell' }, el('span', { className: 'cmp-metricLabel' }, 'Residual (Act − Pred)'), el('div', { className: 'cmp-metricVal' }, `${result.residual_kw >= 0 ? '+' : ''}${Number(result.residual_kw).toLocaleString()}`, el('span', { className: 'cmp-unit' }, 'kW')), el('span', { className: 'cmp-metricSub' }, `Threshold: ±${Number(result.threshold_kw).toLocaleString()} kW`)),
            el('div', { className: 'cmp-metricCell' }, el('span', { className: 'cmp-metricLabel' }, 'Deviation (%)'), el('div', { className: 'cmp-metricVal' }, result.deviation_percent !== null && result.deviation_percent !== undefined ? `${result.deviation_percent}%` : '—'), el('span', { className: 'cmp-metricSub' }, `Irradiation: ${Number(result.irradiation).toFixed(3)} kW/m²`))
          )
        )
      );
    } else if (!loading) {
      page.appendChild(
        EmptyState({
          icon: 'git-compare',
          title: 'Comparison requires both a forecast and a reading',
          description: `Ensure ${selectedPlantId || 'this plant'} has at least one saved forecast and one actual reading.`,
        })
      );
    }

    // Residual chart from aligned pairs
    const aligned = alignForecastsAndReadings(forecasts, readings, 30)
      .slice(-30)
      .map((p) => ({
        label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit' }).format(new Date(p.timestamp)),
        residual_kw: p.residual_kw,
      }));
    const resMount = el('div', { style: { width: '100%', height: '250px' } });
    if (aligned.length > 0 && !loading) {
      renderBarChart(resMount, aligned, {
        height: 235,
        xKey: 'label',
        zeroLine: true,
        unit: 'kW',
        bars: [
          {
            key: 'residual_kw',
            name: 'Residual (Actual − Predicted kW)',
            color: '#34d399',
            colorFn: (v) => (v < 0 ? '#f87171' : '#34d399'),
          },
        ],
      });
    }

    page.appendChild(
      ChartCard({
        title: 'Matched Pairs Residual Trend',
        subtitle: 'Signed power difference (Actual − Predicted kW) across recent ±30 min matched windows',
        loading,
        isEmpty: aligned.length === 0,
        emptyTitle: 'No matched forecast/reading pairs found',
        emptyDescription: 'Log readings within ±30 minutes of saved forecasts to chart deviation residuals.',
        height: 255,
        children: resMount,
      })
    );

    if (alerts.length > 0) {
      page.appendChild(
        el(
          'section',
          { className: 'surface-card', style: { padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            el('h2', { style: { fontSize: '15px', fontWeight: 700 } }, `Recent Alerts for ${selectedPlantId}`),
            el('a', { href: hrefFor(`/alerts?plant_id=${encodeURIComponent(selectedPlantId)}`), style: { color: 'var(--color-accent)', fontSize: '12px', fontWeight: 600 }, onClick: (e) => { e.preventDefault(); navigate(`/alerts?plant_id=${encodeURIComponent(selectedPlantId)}`); } }, 'Open Alerts Queue →')
          ),
          ...alerts.slice(0, 4).map((a) => AlertCard({ alert: a }))
        )
      );
    }
  };

  init();

  return {
    destroy: () => {
      destroyed = true;
    },
  };
}
