import { el } from '../../utils/dom.js';
import { renderComposedChart } from '../../utils/charts.js';
import { formatTimestamp } from '../../utils/date.js';
import { ChartCard } from './ChartCard.js';

export function PowerGenerationChart({
  data = [],
  dateWindow = '7d',
  onChangeWindow,
  loading = false,
  error = null,
  onRetry,
}) {
  let showActual = true;
  let showPredicted = true;
  let showIrradiation = false;

  const chartMount = el('div', { style: { width: '100%', height: '330px' } });

  const renderChart = () => {
    const series = [];
    if (showPredicted) {
      series.push({
        key: 'predicted_power_kw',
        name: 'Predicted (kW)',
        type: 'area',
        color: '#60a5fa',
        strokeWidth: 2,
        dashed: true,
        unit: 'kW',
      });
    }
    if (showActual) {
      series.push({
        key: 'actual_power_kw',
        name: 'Actual (kW)',
        type: 'area',
        color: '#f59e0b',
        strokeWidth: 2.5,
        unit: 'kW',
      });
    }
    if (showIrradiation) {
      series.push({
        key: 'irradiation',
        name: 'Irradiation (kW/m²)',
        type: 'line',
        color: '#2dd4bf',
        strokeWidth: 1.75,
        yAxis: 'right',
        unit: 'kW/m²',
      });
    }
    renderComposedChart(chartMount, data, {
      height: 300,
      xKey: 'label',
      series,
      rightAxis: showIrradiation
        ? { color: '#2dd4bf', formatter: (v) => v.toFixed(1) }
        : null,
      tooltipRows: (pt) => {
        const rows = [];
        if (pt.actual_power_kw !== null && pt.actual_power_kw !== undefined) {
          rows.push({
            label: 'Actual Generation',
            color: 'var(--color-accent)',
            value: `${Number(pt.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 1 })} kW`,
          });
        }
        if (pt.predicted_power_kw !== null && pt.predicted_power_kw !== undefined) {
          rows.push({
            label: 'Predicted Output',
            color: 'var(--color-predicted)',
            value: `${Number(pt.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 1 })} kW`,
          });
        }
        if (pt.irradiation !== null && pt.irradiation !== undefined) {
          rows.push({
            label: 'Irradiation',
            color: 'var(--color-teal)',
            value: `${Number(pt.irradiation).toFixed(2)} kW/m²`,
          });
        }
        return rows;
      },
    });

    const titleEl = chartMount.querySelector('.tejas-chart-tooltip-title');
    if (titleEl && data[0]?.timestamp) {
      titleEl.textContent = formatTimestamp(data[0].timestamp);
    }
  };

  const makeChip = (label, color, getVal, toggle) => {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `pgc-toggleChip ${getVal() ? '' : 'pgc-toggleChipMuted'}`,
        'aria-pressed': String(getVal()),
        onClick: () => {
          toggle();
          const active = getVal();
          btn.className = `pgc-toggleChip ${active ? '' : 'pgc-toggleChipMuted'}`;
          btn.setAttribute('aria-pressed', String(active));
          renderChart();
        },
      },
      el('span', { className: 'pgc-swatch', style: { backgroundColor: color } }),
      el('span', null, label)
    );
    return btn;
  };

  const rangeSelect = onChangeWindow
    ? el(
        'select',
        {
          'aria-label': 'Chart time range',
          className: 'select-field',
          style: { width: 'auto', padding: '4px 10px', fontSize: '12px' },
          value: dateWindow,
          onChange: (e) => onChangeWindow(e.target.value),
        },
        el('option', { value: '24h' }, 'Last 24h'),
        el('option', { value: '7d' }, 'Last 7d'),
        el('option', { value: '30d' }, 'Last 30d')
      )
    : null;
  if (rangeSelect) rangeSelect.value = dateWindow;

  const actions = el(
    'div',
    { className: 'pgc-controls' },
    makeChip('Actual (kW)', '#f59e0b', () => showActual, () => { showActual = !showActual; }),
    makeChip('Predicted (kW)', '#60a5fa', () => showPredicted, () => { showPredicted = !showPredicted; }),
    makeChip('Irradiation', '#2dd4bf', () => showIrradiation, () => { showIrradiation = !showIrradiation; }),
    rangeSelect
  );

  if (data.length > 0 && !loading && !error) {
    renderChart();
  }

  return ChartCard({
    title: 'Solar Generation & ML Forecast',
    subtitle: 'Aggregated fleet AC power (kW) comparing SCADA/meter readings against ML Model predictions',
    actions,
    loading,
    error: error?.message || error,
    isEmpty: !data || data.length === 0,
    emptyTitle: 'No generation telemetry in range',
    emptyDescription: 'Adjust the date window or ensure forecast and reading records exist.',
    onRetry,
    height: 330,
    children: chartMount,
  });
}
