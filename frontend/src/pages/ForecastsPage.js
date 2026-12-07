import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { renderComposedChart } from '../utils/charts.js';
import { listPlants } from '../api/plantsApi.js';
import { deleteForecast, listForecasts, predictFuturePower, predictHourlyPower, saveForecast } from '../api/predictionsApi.js';
import { formatForecastDateTime, formatHour12Label, formatTimestamp, getLocalYmdDate, toUtcIso } from '../utils/date.js';
import { addToast } from '../state/store.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { ChartCard } from '../components/charts/ChartCard.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';

function buildHourlyRows(hourly) {
  const slots = Array.isArray(hourly?.hourly_predictions) ? hourly.hourly_predictions : [];
  if (slots.length === 0) return [];
  const byHour = new Map(slots.map((slot) => [Number(slot.hour), slot]));
  return Array.from({ length: 24 }, (_, hour) => {
    const slot = byHour.get(hour);
    return slot || {
      hour,
      time_local: null,
      status: 'missing_weather_data',
      prediction_available: false,
      predicted_power_kw: null,
    };
  });
}

function hasValidPower(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

function aggregateCombinedHourly(allPlants, settledResults, dateLabel) {
  const succeeded = [];
  const failedPlants = [];

  allPlants.forEach((plant, index) => {
    const res = settledResults[index];
    if (res?.status === 'fulfilled' && Array.isArray(res.value?.hourly_predictions)) {
      succeeded.push({ plant, data: res.value });
    } else {
      failedPlants.push({
        plant,
        reason: res?.reason?.message || 'Hourly forecast request failed',
      });
    }
  });

  const totalPlants = allPlants.length;
  const slotMaps = succeeded.map((entry) => new Map(entry.data.hourly_predictions.map((s) => [Number(s.hour), s])));

  const rows = Array.from({ length: 24 }, (_, hour) => {
    let sumKw = 0;
    let availableCount = 0;
    for (const slotMap of slotMaps) {
      const slot = slotMap.get(hour);
      if (slot && slot.prediction_available && hasValidPower(slot.predicted_power_kw)) {
        sumKw += Number(slot.predicted_power_kw);
        availableCount += 1;
      }
    }

    const isComplete = totalPlants > 0 && failedPlants.length === 0 && availableCount === totalPlants;
    const totalKw = isComplete ? Math.round(sumKw * 100) / 100 : null;
    const totalMw = totalKw !== null ? Math.round((totalKw / 1000) * 1000) / 1000 : null;

    return {
      hour,
      isComplete,
      availableCount,
      totalPlants,
      totalKw,
      totalMw,
    };
  });

  const completeRows = rows.filter((r) => r.isComplete && r.totalKw !== null);
  const peakRow = completeRows.length > 0
    ? completeRows.reduce((best, cur) => (cur.totalKw > best.totalKw ? cur : best), completeRows[0])
    : null;

  return {
    date: succeeded[0]?.data?.date || dateLabel,
    timezone: succeeded[0]?.data?.timezone || 'Asia/Kolkata',
    totalPlants,
    succeededCount: succeeded.length,
    failedPlants,
    incompleteHoursCount: rows.filter((r) => !r.isComplete).length,
    peakHour: peakRow ? peakRow.hour : null,
    peakPowerKw: peakRow ? peakRow.totalKw : null,
    peakPowerMw: peakRow ? peakRow.totalMw : null,
    rows,
  };
}

export function mountForecastsPage(container, { searchParams }) {
  let destroyed = false;
  const today = getLocalYmdDate(0);
  let plants = [];
  let forecasts = [];
  let plantId = searchParams?.get('plant_id') || '';
  let targetDate = getLocalYmdDate(1);
  let targetHour = '13';

  let loading = true;
  let forecastsLoading = false;
  let predicting = false;
  let hourlyLoading = false;
  let saving = false;
  let error = null;
  let hourlyError = null;
  let prediction = null;
  let hourly = null;
  let savedId = null;
  let combined = null;
  let combinedLoading = false;
  let combinedError = null;
  let deletingForecast = null;
  let deleteLoading = false;

  let hourlyReqId = 0;
  let hourlyAbort = null;
  let combinedReqId = 0;
  let combinedAbort = null;

  const page = el('div', { className: 'fcp-root' });
  const dialogHost = el('div');
  container.append(page, dialogHost);

  const loadForecasts = async (selectedPlantId) => {
    forecastsLoading = true;
    render();
    try {
      const list = await listForecasts(selectedPlantId);
      if (destroyed || selectedPlantId !== plantId) return;
      forecasts = list;
    } catch (err) {
      if (!destroyed && !err?.isCanceled) {
        addToast({ tone: 'error', title: 'Saved Forecasts Error', message: err?.message || 'Could not load saved forecasts.' });
      }
    } finally {
      if (!destroyed && selectedPlantId === plantId) {
        forecastsLoading = false;
        render();
      }
    }
  };

  const loadHourly = async (selectedPlantId, selectedDate) => {
    if (!selectedPlantId || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate || '')) return null;
    if (hourlyAbort) hourlyAbort.abort();
    hourlyAbort = new AbortController();
    const reqId = ++hourlyReqId;

    hourlyLoading = true;
    hourlyError = null;
    render();

    try {
      const data = await predictHourlyPower(selectedPlantId, selectedDate, hourlyAbort.signal);
      if (destroyed || reqId !== hourlyReqId) return null;
      hourly = data;
      return data;
    } catch (err) {
      if (destroyed || reqId !== hourlyReqId || err?.isCanceled || err?.name === 'AbortError') return null;
      hourly = null;
      hourlyError = err;
      return null;
    } finally {
      if (!destroyed && reqId === hourlyReqId) {
        hourlyLoading = false;
        render();
      }
    }
  };

  const loadInitialData = async (force = false) => {
    loading = true;
    error = null;
    render();
    try {
      plants = await listPlants(undefined, { force });
      if (destroyed) return;
      if (!plantId || !plants.some((p) => p.plant_id === plantId)) {
        plantId = plants[0]?.plant_id || '';
      }
      loading = false;
      render();
      if (plantId) {
        await Promise.all([loadForecasts(plantId), loadHourly(plantId, targetDate)]);
      }
    } catch (err) {
      if (!destroyed) error = err;
      loading = false;
      if (!destroyed) render();
    }
  };

  const runPredict = async (e) => {
    e?.preventDefault();
    if (!plantId) return;
    predicting = true;
    error = null;
    savedId = null;
    render();
    try {
      const needsHourly = !hourly || hourlyError || hourly.plant_id !== plantId || hourly.date !== targetDate;
      const [predRes] = await Promise.all([
        predictFuturePower(plantId, targetDate, Number(targetHour)),
        needsHourly ? loadHourly(plantId, targetDate) : Promise.resolve(hourly),
      ]);
      if (destroyed) return;
      prediction = predRes;
    } catch (err) {
      if (!destroyed) error = err;
    } finally {
      predicting = false;
      if (!destroyed) render();
    }
  };

  const handleSave = async () => {
    if (!prediction || saving || savedId) return;
    saving = true;
    render();
    try {
      const ts = prediction.forecast_timestamp_utc || toUtcIso(`${targetDate}T${String(targetHour).padStart(2, '0')}:00:00`);
      const created = await saveForecast({
        plant_id: prediction.plant_id,
        forecast_timestamp: ts,
        predicted_power_kw: Number(prediction.predicted_power_kw),
        source: 'ml_model',
        model_version: prediction.model_version || null,
      });
      savedId = created.id;
      forecasts = await listForecasts(plantId);
      addToast({ tone: 'success', title: 'Forecast Saved', message: `Saved forecast #${created.id} (${created.predicted_power_kw} kW).` });
    } catch (err) {
      addToast({ tone: 'error', title: 'Save Failed', message: err?.message || 'Could not save forecast.' });
    } finally {
      saving = false;
      if (!destroyed) render();
    }
  };

  const showDeleteDialog = () => {
    clearEl(dialogHost);
    if (!deletingForecast) return;

    dialogHost.appendChild(ConfirmDialog({
      open: true,
      title: `Delete Forecast #${deletingForecast.id}?`,
      description: `This will permanently delete the saved forecast (${Number(deletingForecast.predicted_power_kw).toLocaleString()} kW) for ${deletingForecast.plant_id}.`,
      confirmLabel: 'Delete Forecast',
      loading: deleteLoading,
      onCancel: () => {
        deletingForecast = null;
        showDeleteDialog();
      },
      onConfirm: async () => {
        const forecastId = deletingForecast.id;
        deleteLoading = true;
        showDeleteDialog();
        try {
          await deleteForecast(forecastId);
          deletingForecast = null;
          deleteLoading = false;
          showDeleteDialog();
          forecasts = await listForecasts(plantId);
          addToast({ tone: 'success', title: 'Deleted', message: `Forecast #${forecastId} removed.` });
          render();
        } catch (err) {
          deleteLoading = false;
          showDeleteDialog();
          addToast({ tone: 'error', title: 'Delete Failed', message: err?.message || 'Could not delete forecast.' });
        }
      },
    }));
  };

  const runCombinedForecast = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate || '')) {
      combinedError = new Error('Select a valid date before generating a combined forecast.');
      render();
      return;
    }

    if (combinedAbort) combinedAbort.abort();
    combinedAbort = new AbortController();
    const reqId = ++combinedReqId;

    combinedLoading = true;
    combinedError = null;
    render();

    try {
      const allPlants = await listPlants(combinedAbort.signal, { force: true });
      if (destroyed || reqId !== combinedReqId) return;
      plants = allPlants;

      if (allPlants.length === 0) {
        combined = null;
        return;
      }

      const settled = await Promise.allSettled(
        allPlants.map((p) => {
          if (!hourlyLoading && hourly && !hourlyError && hourly.plant_id === p.plant_id && hourly.date === targetDate) {
            return Promise.resolve(hourly);
          }
          return predictHourlyPower(p.plant_id, targetDate, combinedAbort.signal);
        })
      );
      if (destroyed || reqId !== combinedReqId) return;

      const canceledOnly = settled.every(
        (r) => r.status === 'rejected' && (r.reason?.isCanceled || r.reason?.name === 'AbortError')
      );
      if (canceledOnly) return;

      const aggregated = aggregateCombinedHourly(allPlants, settled, targetDate);
      if (aggregated.succeededCount === 0) {
        const firstReason = settled.find((r) => r.status === 'rejected')?.reason;
        throw firstReason || new Error('Could not retrieve hourly predictions for any registered plant.');
      }
      combined = aggregated;
    } catch (err) {
      if (destroyed || reqId !== combinedReqId || err?.isCanceled || err?.name === 'AbortError') return;
      combined = null;
      combinedError = err;
    } finally {
      if (!destroyed && reqId === combinedReqId) {
        combinedLoading = false;
        render();
      }
    }
  };

  const render = () => {
    clearEl(page);
    page.appendChild(PageHeader({
      breadcrumb: 'FUTURE POWER PREDICTION',
      title: 'Future Solar Power Prediction',
      subtitle: 'Predict electricity generation from Open-Meteo weather forecasts and inspect the full 24-hour generation profile.',
    }));

    if (!loading && plants.length === 0) {
      page.appendChild(EmptyState({ icon: 'cpu', title: 'No registered plants', description: 'Register a solar plant first on the Plant Registration page.' }));
      return;
    }

    const plantSelect = el(
      'select',
      {
        id: 'fcp-plant',
        className: 'select-field',
        value: plantId,
        onChange: (e) => {
          plantId = e.target.value;
          prediction = null;
          savedId = null;
          error = null;
          loadForecasts(plantId);
          loadHourly(plantId, targetDate);
        },
      },
      ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_name} (${p.plant_id} · ${p.installed_capacity_mw} MW)`))
    );
    plantSelect.value = plantId;

    const dateInput = el('input', {
      id: 'fcp-date',
      type: 'date',
      min: today,
      className: 'input-field mono',
      value: targetDate,
      onInput: (e) => { targetDate = e.target.value; },
      onChange: (e) => {
        targetDate = e.target.value;
        prediction = null;
        savedId = null;
        error = null;
        combined = null;
        combinedError = null;
        loadHourly(plantId, targetDate);
      },
    });

    const hourSelect = el(
      'select',
      { id: 'fcp-hour', className: 'select-field mono', value: targetHour, onChange: (e) => { targetHour = e.target.value; } },
      ...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h) }, formatHour12Label(h)))
    );
    hourSelect.value = targetHour;

    page.appendChild(
      el(
        'form',
        { className: 'surface-card fpp-formCard', onSubmit: runPredict },
        el(
          'div',
          { className: 'fpp-formFields' },
          el('div', { className: 'fpp-field' }, el('label', { for: 'fcp-plant', className: 'fpp-label' }, 'Solar Plant'), plantSelect),
          el('div', { className: 'fpp-field' }, el('label', { for: 'fcp-date', className: 'fpp-label' }, 'Date'), dateInput),
          el('div', { className: 'fpp-field' }, el('label', { for: 'fcp-hour', className: 'fpp-label' }, 'Local Hour'), hourSelect)
        ),
        el(
          'div',
          { className: 'fpp-formFooter' },
          el('span', { className: 'mono', style: { fontSize: '11.5px', color: 'var(--text-muted)' } }, 'Uses Open-Meteo weather + trained SVR model'),
          el('button', { type: 'submit', className: 'btn btn-primary', disabled: predicting || !plantId }, iconEl(predicting ? 'loader' : 'zap', { size: 14, className: predicting ? 'spin' : '' }), el('span', null, predicting ? 'Predicting...' : 'Predict Power'))
        )
      )
    );

    if (error) page.appendChild(ErrorState({ title: 'Prediction failed', error, onRetry: runPredict }));

    if (prediction) {
      page.appendChild(
        el(
          'section',
          { className: 'surface-card fpp-resultCard' },
          el(
            'div',
            { className: 'fpp-resultHeader' },
            el(
              'div',
              null,
              el('span', { className: 'eyebrow' }, `${prediction.plant_name} (${prediction.plant_id})`),
              el('div', { className: 'fpp-powerReadout' }, el('span', { className: 'fpp-powerKw' }, `${Number(prediction.predicted_power_kw).toLocaleString()} `, el('span', { className: 'fpp-powerUnit' }, 'kW')), el('span', { className: 'fpp-powerMw' }, `(${(Number(prediction.predicted_power_kw) / 1000).toFixed(2)} MW)`)),
              el('div', { className: 'fpp-timestampRow' }, `${formatForecastDateTime(prediction.forecast_timestamp_local, prediction.target_date, prediction.target_hour)} (${prediction.plant_timezone})`)
            ),
            savedId
              ? el('span', { className: 'mono', style: { color: 'var(--color-success)' } }, `Saved #${savedId}`)
              : el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: saving, onClick: handleSave }, iconEl('check', { size: 14 }), el('span', null, saving ? 'Saving...' : 'Save Forecast'))
          ),
          el(
            'div',
            { className: 'fpp-weatherGrid' },
            el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Ambient Temp'), el('div', { className: 'fpp-metricVal' }, `${prediction.ambient_temperature_c} °C`)),
            el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Irradiation'), el('div', { className: 'fpp-metricVal' }, `${Number(prediction.irradiation_kw_m2).toFixed(3)} kW/m²`)),
            el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Module Temp (Est.)'), el('div', { className: 'fpp-metricVal' }, `${prediction.module_temperature_c} °C`)),
            el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Installed Capacity'), el('div', { className: 'fpp-metricVal' }, `${Number(prediction.installed_capacity_kw).toLocaleString()} kW`))
          ),
          prediction.explanation?.summary ? el('p', { className: 'fpp-explanationSummary' }, prediction.explanation.summary) : null,
          ...(prediction.warnings || []).map((w) => el('div', { className: 'fpp-advisoryBanner', role: 'status' }, iconEl('info', { size: 14 }), el('span', null, w)))
        )
      );
    }

    const hourlyRows = buildHourlyRows(hourly);
    const hasValidCurve = hourlyRows.some((s) => hasValidPower(s.predicted_power_kw));
    const chartData = hourlyRows.map((s) => ({
      label: `${String(s.hour).padStart(2, '0')}:00`,
      predicted_power_kw: hasValidPower(s.predicted_power_kw) ? Number(s.predicted_power_kw) : null,
    }));
    const chartMount = el('div', { style: { width: '100%', height: '240px' } });
    if (!hourlyLoading && !hourlyError && hasValidCurve) {
      renderComposedChart(chartMount, chartData, {
        height: 225,
        xKey: 'label',
        series: [{ key: 'predicted_power_kw', name: 'Hourly Predicted Power (kW)', type: 'area', color: '#38bdf8', strokeWidth: 2, unit: 'kW' }],
      });
    }

    const tzLabel = hourly?.timezone || 'Asia/Kolkata';
    const curveDateLabel = hourly?.date || targetDate;
    const peakText = hourly?.peak_power_kw != null
      ? `Peak: ${Number(hourly.peak_power_kw).toLocaleString()} kW at ${formatHour12Label(hourly.peak_hour)}`
      : hourlyLoading
        ? 'Fetching 24-hour Open-Meteo weather forecast...'
        : 'No valid hourly predictions available';

    if (plantId) {
      page.appendChild(ChartCard({
        title: `24-Hour Generation Curve — ${curveDateLabel} (${tzLabel})`,
        subtitle: peakText,
        loading: hourlyLoading,
        error: hourlyError,
        isEmpty: !hourlyLoading && !hourlyError && !hasValidCurve,
        emptyTitle: 'No hourly predictions available',
        emptyDescription: hourly?.warning || 'Weather data was unavailable for the selected plant and date.',
        onRetry: () => loadHourly(plantId, targetDate),
        height: 245,
        children: chartMount,
      }));

      const isPeakRow = (row) =>
        hourly?.peak_hour !== null &&
        hourly?.peak_hour !== undefined &&
        row.hour === hourly.peak_hour &&
        hasValidPower(row.predicted_power_kw);

      page.appendChild(
        el(
          'section',
          { className: 'fcp-sectionBlock' },
          el(
            'div',
            null,
            el('h2', { className: 'fcp-sectionTitle' }, 'Hourly Prediction Details'),
            el('p', { className: 'fcp-sectionSubtitle' }, `All 24 hours (00:00 to 23:00, ${tzLabel}) for ${curveDateLabel} · ${peakText}`)
          ),
          hourly?.warning && !hourlyError
            ? el('div', { className: 'fpp-advisoryBanner', role: 'status' }, iconEl('info', { size: 14 }), el('span', null, hourly.warning))
            : null,
          hourlyError
            ? ErrorState({ title: 'Unable to load hourly prediction details', error: hourlyError, onRetry: () => loadHourly(plantId, targetDate) })
            : DataTable({
                columns: [
                  {
                    key: 'hour',
                    label: 'Hour',
                    mono: true,
                    render: (r) => {
                      const label = `${String(r.hour).padStart(2, '0')}:00`;
                      return isPeakRow(r)
                        ? el('span', { className: 'fcp-hourCell' }, el('span', null, label), StatusIndicator({ tone: 'success', label: 'Peak' }))
                        : label;
                    },
                  },
                  {
                    key: 'predicted_power_kw',
                    label: 'Predicted Power (kW)',
                    align: 'right',
                    numeric: true,
                    render: (r) => hasValidPower(r.predicted_power_kw)
                      ? Number(r.predicted_power_kw).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                      : (r.detail || 'Missing data'),
                  },
                  {
                    key: 'predicted_power_mw',
                    label: 'Predicted Power (MW)',
                    align: 'right',
                    numeric: true,
                    render: (r) => hasValidPower(r.predicted_power_kw)
                      ? (Number(r.predicted_power_kw) / 1000).toFixed(3)
                      : '—',
                  },
                ],
                rows: hourlyRows,
                loading: hourlyLoading,
                rowKey: (r) => r.hour,
                rowClassName: (r) => (isPeakRow(r) ? 'fcp-peakRow' : undefined),
                emptyTitle: 'No hourly predictions available',
                emptyDescription: 'Select a plant and date to inspect all 24 hourly power predictions.',
              })
        )
      );
    }

    page.appendChild(
      el(
        'section',
        { className: 'fcp-sectionBlock' },
        el(
          'div',
          null,
          el('h2', { className: 'fcp-sectionTitle' }, 'Saved Forecasts'),
          el('p', { className: 'fcp-sectionSubtitle' }, 'Forecasts saved to MySQL for the selected solar plant.')
        ),
        DataTable({
          columns: [
            { key: 'id', label: 'ID', mono: true },
            { key: 'plant_id', label: 'Plant', mono: true },
            { key: 'forecast_timestamp', label: 'Forecast Time', render: (r) => formatTimestamp(r.forecast_timestamp) },
            { key: 'predicted_power_kw', label: 'Predicted (kW)', align: 'right', numeric: true, render: (r) => Number(r.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 }) },
            { key: 'source', label: 'Source', mono: true },
            { key: 'actions', label: '', align: 'right', render: (r) => el('button', { type: 'button', className: 'btn btn-ghost btn-sm', title: 'Delete forecast', style: { color: 'var(--color-danger)' }, onClick: () => { deletingForecast = r; showDeleteDialog(); } }, iconEl('trash', { size: 13 })) },
          ],
          rows: forecasts,
          loading: loading || forecastsLoading,
          emptyTitle: 'No saved forecasts yet',
          emptyDescription: 'Generate a future prediction above and click Save Forecast.',
        })
      )
    );

    const combinedContent = [];
    if (combinedLoading) {
      combinedContent.push(LoadingState({ variant: 'cards', cards: 3, message: `Aggregating 24-hour predictions across registered plants for ${targetDate}...` }));
    } else if (combinedError) {
      combinedContent.push(ErrorState({ title: 'Combined forecast failed', error: combinedError, onRetry: runCombinedForecast }));
    } else if (!combined) {
      combinedContent.push(EmptyState({
        icon: 'zap',
        title: 'No combined forecast generated yet',
        description: `Click "Generate Combined Forecast" to sum hourly SVR predictions across all registered TEJAS plants for ${targetDate}.`,
      }));
    } else {
      const combinedCurveValid = combined.rows.some((r) => r.isComplete && r.totalKw !== null);
      const combinedChartData = combined.rows.map((r) => ({
        label: `${String(r.hour).padStart(2, '0')}:00`,
        predicted_power_kw: r.isComplete ? r.totalKw : null,
      }));
      const combinedChartMount = el('div', { style: { width: '100%', height: '240px' } });
      if (combinedCurveValid) {
        renderComposedChart(combinedChartMount, combinedChartData, {
          height: 225,
          xKey: 'label',
          series: [{ key: 'predicted_power_kw', name: 'Combined Predicted Power (kW)', type: 'area', color: '#f59e0b', strokeWidth: 2, unit: 'kW' }],
        });
      }

      const combinedPeakText = combined.peakPowerKw !== null
        ? `Combined Peak: ${Number(combined.peakPowerKw).toLocaleString()} kW (${Number(combined.peakPowerMw).toFixed(3)} MW) at ${formatHour12Label(combined.peakHour)}`
        : 'Peak unavailable due to incomplete plant coverage';

      combinedContent.push(
        el(
          'div',
          { className: 'fpp-advisoryBanner', role: 'note' },
          iconEl('info', { size: 14 }),
          el('span', null, 'Combined predictions cover registered TEJAS solar plants only and do not represent entire DISCOM electricity supply.')
        )
      );

      if (combined.failedPlants.length > 0) {
        const failedNames = combined.failedPlants.map((f) => `${f.plant.plant_name} (${f.plant.plant_id})`).join(', ');
        combinedContent.push(
          el(
            'div',
            { className: 'fpp-validationBanner', role: 'alert' },
            `Warning: Hourly prediction failed for ${combined.failedPlants.length} plant(s): ${failedNames}. Affected hours are marked incomplete rather than treated as zero.`
          )
        );
      } else if (combined.incompleteHoursCount > 0) {
        combinedContent.push(
          el(
            'div',
            { className: 'fpp-validationBanner', role: 'status' },
            `Warning: ${combined.incompleteHoursCount} hour(s) had missing weather/prediction data for at least one plant and are marked incomplete.`
          )
        );
      }

      combinedContent.push(
        el(
          'div',
          { className: 'fpp-weatherGrid' },
          el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Registered Plants'), el('div', { className: 'fpp-metricVal' }, `${combined.totalPlants}`)),
          el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Contributing Plants'), el('div', { className: 'fpp-metricVal' }, `${combined.succeededCount} / ${combined.totalPlants}`)),
          el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Combined Peak Power'), el('div', { className: 'fpp-metricVal' }, combined.peakPowerKw !== null ? `${Number(combined.peakPowerKw).toLocaleString()} kW (${Number(combined.peakPowerMw).toFixed(3)} MW)` : 'Incomplete')),
          el('div', { className: 'fpp-metricCell' }, el('div', { className: 'fpp-metricLabel' }, 'Peak Generation Hour'), el('div', { className: 'fpp-metricVal' }, combined.peakHour !== null ? formatHour12Label(combined.peakHour) : 'Unavailable'))
        ),
        ChartCard({
          title: `Combined 24-Hour Generation Curve — ${combined.date} (${combined.timezone})`,
          subtitle: combinedPeakText,
          isEmpty: !combinedCurveValid,
          emptyTitle: 'Combined curve incomplete',
          emptyDescription: 'Hourly totals require valid predictions from all registered plants for an hour to plot without gaps.',
          height: 245,
          children: combinedChartMount,
        }),
        DataTable({
          columns: [
            {
              key: 'hour',
              label: 'Hour',
              mono: true,
              render: (r) => {
                const label = `${String(r.hour).padStart(2, '0')}:00`;
                return combined.peakHour !== null && r.hour === combined.peakHour && r.isComplete
                  ? el('span', { className: 'fcp-hourCell' }, el('span', null, label), StatusIndicator({ tone: 'success', label: 'Peak' }))
                  : label;
              },
            },
            {
              key: 'totalKw',
              label: 'Total Predicted Power (kW)',
              align: 'right',
              numeric: true,
              render: (r) => (r.isComplete && r.totalKw !== null
                ? Number(r.totalKw).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : `Incomplete (${r.availableCount}/${r.totalPlants} plants)`),
            },
            {
              key: 'totalMw',
              label: 'Total Predicted Power (MW)',
              align: 'right',
              numeric: true,
              render: (r) => (r.isComplete && r.totalMw !== null
                ? Number(r.totalMw).toFixed(3)
                : '—'),
            },
          ],
          rows: combined.rows,
          rowKey: (r) => r.hour,
          rowClassName: (r) => (combined.peakHour !== null && r.hour === combined.peakHour && r.isComplete ? 'fcp-peakRow' : undefined),
        })
      );
    }

    page.appendChild(
      el(
        'section',
        { className: 'fcp-historySection' },
        el(
          'div',
          { className: 'fcp-historyHeaderCard' },
          el(
            'div',
            null,
            el('span', { className: 'eyebrow' }, 'DISCOM AGGREGATE VIEW · REGISTERED TEJAS PLANTS ONLY'),
            el('h2', { className: 'fcp-sectionTitle' }, 'Combined Solar Generation Forecast'),
            el('p', { className: 'fcp-sectionSubtitle' }, `Aggregate 24-hour SVR prediction across all registered TEJAS plants for ${targetDate}.`)
          ),
          el(
            'div',
            { className: 'fcp-historyHeaderActions' },
            el(
              'button',
              { type: 'button', className: 'btn btn-primary', disabled: combinedLoading || plants.length === 0, onClick: runCombinedForecast },
              iconEl(combinedLoading ? 'loader' : 'trending-up', { size: 14, className: combinedLoading ? 'spin' : '' }),
              el('span', null, combinedLoading ? 'Generating...' : 'Generate Combined Forecast')
            )
          )
        ),
        ...combinedContent
      )
    );
  };

  loadInitialData(false);
  return { destroy: () => { destroyed = true; hourlyAbort?.abort(); combinedAbort?.abort(); clearEl(dialogHost); } };
}
