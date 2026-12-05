import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { listAlerts, previewComparison, runComparison, updateAlert } from '../api/alertsApi.js';
import { listForecasts } from '../api/forecastsApi.js';
import { deletePlant, getPlant } from '../api/plantsApi.js';
import { previewAutomaticPrediction, runAutomaticPrediction } from '../api/predictionsApi.js';
import { listReadings } from '../api/readingsApi.js';
import { getPlantWeather } from '../api/weatherApi.js';
import { buildFleetGenerationSeries, derivePlantStatus, PLANT_STATUS, PLANT_STATUS_TONE } from '../utils/dashboardSelectors.js';
import { formatTimestamp } from '../utils/date.js';
import { formatModelDisplayLabel, sanitizePredictionText } from '../utils/modelDisplay.js';
import { addToast, getSettings } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { AlertCard } from '../components/alerts/AlertCard.js';
import { PowerGenerationChart } from '../components/charts/PowerGenerationChart.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { SolarOrientationDial } from '../components/data-display/SolarOrientationDial.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';
import { mountPlantFormModal } from '../components/forms/PlantFormModal.js';
import { PageHeader } from '../components/layout/PageHeader.js';

export function mountPlantDetailsPage(container, { routeParams }) {
  const plantId = routeParams?.plantId || '';
  let destroyed = false;

  let loading = true;
  let error = null;
  let plant = null;
  let weather = null;
  let weatherError = null;
  let weatherLoading = false;
  let forecasts = [];
  let readings = [];
  let alerts = [];
  let comparison = null;
  let comparisonError = null;
  let autoPrediction = null;
  let predictLoading = false;
  let compareLoading = false;

  let activeTab = 'forecasts';
  let chartWindow = '7d';
  let showInputs = false;
  let editOpen = false;
  let deleteOpen = false;
  let deleteLoading = false;
  let updatingAlertId = null;

  const page = el('div', { className: 'app-page-stack' });
  const modalHost = el('div');
  const confirmHost = el('div');
  container.appendChild(page);
  container.appendChild(modalHost);
  container.appendChild(confirmHost);

  let cleanupEditModal = null;

  const loadAll = async (force = false) => {
    if (!plantId) return;
    loading = true;
    error = null;
    weatherError = null;
    comparisonError = null;
    render();

    try {
      const pData = await getPlant(plantId, undefined, { force });
      if (destroyed) return;
      plant = pData;

      const [wRes, fRes, rRes, aRes, cRes] = await Promise.allSettled([
        getPlantWeather(plantId, undefined, { force }),
        listForecasts({ plant_id: plantId, limit: 100 }, undefined, { force }),
        listReadings({ plant_id: plantId, limit: 100 }, undefined, { force }),
        listAlerts({ plant_id: plantId, limit: 100 }, undefined, { force }),
        previewComparison(plantId),
      ]);
      if (destroyed) return;

      weather = wRes.status === 'fulfilled' ? wRes.value : null;
      weatherError = wRes.status === 'rejected' ? wRes.reason : null;
      forecasts = fRes.status === 'fulfilled' ? fRes.value : [];
      readings = rRes.status === 'fulfilled' ? rRes.value : [];
      alerts = aRes.status === 'fulfilled' ? aRes.value : [];
      comparison = cRes.status === 'fulfilled' ? cRes.value : null;
      comparisonError =
        cRes.status === 'rejected' && cRes.reason?.status !== 404 ? cRes.reason : null;
      loading = false;
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
    }
    render();
  };

  const refreshWeather = async () => {
    weatherLoading = true;
    weatherError = null;
    render();
    try {
      weather = await getPlantWeather(plantId, undefined, { force: true });
    } catch (err) {
      weatherError = err;
    } finally {
      weatherLoading = false;
      render();
    }
  };

  const handlePreviewPredict = async () => {
    predictLoading = true;
    render();
    try {
      autoPrediction = await previewAutomaticPrediction(plantId);
      addToast({
        tone: 'info',
        title: 'Prediction Preview Ready',
        message: 'Automatic ML prediction computed from live Open-Meteo weather (not saved).',
      });
    } catch (err) {
      addToast({ tone: 'error', title: 'Prediction Preview Failed', message: err?.message || 'Could not compute automatic prediction.' });
    } finally {
      predictLoading = false;
      render();
    }
  };

  const handleSavePredict = async () => {
    predictLoading = true;
    render();
    try {
      const res = await runAutomaticPrediction(plantId);
      autoPrediction = res;
      if (res?.forecast_saved) {
        forecasts = await listForecasts({ plant_id: plantId, limit: 100 }, undefined, { force: true });
        addToast({ tone: 'success', title: 'Forecast Saved', message: `Predicted ${res.predicted_power_kw} kW saved as forecast #${res.forecast_id}.` });
      } else {
        addToast({ tone: 'warning', title: 'Forecast Not Saved', message: res?.warning || 'Prediction succeeded but the forecast could not be persisted.' });
      }
    } catch (err) {
      addToast({ tone: 'error', title: 'Auto-Prediction Failed', message: err?.message || 'Could not run automatic prediction.' });
    } finally {
      predictLoading = false;
      render();
    }
  };

  const handleRunCompare = async () => {
    compareLoading = true;
    render();
    try {
      const res = await runComparison(plantId, { create_alert: true });
      comparison = res;
      comparisonError = null;
      if (res.alert_generated) {
        alerts = await listAlerts({ plant_id: plantId, limit: 100 }, undefined, { force: true });
        addToast({ tone: 'warning', title: 'Deviation Alert Generated', message: `${res.severity?.toUpperCase()} alert created: ${res.reason}` });
      } else if (res.deviation_detected) {
        addToast({ tone: 'info', title: 'Deviation Already Recorded', message: 'An alert already exists for this forecast and reading pair.' });
      } else {
        addToast({ tone: 'success', title: 'Comparison Complete', message: res.reason || 'Actual generation is within normal operating range.' });
      }
    } catch (err) {
      addToast({ tone: 'error', title: 'Comparison Failed', message: err?.message || 'Could not compare latest forecast and reading.' });
    } finally {
      compareLoading = false;
      render();
    }
  };

  const handleAlertTransition = async (alertId, nextStatus) => {
    updatingAlertId = alertId;
    render();
    try {
      const updated = await updateAlert(alertId, { status: nextStatus });
      alerts = alerts.map((a) => (a.id === alertId ? updated : a));
      addToast({ tone: 'success', title: 'Alert Updated', message: `Alert #${alertId} marked as ${nextStatus}.` });
    } catch (err) {
      addToast({ tone: 'error', title: 'Alert Update Failed', message: err?.message || 'Could not update alert status.' });
    } finally {
      updatingAlertId = null;
      render();
    }
  };

  const renderModals = () => {
    if (cleanupEditModal) {
      cleanupEditModal();
      cleanupEditModal = null;
    }
    if (editOpen && plant) {
      cleanupEditModal = mountPlantFormModal(modalHost, {
        open: true,
        initialPlant: plant,
        onClose: () => { editOpen = false; renderModals(); },
        onSaved: (updated) => {
          editOpen = false;
          renderModals();
          addToast({ tone: 'success', title: 'Plant Updated', message: `${updated.plant_name} updated in MySQL.` });
          loadAll(true);
        },
      });
    }

    clearEl(confirmHost);
    if (deleteOpen) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          title: `Delete plant "${plant?.plant_name}"?`,
          description: `This permanently deletes plant ${plantId} and cascades across linked forecasts, readings, and alerts in MySQL.`,
          confirmLabel: 'Delete Plant',
          loading: deleteLoading,
          onCancel: () => { deleteOpen = false; renderModals(); },
          onConfirm: async () => {
            deleteLoading = true;
            renderModals();
            try {
              await deletePlant(plantId);
              addToast({ tone: 'success', title: 'Plant Deleted', message: `Plant "${plantId}" and linked records were deleted.` });
              navigate('/plants', { replace: true });
            } catch (err) {
              deleteLoading = false;
              addToast({ tone: 'error', title: 'Delete Failed', message: err?.message || 'Could not delete plant.' });
              renderModals();
            }
          },
        })
      );
    }
  };

  const render = () => {
    clearEl(page);
    const settings = getSettings();

    const backLink = el(
      'a',
      { href: hrefFor('/plants'), className: 'pdp-breadcrumbLink', onClick: (e) => { e.preventDefault(); navigate('/plants'); } },
      iconEl('arrow-left', { size: 13 }),
      el('span', null, 'Back to Plants')
    );

    if (loading && !plant) {
      page.appendChild(PageHeader({ title: `Plant Details — ${plantId}`, breadcrumb: backLink }));
      page.appendChild(LoadingState({ variant: 'cards', cards: 4, message: 'Loading plant telemetry...' }));
      page.appendChild(LoadingState({ variant: 'chart', message: 'Loading plant history...' }));
      return;
    }

    if (error || !plant) {
      page.appendChild(PageHeader({ title: `Plant Details — ${plantId}`, breadcrumb: backLink }));
      if (error?.status === 404) {
        page.appendChild(
          EmptyState({
            icon: 'cpu',
            title: `Plant "${plantId}" not found`,
            description: 'This plant may have been deleted or the identifier does not exist in MySQL.',
            action: el('a', { href: hrefFor('/plants'), className: 'btn btn-primary', onClick: (e) => { e.preventDefault(); navigate('/plants'); } }, 'Return to Plants'),
          })
        );
      } else {
        page.appendChild(ErrorState({ title: 'Failed to load plant details', error, onRetry: () => loadAll(true) }));
      }
      return;
    }

    let latestReading = null;
    for (const r of readings) {
      if (!latestReading || new Date(r.timestamp) > new Date(latestReading.timestamp)) latestReading = r;
    }
    const latestForecast = forecasts[0] || null;
    const derivedStatus = derivePlantStatus(plant, latestReading, alerts, { freshnessThresholdHours: settings.readingFreshnessHours });
    const capacityKw = Math.round(Number(plant.installed_capacity_mw) * 1000);
    const w = weather?.weather;
    const series = buildFleetGenerationSeries(forecasts, readings, chartWindow);

    page.appendChild(
      PageHeader({
        breadcrumb: 'SOLAR PLANTS · PLANT DETAILS',
        title: plant.plant_name,
        subtitle: `Plant ID: ${plant.plant_id} • Type: ${String(plant.plant_type).replace(/_/g, ' ')}`,
        actions: el(
          'div',
          { className: 'pdp-headerActions' },
          el('a', { href: hrefFor('/plants'), className: 'pdp-breadcrumbLink', onClick: (e) => { e.preventDefault(); navigate('/plants'); } }, iconEl('arrow-left', { size: 13 }), el('span', null, 'All Plants')),
          StatusIndicator({ tone: PLANT_STATUS_TONE[derivedStatus.status] || 'neutral', label: derivedStatus.status, title: derivedStatus.reason }),
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => loadAll(true) }, iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }), el('span', null, 'Refresh')),
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => { editOpen = true; renderModals(); } }, iconEl('pencil', { size: 14 }), el('span', null, 'Edit')),
          el('button', { type: 'button', className: 'btn btn-danger btn-sm', onClick: () => { deleteOpen = true; renderModals(); } }, iconEl('trash', { size: 14 }), el('span', null, 'Delete'))
        ),
      })
    );

    // Orientation strip
    page.appendChild(
      el(
        'section',
        { className: 'pdp-geometryStrip', 'aria-label': 'Collector geometry' },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '16px' } },
          SolarOrientationDial({ tilt: plant.tilt, azimuth: plant.azimuth, size: 64 }),
          el(
            'div',
            null,
            el('span', { className: 'eyebrow' }, 'PANEL ORIENTATION'),
            el('div', { style: { fontFamily: 'var(--font-display)', fontSize: '16px', fontWeight: 700, marginTop: '2px' } }, `Tilt ${plant.tilt ?? '—'}° · Azimuth ${plant.azimuth ?? '—'}°`),
            el('div', { className: 'mono', style: { fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '3px' } }, `Coordinates ${Number(plant.latitude).toFixed(4)}° N, ${Number(plant.longitude).toFixed(4)}° E`)
          )
        ),
        el('div', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${capacityKw.toLocaleString()} kW Rated Nameplate · ${String(plant.plant_type).replace(/_/g, ' ').toUpperCase()}`)
      )
    );

    // KPI Grid
    page.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Plant summary' },
        StatCard({
          label: 'Installed Capacity',
          value: Number(plant.installed_capacity_mw).toFixed(2),
          unit: 'MW',
          trend: `${capacityKw.toLocaleString()} kW`,
          subtext: `Type: ${String(plant.plant_type).replace(/_/g, ' ')}`,
          icon: 'gauge',
          tone: 'success',
        }),
        StatCard({
          label: 'Location & Orientation',
          value: `${Number(plant.latitude).toFixed(2)}°, ${Number(plant.longitude).toFixed(2)}°`,
          subtext: plant.tilt !== null || plant.azimuth !== null ? `Tilt ${plant.tilt ?? '—'}° • Azimuth ${plant.azimuth ?? '—'}°` : 'Panel tilt & azimuth not configured',
          icon: 'map-pin',
          tone: 'info',
        }),
        StatCard({
          label: 'Latest Actual Reading',
          value: latestReading ? Number(latestReading.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—',
          unit: latestReading ? 'kW' : undefined,
          trend: latestReading ? latestReading.source : undefined,
          subtext: latestReading ? `${formatTimestamp(latestReading.timestamp)}${derivedStatus.isStale ? ' (Stale)' : ''}` : 'No actual readings logged yet',
          icon: 'activity',
          tone: 'accent',
          highlight: Boolean(latestReading),
        }),
        StatCard({
          label: 'Latest Forecast',
          value: latestForecast ? Number(latestForecast.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—',
          unit: latestForecast ? 'kW' : undefined,
          trend: latestForecast ? latestForecast.source : undefined,
          subtext: latestForecast ? formatTimestamp(latestForecast.forecast_timestamp) : 'No forecasts saved yet',
          icon: 'zap',
          tone: 'info',
        })
      )
    );

    // Weather + Auto Prediction Workbench
    const weatherCard = el(
      'section',
      { className: 'surface-card pdp-card' },
      el(
        'div',
        { className: 'pdp-cardHeader' },
        el(
          'div',
          null,
          el('h2', { className: 'pdp-cardTitle' }, 'Live Plant Weather'),
          el('p', { className: 'pdp-cardSubtitle' }, w ? `Open-Meteo at ${w.observed_at_local} (${w.timezone})` : 'Current conditions at stored plant coordinates')
        ),
        el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: weatherLoading, onClick: refreshWeather }, iconEl('refresh-cw', { size: 13, className: weatherLoading ? 'spin' : '' }), el('span', null, 'Refresh Weather'))
      ),
      weatherLoading && !w
        ? LoadingState({ message: 'Fetching Open-Meteo telemetry...' })
        : weatherError
          ? ErrorState({ title: 'Weather service unavailable', error: weatherError, onRetry: refreshWeather })
          : !w
            ? EmptyState({ title: 'No weather data', description: 'Click Refresh Weather to query Open-Meteo.' })
            : el(
                'div',
                { className: 'pdp-weatherGrid' },
                el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, iconEl('thermometer', { size: 13, style: { color: 'var(--color-accent)' } }), el('span', null, 'Ambient Temp')), el('div', { className: 'tabular-nums pdp-metricValue' }, w.ambient_temperature_c ?? '—', el('span', { className: 'pdp-metricUnit' }, w.units?.temperature || '°C'))),
                el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, iconEl('droplets', { size: 13, style: { color: 'var(--color-predicted)' } }), el('span', null, 'Humidity')), el('div', { className: 'tabular-nums pdp-metricValue' }, w.relative_humidity_percent ?? '—', el('span', { className: 'pdp-metricUnit' }, w.units?.humidity || '%'))),
                el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, iconEl('sun', { size: 13, style: { color: 'var(--color-accent)' } }), el('span', null, 'Shortwave Radiation')), el('div', { className: 'tabular-nums pdp-metricValue' }, w.shortwave_radiation_w_m2 ?? '—', el('span', { className: 'pdp-metricUnit' }, w.units?.radiation || 'W/m²'))),
                el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, iconEl('compass', { size: 13, style: { color: 'var(--color-teal)' } }), el('span', null, 'Irradiation')), el('div', { className: 'tabular-nums pdp-metricValue' }, w.irradiation_kw_m2 !== null && w.irradiation_kw_m2 !== undefined ? Number(w.irradiation_kw_m2).toFixed(3) : '—', el('span', { className: 'pdp-metricUnit' }, 'kW/m²')))
              )
    );

    const predictCard = el(
      'section',
      { className: 'surface-card pdp-card' },
      el(
        'div',
        { className: 'pdp-cardHeader' },
        el(
          'div',
          null,
          el('h2', { className: 'pdp-cardTitle' }, 'Current-Conditions Solar Prediction'),
          el('p', { className: 'pdp-cardSubtitle' }, 'Modelled output estimated from live weather and plant capacity')
        ),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: predictLoading, onClick: handlePreviewPredict }, iconEl(predictLoading ? 'loader' : 'sparkles', { size: 13, className: predictLoading ? 'spin' : '' }), el('span', null, 'Preview')),
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: predictLoading, onClick: handleSavePredict }, iconEl(predictLoading ? 'loader' : 'zap', { size: 13, className: predictLoading ? 'spin' : '' }), el('span', null, 'Run & Save Forecast'))
        )
      ),
      !autoPrediction
        ? EmptyState({ icon: 'zap', title: 'Run automatic prediction', description: 'Click Preview for a read-only estimate or Run & Save Forecast to store an ML forecast row in MySQL.' })
        : el(
            'div',
            { className: 'pdp-predictionBox' },
            el(
              'div',
              { className: 'pdp-predValueRow' },
              el(
                'div',
                null,
                el('div', { style: { fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 } }, 'PREDICTED POWER OUTPUT'),
                el('div', { className: 'tabular-nums pdp-predPower' }, `${Number(autoPrediction.predicted_power_kw).toLocaleString()} kW`)
              ),
              el(
                'div',
                { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                StatusIndicator({ tone: 'info', label: `CF ${(Number(autoPrediction.capacity_factor) * 100).toFixed(1)}%` }),
                autoPrediction.prediction_exceeds_capacity ? StatusIndicator({ tone: 'warning', label: 'Clipped to Capacity' }) : null,
                autoPrediction.forecast_saved ? StatusIndicator({ tone: 'success', label: `Saved #${autoPrediction.forecast_id}` }) : null
              )
            ),
            el('p', { style: { fontSize: '12px', color: 'var(--text-secondary)' } }, sanitizePredictionText(autoPrediction.scaling_note)),
            el(
              'button',
              { type: 'button', className: 'btn btn-ghost btn-sm', style: { alignSelf: 'flex-start' }, onClick: () => { showInputs = !showInputs; render(); } },
              showInputs ? 'Hide Model Inputs' : 'Inspect Model Inputs'
            ),
            showInputs && autoPrediction.inputs_used
              ? el(
                  'div',
                  { className: 'pdp-inputsList' },
                  ...Object.entries(autoPrediction.inputs_used).map(([k, info]) =>
                    el('div', { className: 'pdp-inputRow' }, el('span', { className: 'mono', style: { color: 'var(--text-secondary)' } }, k), el('strong', { className: 'mono' }, `${info.value} ${info.unit || ''}`))
                  )
                )
              : null
          )
    );

    page.appendChild(el('div', { className: 'pdp-workbenchGrid' }, weatherCard, predictCard));

    // Deviation comparison card
    page.appendChild(
      el(
        'section',
        { className: 'surface-card pdp-card' },
        el(
          'div',
          { className: 'pdp-cardHeader' },
          el('div', null, el('h2', { className: 'pdp-cardTitle' }, 'Deviation & Comparison'), el('p', { className: 'pdp-cardSubtitle' }, 'Compares latest saved forecast against latest actual reading using backend deviation rules')),
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: compareLoading, onClick: handleRunCompare }, iconEl(compareLoading ? 'loader' : 'shield-alert', { size: 13, className: compareLoading ? 'spin' : '' }), el('span', null, 'Check & Generate Alert'))
        ),
        comparisonError
          ? ErrorState({ title: 'Comparison check failed', error: comparisonError, onRetry: () => loadAll(true) })
          : !comparison
            ? EmptyState({ title: 'Comparison unavailable', description: 'Ensure this plant has at least one forecast and one actual reading to evaluate deviations.' })
            : el(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' } },
                el(
                  'div',
                  { className: 'pdp-compareStrip' },
                  el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, `Predicted (#${comparison.forecast_id})`), el('div', { className: 'mono pdp-metricValue' }, `${Number(comparison.predicted_power_kw).toLocaleString()} kW`), el('div', { style: { fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' } }, formatTimestamp(comparison.forecast_timestamp))),
                  el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, `Actual (#${comparison.reading_id})`), el('div', { className: 'mono pdp-metricValue' }, `${Number(comparison.actual_power_kw).toLocaleString()} kW`), el('div', { style: { fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' } }, formatTimestamp(comparison.reading_timestamp))),
                  el('div', { className: 'pdp-metricTile' }, el('div', { className: 'pdp-metricLabel' }, 'Residual / Threshold'), el('div', { className: 'mono pdp-metricValue' }, `${comparison.residual_kw >= 0 ? '+' : ''}${Number(comparison.residual_kw).toLocaleString()} kW`), el('div', { style: { fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' } }, `Threshold ±${Number(comparison.threshold_kw).toLocaleString()} kW`)),
                  el(
                    'div',
                    { className: 'pdp-metricTile' },
                    el('div', { className: 'pdp-metricLabel' }, 'Evaluation Result'),
                    el(
                      'div',
                      { style: { marginTop: '6px' } },
                      StatusIndicator({
                        tone: comparison.deviation_detected ? 'danger' : 'success',
                        label: comparison.deviation_detected ? `Deviation (${comparison.severity || 'flagged'})` : comparison.daytime ? 'Normal Range' : 'Nighttime / Low Irr',
                      })
                    )
                  )
                ),
                el('p', { style: { fontSize: '13px', color: 'var(--text-secondary)' } }, comparison.reason)
              )
      )
    );

    // Chart
    page.appendChild(
      PowerGenerationChart({
        data: series,
        dateWindow: chartWindow,
        onChangeWindow: (wVal) => { chartWindow = wVal; render(); },
      })
    );

    // Tabbed history
    const forecastColumns = [
      { key: 'id', label: 'ID', mono: true },
      { key: 'forecast_timestamp', label: 'Forecast Time', render: (r) => formatTimestamp(r.forecast_timestamp) },
      { key: 'predicted_power_kw', label: 'Predicted (kW)', align: 'right', numeric: true, render: (r) => Number(r.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
      { key: 'source', label: 'Source', mono: true },
      { key: 'model_version', label: 'Prediction Engine', render: (r) => formatModelDisplayLabel(r.model_version) },
      { key: 'created_at', label: 'Created', render: (r) => formatTimestamp(r.created_at) },
    ];
    const readingColumns = [
      { key: 'id', label: 'ID', mono: true },
      { key: 'timestamp', label: 'Reading Time', render: (r) => formatTimestamp(r.timestamp) },
      { key: 'actual_power_kw', label: 'Actual (kW)', align: 'right', numeric: true, render: (r) => Number(r.actual_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
      { key: 'irradiation', label: 'Irradiation', align: 'right', numeric: true, render: (r) => `${Number(r.irradiation).toFixed(3)} kW/m²` },
      { key: 'ambient_temperature', label: 'Ambient °C', align: 'right', numeric: true, render: (r) => Number(r.ambient_temperature).toFixed(1) },
      { key: 'module_temperature', label: 'Module °C', align: 'right', numeric: true, render: (r) => Number(r.module_temperature).toFixed(1) },
      { key: 'source', label: 'Source', mono: true },
    ];

    let tabBody;
    if (activeTab === 'forecasts') {
      tabBody = DataTable({ columns: forecastColumns, rows: forecasts, emptyTitle: 'No forecasts saved for this plant', emptyDescription: 'Use Run & Save Forecast above to generate an automatic ML forecast.' });
    } else if (activeTab === 'readings') {
      tabBody = DataTable({ columns: readingColumns, rows: readings, emptyTitle: 'No actual readings logged for this plant', emptyDescription: 'Actual SCADA, inverter, or manual readings recorded for this plant will appear here.' });
    } else {
      tabBody =
        alerts.length === 0
          ? EmptyState({ icon: 'alert-triangle', title: 'No alerts for this plant', description: 'No deviation alerts have been recorded for this plant.' })
          : el(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' } },
              ...alerts.map((al) =>
                el(
                  'div',
                  { className: 'pdp-alertRow' },
                  AlertCard({ alert: al }),
                  al.status !== 'resolved'
                    ? el(
                        'div',
                        { className: 'pdp-alertActions' },
                        al.status === 'open'
                          ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: updatingAlertId === al.id, onClick: () => handleAlertTransition(al.id, 'acknowledged') }, 'Acknowledge')
                          : null,
                        el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: updatingAlertId === al.id, onClick: () => handleAlertTransition(al.id, 'resolved') }, 'Resolve')
                      )
                    : null
                )
              )
            );
    }

    page.appendChild(
      el(
        'section',
        { className: 'surface-card pdp-card' },
        el(
          'div',
          { className: 'pdp-tabsHeader' },
          el(
            'div',
            { className: 'pdp-tabBar', role: 'tablist', 'aria-label': 'Plant history tabs' },
            el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'forecasts'), className: `pdp-tabBtn ${activeTab === 'forecasts' ? 'pdp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'forecasts'; render(); } }, `Forecast History (${forecasts.length})`),
            el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'readings'), className: `pdp-tabBtn ${activeTab === 'readings' ? 'pdp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'readings'; render(); } }, `Actual Readings (${readings.length})`),
            el('button', { type: 'button', role: 'tab', 'aria-selected': String(activeTab === 'alerts'), className: `pdp-tabBtn ${activeTab === 'alerts' ? 'pdp-tabBtnActive' : ''}`, onClick: () => { activeTab = 'alerts'; render(); } }, `Alerts (${alerts.length})`)
          )
        ),
        tabBody
      )
    );
  };

  loadAll(false);

  return {
    destroy: () => {
      destroyed = true;
      if (cleanupEditModal) cleanupEditModal();
    },
  };
}
