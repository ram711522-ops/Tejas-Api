import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderComposedChart } from '../utils/charts.js';
import { previewComparison, runComparison } from '../api/alertsApi.js';
import { fetchAllForecastsInRange } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { deleteReading, fetchAllReadingsInRange } from '../api/readingsApi.js';
import { alignForecastsAndReadings } from '../utils/analytics.js';
import { formatTimestamp, getPresetDateRange, toUtcIso } from '../utils/date.js';
import { addToast } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { GENERATION_TABS } from '../components/layout/moduleTabs.js';
import { ModuleSubNav } from '../components/layout/ModuleSubNav.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, ErrorState } from '../components/feedback/Feedback.js';
import { mountReadingFormModal } from '../components/forms/ReadingFormModal.js';

function getReadingVerdictMeta(cmp) {
  if (!cmp) return null;
  if (cmp.deviation_detected) {
    const isHigh = String(cmp.severity || '').toLowerCase() === 'high';
    return {
      tone: isHigh ? 'danger' : 'warning',
      label: `Deviation Detected (${String(cmp.severity || 'flagged').toUpperCase()})`,
      bannerClass: isHigh ? 'arp-verdictDanger' : 'arp-verdictWarning',
    };
  }
  return {
    tone: cmp.daytime ? 'success' : 'neutral',
    label: cmp.daytime ? 'Within Normal Range' : 'Low Irradiation / Nighttime',
    bannerClass: cmp.daytime ? '' : 'arp-verdictNeutral',
  };
}

