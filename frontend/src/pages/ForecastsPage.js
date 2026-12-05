import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderComposedChart } from '../utils/charts.js';
import { deleteForecast, fetchAllForecastsInRange } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { formatTimestamp, getPresetDateRange } from '../utils/date.js';
import { formatModelDisplayLabel } from '../utils/modelDisplay.js';
import { addToast } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, ErrorState } from '../components/feedback/Feedback.js';
import { createFuturePredictionPanel } from '../components/forecasts/FuturePredictionPanel.js';
import { mountForecastFormModal } from '../components/forms/ForecastFormModal.js';

export function mountForecastsPage(container, { searchParams }) {
  let destroyed = false;
  const initialPlantId = searchParams?.get('plant_id') || '';

  let loading = true;
  let error = null;
  let plants = [];
  let forecasts = [];

  let plantFilter = initialPlantId || 'all';
  let sourceFilter = 'all';
  let searchQuery = '';
  let pageSkip = 0;
  const pageSize = 25;

  let reviewingForecast = null;
  let modalOpen = false;
  let modalMode = 'create';
  let editingForecast = null;
  let deletingForecast = null;
  let deleteLoading = false;

  const page = el('div', { className: 'fcp-root' });
  const futureHost = el('div', { className: 'fcp-sectionBlock' });
  const historyHost = el('section', { className: 'fcp-historySection', 'aria-label': 'Section B: Saved Forecast History' });
  const reviewHost = el('div');
  const modalHost = el('div');
  const confirmHost = el('div');

  container.appendChild(page);
  page.appendChild(futureHost);
  page.appendChild(historyHost);
  container.appendChild(reviewHost);
  container.appendChild(modalHost);
  container.appendChild(confirmHost);

  let cleanupForm = null;

  const futurePanelCtrl = createFuturePredictionPanel({
    plants: [],
    plantsLoading: true,
    initialPlantId,
    onForecastSaved: async () => {
      await loadForecasts(true);
    },
  });
  futureHost.appendChild(futurePanelCtrl.element);

  const loadForecasts = async (force = false) => {
    loading = true;
    error = null;
    renderHistory();

    try {
      const range = getPresetDateRange('30d');
      const endPlusMonth = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      const [pList, fList] = await Promise.all([
        listPlants(undefined, { force }),
        fetchAllForecastsInRange(
          {
            plant_id: plantFilter === 'all' ? undefined : plantFilter,
            start_date: range.start_date,
            end_date: endPlusMonth,
          },
          undefined,
          { force }
        ),
      ]);
      if (destroyed) return;
      plants = pList;
      forecasts = fList;
      pageSkip = 0;
      loading = false;
      futurePanelCtrl.updatePlants(plants, false);
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
      futurePanelCtrl.updatePlants(plants, false);
    }
    renderHeader();
    renderHistory();
  };

  const headerHost = el('div');
  page.insertBefore(headerHost, futureHost);

  const renderHeader = () => {
    clearEl(headerHost);
    headerHost.appendChild(
      PageHeader({
        breadcrumb: 'FORECASTING & SAVED PREDICTIONS',
        title: 'Solar Forecasts',
        subtitle: 'Preview weather-driven future ML solar power predictions and inspect persisted forecast records in MySQL.',
        actions: el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => loadForecasts(true) }, iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }), el('span', null, 'Refresh')),
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: plants.length === 0, onClick: () => { modalMode = 'create'; editingForecast = null; modalOpen = true; renderOverlays(); } }, iconEl('plus', { size: 15 }), el('span', null, 'Add Manual Forecast'))
        ),
      })
    );
  };

  const renderOverlays = () => {
    clearEl(reviewHost);
    if (reviewingForecast) {
      const plantObj = plants.find((p) => p.plant_id === reviewingForecast.plant_id);
      const capKw = plantObj ? Number(plantObj.installed_capacity_mw) * 1000 : null;
      const utilPct = capKw && capKw > 0 ? ((Number(reviewingForecast.predicted_power_kw) / capKw) * 100).toFixed(1) : null;

      const backdrop = el(
        'div',
        {
          className: 'fcp-modalBackdrop',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': 'Forecast Inspection',
          onClick: (e) => { if (e.target === backdrop) { reviewingForecast = null; renderOverlays(); } },
        },
        el(
          'div',
          { className: 'fcp-reviewModal' },
          el(
            'div',
            { className: 'fcp-reviewHeader' },
            el(
              'div',
              null,
              el('span', { className: 'eyebrow' }, `SAVED FORECAST #${reviewingForecast.id}`),
              el('h3', { className: 'fcp-reviewTitle' }, `${plantObj?.plant_name || reviewingForecast.plant_id} (${reviewingForecast.plant_id})`),
              el('p', { className: 'fcp-reviewSubtitle' }, `Target Timestamp: ${formatTimestamp(reviewingForecast.forecast_timestamp)}`)
            ),
            el('button', { type: 'button', className: 'btn btn-ghost btn-sm', 'aria-label': 'Close inspection', onClick: () => { reviewingForecast = null; renderOverlays(); } }, iconEl('x', { size: 15 }))
          ),
          el(
            'div',
            { className: 'fcp-reviewHero' },
            el(
              'div',
              null,
              el('span', { className: 'eyebrow' }, 'PREDICTED SOLAR OUTPUT'),
              el('div', { className: 'fcp-reviewPower' }, `${Number(reviewingForecast.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW`, el('span', { className: 'fcp-reviewMw' }, `(${(Number(reviewingForecast.predicted_power_kw) / 1000).toFixed(2)} MW)`))
            ),
            StatusIndicator({ tone: reviewingForecast.source === 'ml_model' ? 'info' : 'neutral', label: reviewingForecast.source })
          ),
          el(
            'dl',
            { className: 'fcp-reviewGrid' },
            el('div', { className: 'fcp-reviewCell' }, el('dt', null, 'Capacity Factor vs Installed'), el('dd', { className: 'mono' }, utilPct !== null ? `${utilPct}%` : '—')),
            el('div', { className: 'fcp-reviewCell' }, el('dt', null, 'Prediction Engine'), el('dd', null, formatModelDisplayLabel(reviewingForecast.model_version))),
            el('div', { className: 'fcp-reviewCell' }, el('dt', null, 'UTC Timestamp'), el('dd', { className: 'mono' }, reviewingForecast.forecast_timestamp)),
            el('div', { className: 'fcp-reviewCell' }, el('dt', null, 'Logged At'), el('dd', { className: 'mono' }, formatTimestamp(reviewingForecast.created_at)))
          ),
          el(
            'div',
            { className: 'fcp-reviewActions' },
            el('button', { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => { const target = reviewingForecast; reviewingForecast = null; modalMode = 'edit'; editingForecast = target; modalOpen = true; renderOverlays(); } }, iconEl('pencil', { size: 13 }), el('span', null, 'Edit Forecast')),
            el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: () => { reviewingForecast = null; renderOverlays(); } }, el('span', null, 'Close'))
          )
        )
      );
      reviewHost.appendChild(backdrop);
    }

    if (cleanupForm) {
      cleanupForm();
      cleanupForm = null;
    }
    if (modalOpen) {
      cleanupForm = mountForecastFormModal(modalHost, {
        open: true,
        mode: modalMode,
        initialForecast: editingForecast,
        plants,
        defaultPlantId: plantFilter !== 'all' ? plantFilter : initialPlantId || plants[0]?.plant_id || '',
        onClose: () => { modalOpen = false; renderOverlays(); },
        onSuccess: async (saved, m) => {
          addToast({
            tone: 'success',
            title: m === 'edit' ? 'Forecast Updated' : 'Forecast Created',
            message: `${saved.plant_id}: ${Number(saved.predicted_power_kw).toFixed(1)} kW`,
          });
          await loadForecasts(true);
        },
      });
    }

    clearEl(confirmHost);
    if (deletingForecast) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          title: `Delete forecast #${deletingForecast.id}?`,
          description: 'This permanently removes the forecast record from MySQL.',
          confirmLabel: 'Delete Forecast',
          loading: deleteLoading,
          onCancel: () => { deletingForecast = null; renderOverlays(); },
          onConfirm: async () => {
            deleteLoading = true;
            renderOverlays();
            try {
              await deleteForecast(deletingForecast.id);
              addToast({ tone: 'success', title: 'Forecast Deleted', message: `Forecast #${deletingForecast.id} removed.` });
              deletingForecast = null;
              deleteLoading = false;
              renderOverlays();
              loadForecasts(true);
            } catch (err) {
              deleteLoading = false;
              addToast({ tone: 'error', title: 'Delete Failed', message: err?.message || 'Unable to delete forecast.' });
              renderOverlays();
            }
          },
        })
      );
    }
  };

  const renderHistory = () => {
    clearEl(historyHost);

    const q = searchQuery.trim().toLowerCase();
    const filtered = forecasts
      .filter((f) => {
        if (sourceFilter !== 'all' && f.source !== sourceFilter) return false;
        if (!q) return true;
        return (
          f.plant_id.toLowerCase().includes(q) ||
          String(f.model_version || '').toLowerCase().includes(q) ||
          String(f.id).includes(q)
        );
      })
      .sort((a, b) => new Date(b.forecast_timestamp) - new Date(a.forecast_timestamp));

    const pagedRows = filtered.slice(pageSkip, pageSkip + pageSize);
    let peakPredKw = null;
    let mlCount = 0;
    let sumPredKw = 0;
    for (const f of filtered) {
      const kw = Number(f.predicted_power_kw);
      if (peakPredKw === null || kw > peakPredKw) peakPredKw = kw;
      if (Number.isFinite(kw)) sumPredKw += kw;
      if (f.source === 'ml_model') mlCount += 1;
    }
    const avgPredKw = filtered.length > 0 ? sumPredKw / filtered.length : null;

    historyHost.appendChild(
      el(
        'div',
        { className: 'fcp-historyHeaderCard' },
        el('div', null, el('span', { className: 'eyebrow' }, 'SECTION B · SAVED FORECAST HISTORY'), el('h2', { className: 'fcp-sectionTitle' }, 'Persisted Forecast Ledger'), el('p', { className: 'fcp-sectionSubtitle' }, 'Chronological ML & manual solar power forecasts stored in MySQL.')),
        el('div', { className: 'fcp-historyHeaderActions' }, el('span', { className: 'fcp-sectionBadge' }, iconEl('history', { size: 13, style: { color: 'var(--color-predicted)' } }), el('span', { className: 'mono' }, `${filtered.length} Saved Forecasts`)))
      )
    );

    historyHost.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Saved forecast metrics' },
        StatCard({ label: 'Saved Forecasts', value: filtered.length.toLocaleString(), subtext: 'Matching current filters', icon: 'zap', tone: 'info', loading }),
        StatCard({ label: 'Peak Forecasted Power', value: peakPredKw !== null ? peakPredKw.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—', unit: peakPredKw !== null ? 'kW' : undefined, subtext: 'Highest predicted output', icon: 'trending-up', tone: 'accent', highlight: peakPredKw !== null, loading }),
        StatCard({ label: 'Mean Forecast', value: avgPredKw !== null ? avgPredKw.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—', unit: avgPredKw !== null ? 'kW' : undefined, subtext: 'Average across rows', icon: 'gauge', tone: 'success', loading }),
        StatCard({ label: 'ML Modelled', value: `${mlCount}`, subtext: `${filtered.length - mlCount} external / manual`, icon: 'sparkles', tone: 'info', loading })
      )
    );

    const chartData = [...filtered]
      .sort((a, b) => new Date(a.forecast_timestamp) - new Date(b.forecast_timestamp))
      .slice(-60)
      .map((f) => ({
        label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit' }).format(new Date(f.forecast_timestamp)),
        predicted_power_kw: Number(f.predicted_power_kw),
      }));

    const chartMount = el('div', { style: { width: '100%', height: '240px' } });
    if (chartData.length > 0 && !loading && !error) {
      renderComposedChart(chartMount, chartData, {
        height: 225,
        xKey: 'label',
        series: [{ key: 'predicted_power_kw', name: 'Predicted Output (kW)', type: 'area', color: '#38bdf8', strokeWidth: 2, unit: 'kW' }],
      });
    }

    historyHost.appendChild(
      ChartCard({
        title: 'Forecast Trajectory',
        subtitle: 'Predicted solar generation timeline (kW)',
        loading,
        error: error?.message || null,
        isEmpty: chartData.length === 0,
        emptyTitle: 'No saved forecasts in range',
        emptyDescription: 'Generate and save a prediction above or create a manual forecast.',
        onRetry: () => loadForecasts(true),
        height: 245,
        children: chartMount,
      })
    );

    // Toolbar
    const pSel = el(
      'select',
      { className: 'select-field fcp-filterSelect', 'aria-label': 'Filter forecasts by plant', value: plantFilter, onChange: (e) => { plantFilter = e.target.value; loadForecasts(false); } },
      el('option', { value: 'all' }, 'All Plants'),
      ...plants.map((p) => el('option', { value: p.plant_id }, p.plant_id))
    );
    pSel.value = plantFilter;

    const sSel = el(
      'select',
      { className: 'select-field fcp-filterSelect', 'aria-label': 'Filter forecasts by source', value: sourceFilter, onChange: (e) => { sourceFilter = e.target.value; pageSkip = 0; renderHistory(); } },
      el('option', { value: 'all' }, 'All Sources'),
      el('option', { value: 'ml_model' }, 'ml_model'),
      el('option', { value: 'manual' }, 'manual'),
      el('option', { value: 'external' }, 'external')
    );
    sSel.value = sourceFilter;

    historyHost.appendChild(
      el(
        'div',
        { className: 'fcp-toolbar' },
        el(
          'div',
          { className: 'fcp-filtersLeft' },
          el(
            'div',
            { className: 'fcp-searchWrap' },
            iconEl('search', { size: 14, className: 'fcp-searchIcon' }),
            el('input', {
              type: 'search',
              className: 'input-field fcp-searchInput',
              placeholder: 'Search plant ID, model, or ID...',
              'aria-label': 'Search saved forecasts',
              value: searchQuery,
              onInput: (e) => { searchQuery = e.target.value; pageSkip = 0; renderHistory(); },
            })
          ),
          pSel,
          sSel
        ),
        el('span', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${filtered.length} record${filtered.length === 1 ? '' : 's'}`)
      )
    );

    if (error) {
      historyHost.appendChild(ErrorState({ title: 'Failed to load saved forecasts', error, onRetry: () => loadForecasts(true) }));
    } else {
      const cols = [
        { key: 'id', label: 'ID', mono: true },
        {
          key: 'plant_id',
          label: 'Plant',
          mono: true,
          render: (r) => el('a', { href: hrefFor(`/plants/${encodeURIComponent(r.plant_id)}`), style: { color: 'var(--color-accent)', fontWeight: 700 }, onClick: (e) => { e.preventDefault(); navigate(`/plants/${encodeURIComponent(r.plant_id)}`); } }, r.plant_id),
        },
        { key: 'forecast_timestamp', label: 'Target Time', render: (r) => formatTimestamp(r.forecast_timestamp) },
        { key: 'predicted_power_kw', label: 'Predicted (kW)', align: 'right', numeric: true, render: (r) => Number(r.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
        { key: 'source', label: 'Source', render: (r) => StatusIndicator({ tone: r.source === 'ml_model' ? 'info' : 'neutral', label: r.source, showDot: false }) },
        { key: 'model_version', label: 'Prediction Engine', render: (r) => formatModelDisplayLabel(r.model_version) },
        { key: 'created_at', label: 'Saved At', render: (r) => formatTimestamp(r.created_at) },
        {
          key: 'actions',
          label: 'Actions',
          align: 'right',
          render: (r) =>
            el(
              'div',
              { className: 'fcp-rowActions' },
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', title: 'Inspect forecast', onClick: () => { reviewingForecast = r; renderOverlays(); } }, iconEl('eye', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', title: 'Edit forecast', onClick: () => { modalMode = 'edit'; editingForecast = r; modalOpen = true; renderOverlays(); } }, iconEl('pencil', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', style: { color: 'var(--color-danger)' }, title: 'Delete forecast', onClick: () => { deletingForecast = r; renderOverlays(); } }, iconEl('trash', { size: 13 }))
            ),
        },
      ];

      historyHost.appendChild(
        DataTable({
          columns: cols,
          rows: pagedRows,
          loading,
          emptyTitle: 'No saved forecasts match your filters',
          emptyDescription: 'Generate a future prediction in Section A or adjust filter settings.',
          pagination:
            filtered.length > pageSize
              ? {
                  skip: pageSkip,
                  hasMore: pageSkip + pageSize < filtered.length,
                  onPrev: () => { pageSkip = Math.max(0, pageSkip - pageSize); renderHistory(); },
                  onNext: () => { pageSkip += pageSize; renderHistory(); },
                }
              : null,
        })
      );
    }
  };

  renderHeader();
  loadForecasts(false);

  return {
    destroy: () => {
      destroyed = true;
      futurePanelCtrl.destroy();
      if (cleanupForm) cleanupForm();
    },
  };
}
