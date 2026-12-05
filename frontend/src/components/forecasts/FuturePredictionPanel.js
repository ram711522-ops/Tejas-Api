import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { renderComposedChart } from '../../utils/charts.js';
import { createForecast } from '../../api/forecastsApi.js';
import { predictFuturePower, predictHourlyPower } from '../../api/predictionsApi.js';
import {
  formatForecastDateTime,
  formatHour12Label,
  getLocalYmdDate,
  toUtcIso,
} from '../../utils/date.js';
import { formatModelDisplayLabel, sanitizePredictionText } from '../../utils/modelDisplay.js';
import { buildFuturePredictionExplanation } from '../../utils/predictionExplanation.js';
import { hrefFor, navigate } from '../../state/router.js';
import { StatusIndicator } from '../data-display/StatusIndicator.js';
import { EmptyState, ErrorState } from '../feedback/Feedback.js';

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  label: formatHour12Label(hour),
}));

const TZ_REGEX = /(Z|[+-]\d{2}:\d{2})$/i;

function isValidYmd(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim())) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() + 1 === m &&
    check.getUTCDate() === d
  );
}

function resolveForecastTimestampUtc(result) {
  if (!result) return '';
  const raw = String(result.forecast_timestamp_utc || result.forecast_timestamp_local || '').trim();
  if (raw && TZ_REGEX.test(raw) && !Number.isNaN(new Date(raw).getTime())) {
    try {
      return toUtcIso(raw);
    } catch {
      return '';
    }
  }
  if (
    isValidYmd(result.target_date) &&
    Number.isInteger(Number(result.target_hour)) &&
    Number(result.target_hour) >= 0 &&
    Number(result.target_hour) <= 23
  ) {
    try {
      const hourPadded = String(result.target_hour).padStart(2, '0');
      return toUtcIso(new Date(`${result.target_date}T${hourPadded}:00:00`));
    } catch {
      return '';
    }
  }
  return '';
}

function buildAdvisoryNotices(result) {
  if (!result) return [];
  const notices = [];
  const rawWarnings = Array.isArray(result.warnings) ? result.warnings : [];
  let hasClipNotice = false;
  let hasBaselineNotice = false;

  for (const warning of rawWarnings) {
    const text = String(warning || '').trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (lower.includes('capped') || lower.includes('exceeded installed capacity')) {
      hasClipNotice = true;
      notices.push(
        `Predicted generation exceeded the plant's installed capacity (${Number(result.installed_capacity_kw).toLocaleString()} kW) and was capped at the rated limit.`
      );
      continue;
    }
    if (lower.includes('baseline model approximation')) {
      hasBaselineNotice = true;
      notices.push(
        `${result.plant_name || result.plant_id} uses a baseline solar reference scaled to its installed capacity because it is not one of the original training plants.`
      );
      continue;
    }
    notices.push(sanitizePredictionText(text));
  }

  if (result.prediction_exceeds_capacity && !hasClipNotice) {
    notices.unshift(
      `Predicted generation exceeded the plant's installed capacity (${Number(result.installed_capacity_kw).toLocaleString()} kW) and was capped at the rated limit.`
    );
  }
  if (!hasBaselineNotice && result.warnings?.some((w) => /baseline/i.test(w))) {
    notices.push('This prediction uses a baseline solar model approximation scaled to this plant’s installed capacity.');
  }
  return [...new Set(notices)];
}

