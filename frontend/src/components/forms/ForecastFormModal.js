import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { createForecast, updateForecast } from '../../api/forecastsApi.js';
import { toUtcIso } from '../../utils/date.js';

function toLocalDateTimeInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function mountForecastFormModal(
  container,
  { open, mode = 'create', initialForecast = null, plants = [], defaultPlantId = '', onClose, onSuccess }
) {
  clearEl(container);
  if (!open) return () => {};

  const isEdit = mode === 'edit' && Boolean(initialForecast);
  let plantId = initialForecast?.plant_id || defaultPlantId || plants[0]?.plant_id || '';
  let forecastTimeLocal = toLocalDateTimeInput(initialForecast?.forecast_timestamp);
  let predictedPowerKw =
    initialForecast?.predicted_power_kw !== undefined ? String(initialForecast.predicted_power_kw) : '';
  let source = initialForecast?.source || 'manual';
  let modelVersion = initialForecast?.model_version || '';
  let error = '';
  let submitting = false;

  const backdrop = el('div', {
    className: 'om-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': isEdit ? 'Edit Forecast' : 'Create Forecast',
    onClick: (e) => {
      if (e.target === backdrop && !submitting) onClose?.();
    },
  });

  const render = () => {
    clearEl(backdrop);

    const plantSelect = el(
      'select',
      {
        id: 'fc-plant',
        className: 'select-field',
        disabled: isEdit || submitting,
        value: plantId,
        onChange: (e) => { plantId = e.target.value; },
      },
      ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name}`))
    );
    plantSelect.value = plantId;

    const sourceSelect = el(
      'select',
      {
        id: 'fc-source',
        className: 'select-field',
        disabled: submitting,
        value: source,
        onChange: (e) => { source = e.target.value; },
      },
      el('option', { value: 'manual' }, 'manual'),
      el('option', { value: 'ml_model' }, 'ml_model'),
      el('option', { value: 'external' }, 'external')
    );
    sourceSelect.value = source;

    const modal = el(
      'div',
      { className: 'surface-card om-modal' },
      el(
        'div',
        { className: 'om-header' },
        el(
          'div',
          null,
          el('h2', { className: 'om-title' }, isEdit ? `Edit Forecast #${initialForecast.id}` : 'Add Forecast Record'),
          el(
            'p',
            { className: 'om-subtitle' },
            'Timestamps are automatically converted to UTC before saving to MySQL'
          )
        ),
        el(
          'button',
          { type: 'button', className: 'om-closeBtn', disabled: submitting, 'aria-label': 'Close modal', onClick: onClose },
          iconEl('x', { size: 15 })
        )
      ),
      el(
        'form',
        {
          className: 'om-form',
          noValidate: true,
          onSubmit: async (e) => {
            e.preventDefault();
            error = '';
            const kw = Number(predictedPowerKw);
            if (!plantId) { error = 'Select a plant.'; render(); return; }
            if (!forecastTimeLocal) { error = 'Forecast timestamp is required.'; render(); return; }
            if (!Number.isFinite(kw) || kw < 0) { error = 'Predicted power (kW) must be >= 0.'; render(); return; }

            let utcIso;
            try {
              utcIso = toUtcIso(forecastTimeLocal);
            } catch {
              error = 'Invalid forecast date/time.';
              render();
              return;
            }

            submitting = true;
            render();
            try {
              const saved = isEdit
                ? await updateForecast(initialForecast.id, {
                    forecast_timestamp: utcIso,
                    predicted_power_kw: kw,
                    source,
                    model_version: modelVersion.trim() || null,
                  })
                : await createForecast({
                    plant_id: plantId,
                    forecast_timestamp: utcIso,
                    predicted_power_kw: kw,
                    source,
                    model_version: modelVersion.trim() || null,
                  });
              await onSuccess?.(saved, isEdit ? 'edit' : 'create');
              onClose?.();
            } catch (err) {
              error = err?.message || 'Failed to save forecast.';
              submitting = false;
              render();
            }
          },
        },
        error ? el('div', { className: 'om-formErrorBanner', role: 'alert' }, error) : null,
        el(
          'div',
          { className: 'om-row2' },
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'fc-plant', className: 'om-label' }, 'Solar Plant', el('span', { className: 'om-req' }, '*')),
            plantSelect
          ),
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'fc-source', className: 'om-label' }, 'Source', el('span', { className: 'om-req' }, '*')),
            sourceSelect
          )
        ),
        el(
          'div',
          { className: 'om-row2' },
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'fc-ts', className: 'om-label' }, 'Forecast Timestamp', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'fc-ts',
              type: 'datetime-local',
              className: 'input-field mono',
              value: forecastTimeLocal,
              disabled: submitting,
              onInput: (e) => { forecastTimeLocal = e.target.value; },
            })
          ),
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'fc-kw', className: 'om-label' }, 'Predicted Power (kW)', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'fc-kw',
              type: 'number',
              step: '0.01',
              min: '0',
              className: 'input-field mono',
              placeholder: 'e.g. 2250.5',
              value: predictedPowerKw,
              disabled: submitting,
              onInput: (e) => { predictedPowerKw = e.target.value; },
            })
          )
        ),
        el(
          'div',
          { className: 'om-field' },
          el('label', { for: 'fc-ver', className: 'om-label' }, 'Model Version (optional)'),
          el('input', {
            id: 'fc-ver',
            type: 'text',
            className: 'input-field mono',
            placeholder: 'e.g. v1.0_manual',
            value: modelVersion,
            disabled: submitting,
            onInput: (e) => { modelVersion = e.target.value; },
          })
        ),
        el(
          'div',
          { className: 'om-actions' },
          el('button', { type: 'button', className: 'btn btn-secondary', onClick: onClose, disabled: submitting }, 'Cancel'),
          el(
            'button',
            { type: 'submit', className: 'btn btn-primary', disabled: submitting },
            submitting ? iconEl('loader', { size: 14, className: 'spin' }) : null,
            el('span', null, isEdit ? 'Save Changes' : 'Save Forecast')
          )
        )
      )
    );

    backdrop.appendChild(modal);
  };

  render();
  container.appendChild(backdrop);
  return () => clearEl(container);
}