export function mountActualReadingsPage(container, { searchParams }) {
  let destroyed = false;
  const initialPlantId = searchParams?.get('plant_id') || '';
  const initialAction = searchParams?.get('action') || '';

  let loading = true;
  let error = null;
  let plants = [];
  let readings = [];
  let forecasts = [];

  let plantFilter = initialPlantId || 'all';
  let dateWindow = '7d';
  let customStart = '';
  let customEnd = '';
  let sourceFilter = 'all';
  let searchQuery = '';
  let pageSkip = 0;
  const pageSize = 25;

  let activeChartMode = 'comparison';
  let comparePlantId = initialPlantId || '';
  let compareReadingId = '';
  let compareResult = null;
  let compareLoading = false;
  let compareError = null;

  let modalOpen = initialAction === 'record';
  let modalMode = 'create';
  let editingReading = null;
  let deletingReading = null;
  let deleteLoading = false;

  const page = el('div', { className: 'arp-root' });
  const modalHost = el('div');
  const confirmHost = el('div');
  container.appendChild(page);
  container.appendChild(modalHost);
  container.appendChild(confirmHost);

  let cleanupForm = null;

  const executeCompare = async (pid, { reading_id, forecast_id, persistAlert = false } = {}) => {
    if (!pid) return;
    compareLoading = true;
    compareError = null;
    render();
    try {
      const res = persistAlert
        ? await runComparison(pid, {
            ...(forecast_id ? { forecast_id } : {}),
            ...(reading_id ? { reading_id } : {}),
            create_alert: true,
          })
        : await previewComparison(pid, { forecast_id, reading_id });
      if (destroyed) return;
      compareResult = res;
      if (persistAlert) {
        if (res.alert_generated) {
          addToast({ tone: 'warning', title: 'Deviation Alert Created', message: `${res.severity?.toUpperCase()} alert #${res.alert?.id ?? ''} saved.` });
        } else if (res.deviation_detected) {
          addToast({ tone: 'info', title: 'Deviation Already Flagged', message: 'An active alert already exists for this forecast/reading pair.' });
        } else {
          addToast({ tone: 'success', title: 'Reading Verified', message: res.reason || 'Output matches forecast within backend threshold.' });
        }
      }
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
        range = getPresetDateRange(dateWindow === 'custom' ? '7d' : dateWindow);
      }
      const queryFilter = {
        plant_id: plantFilter === 'all' ? undefined : plantFilter,
        ...range,
      };
      const [plantList, readingList, forecastList] = await Promise.all([
        listPlants(undefined, { force }),
        fetchAllReadingsInRange(queryFilter, undefined, { force }),
        fetchAllForecastsInRange(queryFilter, undefined, { force }).catch(() => []),
      ]);
      if (destroyed) return;

      plants = plantList;
      readings = readingList;
      forecasts = forecastList;
      pageSkip = 0;

      if (!comparePlantId && plants.length > 0) {
        comparePlantId = plantFilter !== 'all' ? plantFilter : plants[0].plant_id;
      }
      loading = false;
      render();
      renderModals();

      if (comparePlantId && !compareResult && !compareError) {
        executeCompare(comparePlantId, { persistAlert: false });
      }
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
      render();
    }
  };

  const renderModals = () => {
    if (cleanupForm) {
      cleanupForm();
      cleanupForm = null;
    }
    if (modalOpen) {
      cleanupForm = mountReadingFormModal(modalHost, {
        open: true,
        mode: modalMode,
        initialReading: editingReading,
        plants,
        defaultPlantId: plantFilter !== 'all' ? plantFilter : initialPlantId || plants[0]?.plant_id || '',
        onClose: () => {
          modalOpen = false;
          renderModals();
        },
        onSuccess: async (saved, m) => {
          addToast({
            tone: 'success',
            title: m === 'edit' ? 'Reading Updated' : 'Reading Saved',
            message: `${saved.plant_id}: ${Number(saved.actual_power_kw).toFixed(1)} kW (${saved.source})`,
          });
          if (saved?.verification?.alert_generated) {
            addToast({
              tone: 'warning',
              title: 'Deviation Alert Generated',
              message: saved.verification.reason || 'Recorded reading exceeded deviation threshold.',
            });
          }
          if (saved?.plant_id) comparePlantId = saved.plant_id;
          if (saved?.id) compareReadingId = String(saved.id);
          await loadData(true);
          if (saved?.plant_id) {
            await executeCompare(saved.plant_id, { reading_id: saved.id, persistAlert: false });
          }
        },
      });
    }

    clearEl(confirmHost);
    if (deletingReading) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          title: `Delete reading #${deletingReading.id}?`,
          description: 'This permanently removes the reading record from MySQL.',
          confirmLabel: 'Delete Reading',
          loading: deleteLoading,
          onCancel: () => { deletingReading = null; renderModals(); },
          onConfirm: async () => {
            deleteLoading = true;
            renderModals();
            try {
              await deleteReading(deletingReading.id);
              addToast({ tone: 'success', title: 'Reading Deleted', message: `Reading #${deletingReading.id} removed.` });
              deletingReading = null;
              deleteLoading = false;
              renderModals();
              loadData(true);
            } catch (err) {
              deleteLoading = false;
              addToast({ tone: 'error', title: 'Delete Failed', message: err?.message || 'Unable to delete reading.' });
              renderModals();
            }
          },
        })
      );
    }
  };

  const render = () => {
    clearEl(page);

    const q = searchQuery.trim().toLowerCase();
    const filteredReadings = readings
      .filter((r) => {
        if (sourceFilter !== 'all' && r.source !== sourceFilter) return false;
        if (!q) return true;
        return (
          r.plant_id.toLowerCase().includes(q) ||
          String(r.source || '').toLowerCase().includes(q) ||
          String(r.id).includes(q)
        );
      })
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    const pagedRows = filteredReadings.slice(pageSkip, pageSkip + pageSize);

    let peakKw = null;
    let irrSum = 0;
    let peakModTemp = null;
    for (const r of filteredReadings) {
      const pw = Number(r.actual_power_kw);
      const ir = Number(r.irradiation);
      const mt = Number(r.module_temperature);
      if (peakKw === null || pw > peakKw) peakKw = pw;
      if (Number.isFinite(ir)) irrSum += ir;
      if (peakModTemp === null || mt > peakModTemp) peakModTemp = mt;
    }
    const avgIrr = filteredReadings.length > 0 ? irrSum / filteredReadings.length : null;

    page.appendChild(
      PageHeader({
        breadcrumb: 'GENERATION · ACTUAL READINGS',
        title: 'Actual Plant Readings',
        subtitle: 'Measured inverter and meter telemetry logged in MySQL with live weather & prediction verification.',
        actions: el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => loadData(true) }, iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }), el('span', null, 'Refresh')),
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: plants.length === 0, onClick: () => { modalMode = 'create'; editingReading = null; modalOpen = true; renderModals(); } }, iconEl('plus', { size: 15 }), el('span', null, 'Add Reading'))
        ),
      })
    );

    page.appendChild(ModuleSubNav({ items: GENERATION_TABS, currentPath: '/readings' }));

    page.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Readings metrics' },
        StatCard({ label: 'Readings Loaded', value: filteredReadings.length.toLocaleString(), subtext: 'In active filter window', icon: 'activity', tone: 'info', loading }),
        StatCard({ label: 'Peak Observed Power', value: peakKw !== null ? peakKw.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—', unit: peakKw !== null ? 'kW' : undefined, subtext: 'Maximum observed generation', icon: 'sun', tone: 'accent', highlight: peakKw !== null, loading }),
        StatCard({ label: 'Mean Irradiation', value: avgIrr !== null ? avgIrr.toFixed(3) : '—', unit: avgIrr !== null ? 'kW/m²' : undefined, subtext: 'Average pyranometer flux', icon: 'flame', tone: 'success', loading }),
        StatCard({ label: 'Peak Module Temp', value: peakModTemp !== null ? peakModTemp.toFixed(1) : '—', unit: peakModTemp !== null ? '°C' : undefined, subtext: 'Highest array surface reading', icon: 'thermometer', tone: 'warning', loading })
      )
    );

    if (plants.length > 0) {
      const cmpSelect = el(
        'select',
        {
          id: 'rd-cmp-plant',
          className: 'select-field',
          value: comparePlantId,
          onChange: (e) => {
            comparePlantId = e.target.value;
            compareReadingId = '';
            executeCompare(comparePlantId, { persistAlert: false });
          },
        },
        ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name}`))
      );
      cmpSelect.value = comparePlantId;

      const verdict = getReadingVerdictMeta(compareResult);

      page.appendChild(
        el(
          'section',
          { className: 'arp-comparePanel', 'aria-label': 'Backend forecast comparison' },
          el(
            'div',
            { className: 'arp-compareHeader' },
            el('div', null, el('h2', { className: 'arp-compareTitle' }, 'Prediction vs. Actual Verification'), el('p', { className: 'arp-compareSub' }, 'Real-time backend comparison checking recorded output against saved forecast thresholds')),
            el(
              'div',
              { className: 'arp-compareControls' },
              el('div', { className: 'arp-ctrlGroup' }, el('label', { for: 'rd-cmp-plant', className: 'arp-ctrlLabel' }, 'Plant'), cmpSelect),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  disabled: !comparePlantId || compareLoading,
                  onClick: () => executeCompare(comparePlantId, { reading_id: compareReadingId ? Number(compareReadingId) : undefined, persistAlert: false }),
                },
                iconEl(compareLoading ? 'loader' : 'git-compare', { size: 14, className: compareLoading ? 'spin' : '' }),
                el('span', null, 'Check Latest')
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-sm',
                  disabled: !comparePlantId || compareLoading,
                  onClick: () => executeCompare(comparePlantId, { reading_id: compareReadingId ? Number(compareReadingId) : undefined, persistAlert: true }),
                },
                iconEl('shield-alert', { size: 14 }),
                el('span', null, 'Audit & Flag Alert')
              )
            )
          ),
          compareError
            ? el('div', { className: 'arp-verdictBanner arp-verdictNeutral' }, el('span', { style: { fontSize: '12.5px', color: 'var(--text-secondary)' } }, compareError?.message || 'Comparison check requires both a saved forecast and an actual reading.'))
            : compareResult
              ? [
                  el(
                    'div',
                    { className: 'arp-compareGrid' },
                    el('div', { className: 'arp-compareCell' }, el('span', { className: 'arp-compareCellLabel' }, 'Predicted Power'), el('span', { className: 'arp-compareCellVal', style: { color: 'var(--color-predicted)' } }, `${Number(compareResult.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW`), el('span', { className: 'arp-compareCellMeta' }, `Forecast #${compareResult.forecast_id ?? '—'}`)),
                    el('div', { className: 'arp-compareCell' }, el('span', { className: 'arp-compareCellLabel' }, 'Actual Power'), el('span', { className: 'arp-compareCellVal', style: { color: 'var(--color-accent)' } }, `${Number(compareResult.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW`), el('span', { className: 'arp-compareCellMeta' }, `Reading #${compareResult.reading_id ?? '—'}`)),
                    el('div', { className: 'arp-compareCell' }, el('span', { className: 'arp-compareCellLabel' }, 'Residual'), el('span', { className: 'arp-compareCellVal' }, `${compareResult.residual_kw >= 0 ? '+' : ''}${Number(compareResult.residual_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW`), el('span', { className: 'arp-compareCellMeta' }, `Backend Threshold: ${Number(compareResult.threshold_kw).toLocaleString()} kW`)),
                    el('div', { className: 'arp-compareCell' }, el('span', { className: 'arp-compareCellLabel' }, 'Deviation'), el('span', { className: 'arp-compareCellVal' }, compareResult.deviation_percent !== null && compareResult.deviation_percent !== undefined ? `${compareResult.deviation_percent}%` : '—'), el('span', { className: 'arp-compareCellMeta' }, `Irradiance: ${Number(compareResult.irradiation).toFixed(2)} kW/m²`)),
                    el('div', { className: 'arp-compareCell' }, el('span', { className: 'arp-compareCellLabel' }, 'Status'), el('div', { style: { marginTop: '2px' } }, StatusIndicator({ tone: verdict.tone, label: verdict.label })), el('span', { className: 'arp-compareCellMeta' }, compareResult.severity ? `Severity: ${compareResult.severity}` : 'Within threshold'))
                  ),
                  el(
                    'div',
                    { className: `arp-verdictBanner ${verdict.bannerClass}` },
                    el('span', { style: { fontSize: '13px', fontWeight: 500, color: 'var(--text-primary)' } }, compareResult.reason),
                    compareResult.alert_generated && compareResult.alert?.id
                      ? el('a', { href: hrefFor(`/alerts?plant_id=${encodeURIComponent(comparePlantId)}`), className: 'btn btn-secondary btn-sm', onClick: (e) => { e.preventDefault(); navigate(`/alerts?plant_id=${encodeURIComponent(comparePlantId)}`); } }, iconEl('check-circle', { size: 13 }), el('span', null, `Alert #${compareResult.alert.id} Created`))
                      : null
                  ),
                ]
              : null
        )
      );
    }

    // Aligned Pairs & Thermal Series
    const alignedPairs = alignForecastsAndReadings(forecasts, filteredReadings, 30).map((p) => ({
      ...p,
      label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit' }).format(new Date(p.timestamp)),
    }));
    const thermalSeries = [...filteredReadings]
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
      .slice(-60)
      .map((r) => ({
        label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit' }).format(new Date(r.timestamp)),
        actual_power_kw: Number(r.actual_power_kw),
        module_temperature: Number(r.module_temperature),
      }));

    const chartMount = el('div', { style: { width: '100%', height: '275px' } });
    if (!loading && !error) {
      if (activeChartMode === 'comparison' && alignedPairs.length > 0) {
        renderComposedChart(chartMount, alignedPairs, {
          height: 255,
          xKey: 'label',
          series: [
            { key: 'actual_power_kw', name: 'Actual Power (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2, unit: 'kW' },
            { key: 'predicted_power_kw', name: 'Predicted Power (kW)', type: 'line', color: '#38bdf8', strokeWidth: 2, dashed: true, unit: 'kW' },
          ],
        });
      } else if (activeChartMode === 'thermal' && thermalSeries.length > 0) {
        renderComposedChart(chartMount, thermalSeries, {
          height: 255,
          xKey: 'label',
          series: [
            { key: 'actual_power_kw', name: 'Actual Power (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2, unit: 'kW' },
            { key: 'module_temperature', name: 'Module Temp (°C)', type: 'line', color: '#fb7185', strokeWidth: 1.75, yAxis: 'right', unit: '°C' },
          ],
          rightAxis: { color: '#fb7185', formatter: (v) => `${Math.round(v)}°` },
        });
      }
    }

    page.appendChild(
      ChartCard({
        title: activeChartMode === 'comparison' ? 'Prediction vs Actual Power Trajectory' : 'Actual Power & Thermal Correlation',
        subtitle: activeChartMode === 'comparison' ? 'Aligned forecast and reading pairs within ±30 min tolerance (kW)' : 'Measured AC generation (kW) plotted against module temperature (°C)',
        actions: el(
          'div',
          { className: 'arp-chartTabs', role: 'tablist', 'aria-label': 'Chart view mode' },
          el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeChartMode === 'comparison'), className: `arp-chartTabBtn ${activeChartMode === 'comparison' ? 'arp-chartTabBtnActive' : ''}`, onClick: () => { activeChartMode = 'comparison'; render(); } }, `Prediction vs Actual (${alignedPairs.length})`),
          el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeChartMode === 'thermal'), className: `arp-chartTabBtn ${activeChartMode === 'thermal' ? 'arp-chartTabBtnActive' : ''}`, onClick: () => { activeChartMode = 'thermal'; render(); } }, `Thermal & Power (${thermalSeries.length})`)
        ),
        loading,
        error: error?.message || null,
        isEmpty: activeChartMode === 'comparison' ? alignedPairs.length === 0 : thermalSeries.length === 0,
        emptyTitle: 'No generation telemetry in window',
        emptyDescription: 'Expand the date window or log a reading to visualize power comparison curves.',
        onRetry: () => loadData(true),
        height: 275,
        children: chartMount,
      })
    );

    // Filter toolbar
    const pSelect = el(
      'select',
      {
        className: 'select-field arp-filterSelect',
        'aria-label': 'Filter readings by plant',
        value: plantFilter,
        onChange: (e) => { plantFilter = e.target.value; loadData(false); },
      },
      el('option', { value: 'all' }, 'All Plants'),
      ...plants.map((p) => el('option', { value: p.plant_id }, p.plant_id))
    );
    pSelect.value = plantFilter;

    const wSelect = el(
      'select',
      {
        className: 'select-field arp-filterSelect',
        'aria-label': 'Filter readings by window',
        value: dateWindow,
        onChange: (e) => {
          dateWindow = e.target.value;
          if (dateWindow !== 'custom') loadData(false);
          else render();
        },
      },
      el('option', { value: '24h' }, 'Last 24h'),
      el('option', { value: '7d' }, 'Last 7d'),
      el('option', { value: '30d' }, 'Last 30d'),
      el('option', { value: 'custom' }, 'Custom Range')
    );
    wSelect.value = dateWindow;

    const sSelect = el(
      'select',
      {
        className: 'select-field arp-filterSelect',
        'aria-label': 'Filter readings by source',
        value: sourceFilter,
        onChange: (e) => { sourceFilter = e.target.value; pageSkip = 0; render(); },
      },
      el('option', { value: 'all' }, 'All Sources'),
      el('option', { value: 'scada' }, 'scada'),
      el('option', { value: 'inverter' }, 'inverter'),
      el('option', { value: 'meter' }, 'meter'),
      el('option', { value: 'historical_dataset' }, 'historical_dataset'),
      el('option', { value: 'manual' }, 'manual')
    );
    sSelect.value = sourceFilter;

    page.appendChild(
      el(
        'section',
        { className: 'arp-toolbar', 'aria-label': 'Reading filters' },
        el(
          'div',
          { className: 'arp-toolbarTop' },
          el(
            'div',
            { className: 'arp-filtersLeft' },
            el(
              'div',
              { className: 'arp-searchWrap' },
              iconEl('search', { size: 14, className: 'arp-searchIcon' }),
              el('input', {
                type: 'search',
                className: 'input-field arp-searchInput',
                placeholder: 'Search plant ID, source, or ID...',
                'aria-label': 'Search actual readings',
                value: searchQuery,
                onInput: (e) => { searchQuery = e.target.value; pageSkip = 0; render(); },
              })
            ),
            pSelect,
            wSelect,
            sSelect
          ),
          el('span', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${filteredReadings.length} reading${filteredReadings.length === 1 ? '' : 's'}`)
        ),
        dateWindow === 'custom'
          ? el(
              'div',
              { className: 'arp-customRangeRow' },
              el('div', { className: 'arp-ctrlGroup' }, el('label', { for: 'rd-start', className: 'arp-ctrlLabel' }, 'Start UTC / Local'), el('input', { id: 'rd-start', type: 'datetime-local', className: 'input-field mono', value: customStart, onInput: (e) => { customStart = e.target.value; } })),
              el('div', { className: 'arp-ctrlGroup' }, el('label', { for: 'rd-end', className: 'arp-ctrlLabel' }, 'End UTC / Local'), el('input', { id: 'rd-end', type: 'datetime-local', className: 'input-field mono', value: customEnd, onInput: (e) => { customEnd = e.target.value; } })),
              el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: !customStart || !customEnd, onClick: () => loadData(true) }, 'Apply Range')
            )
          : null
      )
    );

    if (error) {
      page.appendChild(ErrorState({ title: 'Failed to load readings', error, onRetry: () => loadData(true) }));
    } else {
      const columns = [
        { key: 'id', label: 'ID', mono: true },
        {
          key: 'plant_id',
          label: 'Plant',
          mono: true,
          render: (r) => el('a', { href: hrefFor(`/plants/${encodeURIComponent(r.plant_id)}`), style: { color: 'var(--color-accent)', fontWeight: 700 }, onClick: (e) => { e.preventDefault(); navigate(`/plants/${encodeURIComponent(r.plant_id)}`); } }, r.plant_id),
        },
        { key: 'timestamp', label: 'Reading Time', render: (r) => formatTimestamp(r.timestamp) },
        { key: 'actual_power_kw', label: 'Actual (kW)', align: 'right', numeric: true, render: (r) => Number(r.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
        { key: 'irradiation', label: 'Irradiation', align: 'right', numeric: true, render: (r) => `${Number(r.irradiation).toFixed(3)} kW/m²` },
        { key: 'ambient_temperature', label: 'Ambient °C', align: 'right', numeric: true, render: (r) => Number(r.ambient_temperature).toFixed(1) },
        { key: 'module_temperature', label: 'Module °C', align: 'right', numeric: true, render: (r) => Number(r.module_temperature).toFixed(1) },
        { key: 'source', label: 'Source', mono: true },
        {
          key: 'actions',
          label: 'Actions',
          align: 'right',
          render: (r) =>
            el(
              'div',
              { className: 'arp-rowActions' },
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', title: 'Compare reading', onClick: () => { comparePlantId = r.plant_id; compareReadingId = String(r.id); executeCompare(r.plant_id, { reading_id: r.id, persistAlert: false }); } }, iconEl('git-compare', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', title: 'Edit reading', onClick: () => { modalMode = 'edit'; editingReading = r; modalOpen = true; renderModals(); } }, iconEl('pencil', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', style: { color: 'var(--color-danger)' }, title: 'Delete reading', onClick: () => { deletingReading = r; renderModals(); } }, iconEl('trash', { size: 13 }))
            ),
        },
      ];

      page.appendChild(
        DataTable({
          columns,
          rows: pagedRows,
          loading,
          emptyTitle: 'No readings logged',
          emptyDescription: 'Add a solar generation reading or adjust your search, plant, and date filters.',
          pagination:
            filteredReadings.length > pageSize
              ? {
                  skip: pageSkip,
                  hasMore: pageSkip + pageSize < filteredReadings.length,
                  onPrev: () => { pageSkip = Math.max(0, pageSkip - pageSize); render(); },
                  onNext: () => { pageSkip += pageSize; render(); },
                }
              : null,
        })
      );
    }
  };

  loadData(false);

  return {
    destroy: () => {
      destroyed = true;
      if (cleanupForm) cleanupForm();
    },
  };
}