export function createFuturePredictionPanel({
  plants = [],
  plantsLoading = false,
  initialPlantId = '',
  onForecastSaved,
} = {}) {
  const todayYmd = getLocalYmdDate(0);
  let plantId =
    initialPlantId && plants.some((p) => p.plant_id === initialPlantId)
      ? initialPlantId
      : plants[0]?.plant_id || '';
  let targetDate = getLocalYmdDate(1);
  let targetHour = '13';

  let loading = false;
  let result = null;
  let validationError = '';
  let apiError = null;
  let savingForecast = false;
  let savedForecast = null;
  let saveError = null;
  let abortCtrl = null;

  let hourlyLoading = false;
  let hourlyResult = null;
  let hourlyError = null;
  let hourlyAbortCtrl = null;

  const section = el('section', { className: 'fpp-panel', 'aria-label': 'Section A: Generate Future Prediction' });

  const resetInputsState = () => {
    validationError = '';
    apiError = null;
    result = null;
    savedForecast = null;
    saveError = null;
    hourlyError = null;
    hourlyResult = null;
  };

  const executePrediction = async () => {
    validationError = '';
    apiError = null;

    if (!plantId) {
      validationError = 'Select a registered solar plant before generating a prediction.';
      render();
      return;
    }
    const cleanDate = String(targetDate || '').trim();
    if (!isValidYmd(cleanDate)) {
      validationError = 'Enter a valid date in YYYY-MM-DD format.';
      render();
      return;
    }
    if (cleanDate < getLocalYmdDate(0)) {
      validationError = 'Selected date is in the past. Choose today (for a later hour) or a future date.';
      render();
      return;
    }
    const parsedHour = Number(targetHour);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      validationError = 'Select a valid local hour between 12:00 AM (00:00) and 11:00 PM (23:00).';
      render();
      return;
    }

    if (abortCtrl) abortCtrl.abort();
    const ctrl = new AbortController();
    abortCtrl = ctrl;

    loading = true;
    savedForecast = null;
    saveError = null;
    render();

    try {
      const prediction = await predictFuturePower(plantId, cleanDate, parsedHour, ctrl.signal);
      if (ctrl.signal.aborted) return;
      result = prediction;
    } catch (err) {
      if (err?.isCanceled) return;
      result = null;
      apiError = err;
    } finally {
      if (abortCtrl === ctrl) abortCtrl = null;
      loading = false;
      render();
    }
  };

  const executeHourlyProfile = async () => {
    validationError = '';
    hourlyError = null;
    if (!plantId) {
      validationError = 'Select a registered solar plant before loading a 24-hour curve.';
      render();
      return;
    }
    const cleanDate = String(targetDate || '').trim();
    if (!isValidYmd(cleanDate)) {
      validationError = 'Enter a valid date in YYYY-MM-DD format.';
      render();
      return;
    }
    if (hourlyAbortCtrl) hourlyAbortCtrl.abort();
    const ctrl = new AbortController();
    hourlyAbortCtrl = ctrl;
    hourlyLoading = true;
    render();
    try {
      const data = await predictHourlyPower(plantId, cleanDate, ctrl.signal);
      if (ctrl.signal.aborted) return;
      hourlyResult = data;
    } catch (err) {
      if (err?.isCanceled) return;
      hourlyResult = null;
      hourlyError = err;
    } finally {
      if (hourlyAbortCtrl === ctrl) hourlyAbortCtrl = null;
      hourlyLoading = false;
      render();
    }
  };

  const handleSaveForecast = async () => {
    const saveTimestampUtc = resolveForecastTimestampUtc(result);
    if (!result || !saveTimestampUtc || savingForecast || savedForecast) return;
    savingForecast = true;
    saveError = null;
    render();
    try {
      const created = await createForecast({
        plant_id: result.plant_id,
        forecast_timestamp: saveTimestampUtc,
        predicted_power_kw: Number(result.predicted_power_kw),
        source: 'ml_model',
        model_version: result.model_version || null,
      });
      savedForecast = created;
      await onForecastSaved?.(created, result);
    } catch (err) {
      saveError = err;
    } finally {
      savingForecast = false;
      render();
    }
  };

  const render = () => {
    clearEl(section);

    section.appendChild(
      el(
        'div',
        { className: 'fpp-header' },
        el(
          'div',
          null,
          el('span', { className: 'eyebrow' }, 'SECTION A · GENERATE FUTURE PREDICTION'),
          el('h2', { className: 'fpp-title' }, 'Generate Future Prediction'),
          el(
            'p',
            { className: 'fpp-subtitle' },
            'Select a registered solar plant, future date, and local hour to calculate a modelled generation preview from Open-Meteo weather forecasts.'
          )
        ),
        el(
          'div',
          { className: 'fpp-headerBadge' },
          iconEl('calendar-clock', { size: 16, style: { color: 'var(--color-accent)' } }),
          el('span', { className: 'mono' }, 'Modelled Forecast Engine')
        )
      )
    );

    if (!plantsLoading && plants.length === 0) {
      section.appendChild(
        EmptyState({
          icon: 'cpu',
          title: 'No plants available for future prediction',
          description:
            'Register a solar plant with site coordinates and installed capacity before predicting future solar generation.',
          action: el(
            'a',
            {
              href: hrefFor('/plants'),
              className: 'btn btn-primary btn-sm',
              onClick: (e) => {
                e.preventDefault();
                navigate('/plants');
              },
            },
            el('span', null, 'Register Plant')
          ),
        })
      );
      return;
    }

    const selectedPlant = plants.find((p) => p.plant_id === plantId) || null;
    const plantSelect = el(
      'select',
      {
        id: 'future-plant',
        className: 'select-field',
        value: plantId,
        disabled: loading || plantsLoading,
        onChange: (e) => {
          plantId = e.target.value;
          resetInputsState();
          render();
        },
      },
      plants.length === 0
        ? el('option', { value: '' }, 'Loading plants...')
        : plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name} (${p.installed_capacity_mw} MW)`))
    );
    plantSelect.value = plantId;

    const hourSelect = el(
      'select',
      {
        id: 'future-hour',
        className: 'select-field mono',
        value: targetHour,
        disabled: loading,
        onChange: (e) => {
          targetHour = e.target.value;
          validationError = '';
          apiError = null;
          result = null;
          savedForecast = null;
          saveError = null;
          render();
        },
      },
      ...HOUR_OPTIONS.map((opt) => el('option', { value: opt.value }, opt.label))
    );
    hourSelect.value = targetHour;

    const form = el(
      'form',
      {
        className: 'fpp-formCard',
        noValidate: true,
        onSubmit: (e) => {
          e.preventDefault();
          executePrediction();
        },
      },
      el(
        'div',
        { className: 'fpp-formFields' },
        el('div', { className: 'fpp-field' }, el('label', { for: 'future-plant', className: 'fpp-label' }, 'Solar Plant'), plantSelect),
        el(
          'div',
          { className: 'fpp-field' },
          el('label', { for: 'future-date', className: 'fpp-label' }, 'Target Date'),
          el('input', {
            id: 'future-date',
            type: 'date',
            min: todayYmd,
            className: 'input-field mono',
            value: targetDate,
            disabled: loading,
            onInput: (e) => {
              targetDate = e.target.value;
              resetInputsState();
              render();
            },
          })
        ),
        el('div', { className: 'fpp-field' }, el('label', { for: 'future-hour', className: 'fpp-label' }, 'Target Hour (Plant Local Time)'), hourSelect)
      ),
      selectedPlant
        ? el(
            'div',
            { className: 'fpp-plantHint' },
            el(
              'span',
              null,
              'Site: ',
              el('strong', null, selectedPlant.plant_name),
              ` (${Number(selectedPlant.latitude).toFixed(3)}°, ${Number(selectedPlant.longitude).toFixed(3)}°)`
            ),
            el(
              'span',
              null,
              'Rated Capacity: ',
              el('strong', null, `${(Number(selectedPlant.installed_capacity_mw) * 1000).toLocaleString()} kW`),
              ` (${selectedPlant.installed_capacity_mw} MW)`
            )
          )
        : null,
      validationError ? el('div', { className: 'fpp-validationBanner', role: 'alert' }, validationError) : null,
      el(
        'div',
        { className: 'fpp-formFooter' },
        el('span', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, 'Preview calculation only — nothing is saved to forecast history'),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el(
            'button',
            { type: 'button', className: 'btn btn-secondary btn-sm', disabled: hourlyLoading || !plantId, onClick: executeHourlyProfile },
            hourlyLoading ? iconEl('loader', { size: 13, className: 'spin' }) : iconEl('trending-up', { size: 13 }),
            el('span', null, hourlyLoading ? 'Loading 24h Curve...' : '24h Day Curve')
          ),
          el(
            'button',
            { type: 'submit', className: 'btn btn-primary', disabled: loading || !plantId },
            loading ? iconEl('loader', { size: 14, className: 'spin' }) : iconEl('zap', { size: 14 }),
            el('span', null, loading ? 'Generating Prediction...' : 'Generate Prediction')
          )
        )
      )
    );

    const resultColumn = el('div', { className: 'fpp-resultColumn' });
    if (loading) {
      resultColumn.appendChild(
        el(
          'div',
          { className: 'fpp-loadingCard', role: 'status', 'aria-live': 'polite' },
          iconEl('loader', { size: 18, className: 'spin', style: { color: 'var(--color-accent)' } }),
          el(
            'div',
            null,
            el('div', { className: 'fpp-loadingTitle' }, 'Generating future solar prediction...'),
            el('p', { className: 'fpp-loadingSub' }, `Fetching Open-Meteo hourly forecast for ${plantId} on ${targetDate} at ${formatHour12Label(targetHour)}.`)
          )
        )
      );
    } else if (apiError) {
      resultColumn.appendChild(
        ErrorState({ title: 'Could not generate future prediction', error: apiError, onRetry: executePrediction })
      );
    } else if (result) {
      const predictedKw = Number(result.predicted_power_kw ?? 0);
      const predictedMw = predictedKw / 1000;
      const capacityKw = Number(result.installed_capacity_kw ?? 0);
      const capacityMw = capacityKw / 1000;
      const saveTimestampUtc = resolveForecastTimestampUtc(result);
      const canSave = Boolean(result.plant_id && Number.isFinite(predictedKw) && predictedKw >= 0 && saveTimestampUtc);
      const explanation = buildFuturePredictionExplanation(result);
      const notices = buildAdvisoryNotices(result);

      const card = el(
        'div',
        { className: 'fpp-resultCard', 'aria-label': 'Future prediction result' },
        el(
          'div',
          { className: 'fpp-resultHeader' },
          el(
            'div',
            null,
            el('span', { className: 'eyebrow' }, `${result.plant_name || result.plant_id} (${result.plant_id})`),
            el(
              'div',
              { className: 'fpp-powerReadout' },
              el(
                'span',
                { className: 'fpp-powerKw' },
                predictedKw.toLocaleString(undefined, { maximumFractionDigits: 2 }),
                ' ',
                el('span', { className: 'fpp-powerUnit' }, 'kW')
              ),
              el('span', { className: 'fpp-powerMw' }, `(${predictedMw.toFixed(2)} MW)`)
            ),
            el(
              'div',
              { className: 'fpp-timestampRow' },
              iconEl('clock', { size: 12 }),
              el('span', null, `${formatForecastDateTime(result.forecast_timestamp_local, result.target_date, result.target_hour)} (${result.plant_timezone})`)
            )
          ),
          StatusIndicator({
            tone: savedForecast ? 'success' : 'info',
            label: savedForecast ? `Saved Forecast #${savedForecast.id}` : 'Forecast Preview — Not Saved',
          })
        )
      );

      if (canSave) {
        card.appendChild(
          el(
            'div',
            { className: `fpp-saveBar ${savedForecast ? 'fpp-saveBarConfirmed' : ''}`, 'aria-live': 'polite' },
            el(
              'div',
              { className: 'fpp-saveBarText' },
              savedForecast
                ? [
                    iconEl('check-circle', { size: 15, style: { color: 'var(--color-success)' } }),
                    el(
                      'span',
                      null,
                      el('strong', null, 'Saved to Forecast History'),
                      ` as record #${savedForecast.id} (${Number(savedForecast.predicted_power_kw).toLocaleString(undefined, { maximumFractionDigits: 2 })} kW).`
                    ),
                  ]
                : [
                    iconEl('info', { size: 14, style: { color: 'var(--color-predicted)' } }),
                    el(
                      'span',
                      null,
                      'Preview calculation complete. Click ',
                      el('strong', null, 'Save Forecast'),
                      ' to store this prediction in Saved Forecast History.'
                    ),
                  ]
            ),
            !savedForecast
              ? el(
                  'button',
                  { type: 'button', className: 'btn btn-primary btn-sm', disabled: savingForecast, onClick: handleSaveForecast },
                  savingForecast ? iconEl('loader', { size: 14, className: 'spin' }) : iconEl('check', { size: 14 }),
                  el('span', null, savingForecast ? 'Saving Forecast...' : 'Save Forecast')
                )
              : null
          )
        );
      }

      if (saveError) {
        card.appendChild(
          ErrorState({ title: 'Could not save prediction to forecast history', error: saveError, onRetry: handleSaveForecast })
        );
      }

      card.appendChild(
        el(
          'div',
          null,
          el('div', { className: 'fpp-sectionLabel' }, 'Forecast Weather Conditions'),
          el(
            'div',
            { className: 'fpp-weatherGrid' },
            el(
              'div',
              { className: 'fpp-metricCell' },
              el('div', { className: 'fpp-metricLabel' }, iconEl('thermometer', { size: 11, style: { color: 'var(--color-accent)' } }), el('span', null, 'Ambient Temp')),
              el('div', { className: 'fpp-metricVal' }, result.ambient_temperature_c ?? '—', el('span', { className: 'fpp-metricUnit' }, '°C'))
            ),
            el(
              'div',
              { className: 'fpp-metricCell' },
              el('div', { className: 'fpp-metricLabel' }, iconEl('droplets', { size: 11, style: { color: 'var(--color-predicted)' } }), el('span', null, 'Humidity')),
              el('div', { className: 'fpp-metricVal' }, result.relative_humidity_percent ?? '—', el('span', { className: 'fpp-metricUnit' }, '%'))
            ),
            el(
              'div',
              { className: 'fpp-metricCell' },
              el('div', { className: 'fpp-metricLabel' }, iconEl('sun', { size: 11, style: { color: 'var(--color-teal)' } }), el('span', null, 'Irradiation')),
              el(
                'div',
                { className: 'fpp-metricVal' },
                result.irradiation_kw_m2 !== null && result.irradiation_kw_m2 !== undefined ? Number(result.irradiation_kw_m2).toFixed(3) : '—',
                el('span', { className: 'fpp-metricUnit' }, 'kW/m²')
              )
            ),
            el(
              'div',
              { className: 'fpp-metricCell' },
              el('div', { className: 'fpp-metricLabel' }, iconEl('sun', { size: 11, style: { color: 'var(--color-accent)' } }), el('span', null, 'Shortwave Radiation')),
              el('div', { className: 'fpp-metricVal' }, result.shortwave_radiation_w_m2 ?? '—', el('span', { className: 'fpp-metricUnit' }, 'W/m²'))
            )
          )
        )
      );

      card.appendChild(
        el(
          'div',
          null,
          el('div', { className: 'fpp-sectionLabel' }, 'Prediction Details'),
          el(
            'div',
            { className: 'fpp-detailsGrid' },
            el('div', { className: 'fpp-detailPill' }, el('span', { className: 'fpp-detailLabel' }, 'Est. Module Temp'), el('span', { className: 'fpp-detailValue' }, `${result.module_temperature_c} °C`)),
            el(
              'div',
              { className: 'fpp-detailPill' },
              el('span', { className: 'fpp-detailLabel' }, iconEl('gauge', { size: 11, style: { marginRight: '4px', verticalAlign: 'middle' } }), 'Capacity Factor'),
              el('span', { className: 'fpp-detailValue' }, result.capacity_factor !== null && result.capacity_factor !== undefined ? `${(Number(result.capacity_factor) * 100).toFixed(1)}%` : '—')
            ),
            el('div', { className: 'fpp-detailPill' }, el('span', { className: 'fpp-detailLabel' }, 'Installed Capacity'), el('span', { className: 'fpp-detailValue' }, `${capacityKw.toLocaleString()} kW (${capacityMw.toFixed(2)} MW)`)),
            el('div', { className: 'fpp-detailPill' }, el('span', { className: 'fpp-detailLabel' }, 'Prediction Engine'), el('span', { className: 'fpp-detailValue' }, formatModelDisplayLabel(result.model_version)))
          )
        )
      );

      if (explanation) {
        card.appendChild(
          el(
            'div',
            { className: 'fpp-explanationCard', 'aria-label': 'Why This Prediction?' },
            el('div', { className: 'fpp-explanationHeader' }, iconEl('sparkles', { size: 14, style: { color: 'var(--color-accent)' } }), el('h3', { className: 'fpp-explanationTitle' }, explanation.title)),
            el('ul', { className: 'fpp-explanationList' }, ...explanation.factors.map((f) => el('li', { className: 'fpp-explanationItem' }, f.detail))),
            el('p', { className: 'fpp-explanationSummary' }, el('strong', null, 'Overall: '), explanation.summary)
          )
        );
      }

      if (notices.length > 0) {
        card.appendChild(
          el(
            'div',
            { className: 'fpp-advisoryList', role: 'status', 'aria-live': 'polite' },
            ...notices.map((n) => el('div', { className: 'fpp-advisoryBanner' }, iconEl('info', { size: 14, style: { marginTop: '2px' } }), el('span', null, n)))
          )
        );
      }

      if (result.scaling_note) {
        card.appendChild(el('p', { className: 'fpp-scalingNote' }, `${sanitizePredictionText(result.scaling_note)} (UTC forecast: ${result.forecast_timestamp_utc})`));
      }

      resultColumn.appendChild(card);
    } else {
      resultColumn.appendChild(
        el(
          'div',
          { className: 'fpp-emptyCard', 'aria-label': 'Future prediction empty state' },
          iconEl('sparkles', { size: 18, style: { color: 'var(--color-accent)' } }),
          el(
            'div',
            null,
            el('div', { className: 'fpp-emptyTitle' }, 'No future prediction generated yet'),
            el(
              'p',
              { className: 'fpp-emptyText' },
              'Choose a plant, future date, and hour on the left, then click ',
              el('strong', null, 'Generate Prediction'),
              ' (or ',
              el('strong', null, '24h Day Curve'),
              ' for a full 24-hour preview) from Open-Meteo hourly weather.'
            )
          )
        )
      );
    }

    section.appendChild(el('div', { className: 'fpp-layout' }, form, resultColumn));

    // Optional 24-hour Hourly Profile Strip (when requested via "24h Day Curve")
    if (hourlyError) {
      section.appendChild(ErrorState({ title: 'Could not load 24-hour profile', error: hourlyError, onRetry: executeHourlyProfile }));
    } else if (hourlyResult) {
      const slots = Array.isArray(hourlyResult.hourly_predictions) ? hourlyResult.hourly_predictions : [];
      const chartData = slots.map((s) => ({
        label: `${String(s.hour).padStart(2, '0')}:00`,
        predicted_power_kw: s.predicted_power_kw,
      }));
      const curveMount = el('div', { style: { width: '100%', height: '210px' } });
      if (slots.some((s) => s.predicted_power_kw !== null)) {
        renderComposedChart(curveMount, chartData, {
          height: 195,
          xKey: 'label',
          series: [
            { key: 'predicted_power_kw', name: 'Hourly Forecast (kW)', type: 'area', color: '#38bdf8', strokeWidth: 2, unit: 'kW' },
          ],
        });
      }

      section.appendChild(
        el(
          'div',
          { className: 'tejas-daily-curve-panel' },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
            el(
              'div',
              null,
              el('div', { className: 'eyebrow' }, `24-HOUR PROFILE · ${hourlyResult.date} (${hourlyResult.timezone})`),
              el(
                'div',
                { style: { fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginTop: '3px' } },
                hourlyResult.peak_power_kw !== null && hourlyResult.peak_power_kw !== undefined
                  ? `Peak: ${Number(hourlyResult.peak_power_kw).toLocaleString()} kW at ${formatHour12Label(hourlyResult.peak_hour)}`
                  : 'No valid hourly predictions available'
              )
            ),
            el(
              'div',
              { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
              StatusIndicator({
                tone: hourlyResult.status === 'complete' ? 'success' : hourlyResult.status === 'partial' ? 'warning' : 'danger',
                label: `${hourlyResult.valid_hours_count}/24 valid hours`,
              }),
              el(
                'button',
                { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => { hourlyResult = null; render(); } },
                iconEl('x', { size: 13 }),
                el('span', null, 'Close')
              )
            )
          ),
          hourlyResult.warning ? el('div', { className: 'fpp-advisoryBanner' }, iconEl('alert-triangle', { size: 14 }), el('span', null, hourlyResult.warning)) : null,
          slots.some((s) => s.predicted_power_kw !== null) ? curveMount : null,
          el(
            'div',
            { className: 'tejas-daily-slots-grid' },
            ...slots.map((slot) => {
              const missing = slot.status === 'missing_weather_data';
              const isSelected = String(slot.hour) === String(targetHour);
              return el(
                'button',
                {
                  type: 'button',
                  className: `tejas-hour-slot ${isSelected ? 'tejas-hour-slot-active' : ''} ${missing ? 'tejas-hour-slot-missing' : ''}`,
                  onClick: () => {
                    targetHour = String(slot.hour);
                    executePrediction();
                  },
                },
                el('span', { className: 'mono', style: { fontSize: '10.5px', color: 'var(--text-muted)' } }, `${String(slot.hour).padStart(2, '0')}:00`),
                el(
                  'strong',
                  { className: 'mono', style: { fontSize: '12px', color: missing ? 'var(--text-muted)' : 'var(--color-predicted)' } },
                  missing ? 'Weather N/A' : `${Number(slot.predicted_power_kw).toLocaleString()} kW`
                )
              );
            })
          )
        )
      );
    }
  };

  render();

  return {
    element: section,
    updatePlants: (newPlants, newLoading) => {
      plants = newPlants || [];
      plantsLoading = Boolean(newLoading);
      if (!plantId || !plants.some((p) => p.plant_id === plantId)) {
        plantId = initialPlantId && plants.some((p) => p.plant_id === initialPlantId) ? initialPlantId : plants[0]?.plant_id || '';
      }
      render();
    },
    destroy: () => {
      if (abortCtrl) abortCtrl.abort();
      if (hourlyAbortCtrl) hourlyAbortCtrl.abort();
    },
  };
}
