import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { createReading, updateReading } from '../../api/readingsApi.js';
import { toUtcIso } from '../../utils/date.js';

function toLocalDateTimeInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function mountReadingFormModal(
  container,
  { open, mode = 'create', initialReading = null, plants = [], defaultPlantId = '', onClose, onSuccess }
) {
  clearEl(container);
  if (!open) return () => {};

  const isEdit = mode === 'edit' && Boolean(initialReading);
  let plantId = initialReading?.plant_id || defaultPlantId || plants[0]?.plant_id || '';
  let timestampLocal = toLocalDateTimeInput(initialReading?.timestamp);
  let actualPowerKw = initialReading?.actual_power_kw !== undefined ? String(initialReading.actual_power_kw) : '';
  let irradiation = initialReading?.irradiation !== undefined ? String(initialReading.irradiation) : '';
  let ambientTemp = initialReading?.ambient_temperature !== undefined ? String(initialReading.ambient_temperature) : '';
  let moduleTemp = initialReading?.module_temperature !== undefined ? String(initialReading.module_temperature) : '';
  let source = initialReading?.source || 'scada';
  let error = '';
  let submitting = false;

  const backdrop = el('div', {
    className: 'om-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': isEdit ? 'Edit Actual Reading' : 'Log Actual Reading',
    onClick: (e) => {
      if (e.target === backdrop && !submitting) onClose?.();
    },
  });

  const render = () => {
    clearEl(backdrop);

    const plantSelect = el(
      'select',
      {
        id: 'rd-plant',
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
        id: 'rd-source',
        className: 'select-field',
        disabled: submitting,
        value: source,
        onChange: (e) => { source = e.target.value; },
      },
      el('option', { value: 'scada' }, 'scada'),
      el('option', { value: 'inverter' }, 'inverter'),
      el('option', { value: 'meter' }, 'meter'),
      el('option', { value: 'historical_dataset' }, 'historical_dataset'),
      el('option', { value: 'manual' }, 'manual')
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
          el('h2', { className: 'om-title' }, isEdit ? `Edit Reading #${initialReading.id}` : 'Log Actual Plant Reading'),
          el(
            'p',
            { className: 'om-subtitle' },
            'Record measured inverter/meter power (kW) and weather telemetry; verified against saved forecasts automatically.'
          )
        ),
        el('button', { type: 'button', className: 'om-closeBtn', disabled: submitting, 'aria-label': 'Close modal', onClick: onClose }, iconEl('x', { size: 15 }))
      ),
      el(
        'form',
        {
          className: 'om-form',
          noValidate: true,
          onSubmit: async (e) => {
            e.preventDefault();
            error = '';
            const power = Number(actualPowerKw);
            const irr = Number(irradiation);
            const amb = Number(ambientTemp);
            const mod = Number(moduleTemp);

            if (!plantId) { error = 'Select a plant.'; render(); return; }
            if (!timestampLocal) { error = 'Timestamp is required.'; render(); return; }
            if (!Number.isFinite(power) || power < 0) { error = 'Actual power (kW) must be >= 0.'; render(); return; }
            if (!Number.isFinite(irr) || irr < 0) { error = 'Irradiation (kW/m²) must be >= 0.'; render(); return; }
            if (!Number.isFinite(amb) || !Number.isFinite(mod)) {
              error = 'Ambient and module temperatures must be valid numbers.';
              render();
              return;
            }

            let utcIso;
            try {
              utcIso = toUtcIso(timestampLocal);
            } catch {
              error = 'Invalid date/time.';
              render();
              return;
            }

            submitting = true;
            render();
            try {
              const saved = isEdit
                ? await updateReading(initialReading.id, {
                    timestamp: utcIso,
                    actual_power_kw: power,
                    irradiation: irr,
                    ambient_temperature: amb,
                    module_temperature: mod,
                    source,
                  })
                : await createReading({
                    plant_id: plantId,
                    timestamp: utcIso,
                    actual_power_kw: power,
                    irradiation: irr,
                    ambient_temperature: amb,
                    module_temperature: mod,
                    source,
                  });
              await onSuccess?.(saved, isEdit ? 'edit' : 'create');
              onClose?.();
            } catch (err) {
              error = err?.message || 'Failed to save reading.';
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
            el('label', { for: 'rd-plant', className: 'om-label' }, 'Solar Plant', el('span', { className: 'om-req' }, '*')),
            plantSelect
          ),
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'rd-source', className: 'om-label' }, 'Source', el('span', { className: 'om-req' }, '*')),
            sourceSelect
          )
        ),
        el(
          'div',
          { className: 'om-row2' },
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'rd-ts', className: 'om-label' }, 'Reading Timestamp', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'rd-ts',
              type: 'datetime-local',
              className: 'input-field mono',
              value: timestampLocal,
              disabled: submitting,
              onInput: (e) => { timestampLocal = e.target.value; },
            })
          ),
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'rd-kw', className: 'om-label' }, 'Actual Power (kW)', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'rd-kw',
              type: 'number',
              step: '0.01',
              min: '0',
              className: 'input-field mono',
              placeholder: 'e.g. 2150.0',
              value: actualPowerKw,
              disabled: submitting,
              onInput: (e) => { actualPowerKw = e.target.value; },
            }),
            el('span', { className: 'tejas-field-help' }, 'Measured AC output generated by the plant.')
          )
        ),
        el(
          'div',
          { className: 'om-row2' },
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'rd-irr', className: 'om-label' }, 'Irradiation (kW/m²)', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'rd-irr',
              type: 'number',
              step: '0.001',
              min: '0',
              className: 'input-field mono',
              placeholder: 'e.g. 0.72',
              value: irradiation,
              disabled: submitting,
              onInput: (e) => { irradiation = e.target.value; },
            }),
            el('span', { className: 'tejas-field-help' }, 'Typical peak sunlight is 0.7–1.0 kW/m²; night is 0.')
          ),
          el(
            'div',
            { className: 'om-field' },
            el('label', { for: 'rd-amb', className: 'om-label' }, 'Ambient Temp (°C)', el('span', { className: 'om-req' }, '*')),
            el('input', {
              id: 'rd-amb',
              type: 'number',
              step: '0.1',
              className: 'input-field mono',
              placeholder: 'e.g. 31.5',
              value: ambientTemp,
              disabled: submitting,
              onInput: (e) => { ambientTemp = e.target.value; },
            })
          )
        ),
        el(
          'div',
          { className: 'om-field' },
          el('label', { for: 'rd-mod', className: 'om-label' }, 'Module Temp (°C)', el('span', { className: 'om-req' }, '*')),
          el('input', {
            id: 'rd-mod',
            type: 'number',
            step: '0.1',
            className: 'input-field mono',
            placeholder: 'e.g. 42.0',
            value: moduleTemp,
            disabled: submitting,
            onInput: (e) => { moduleTemp = e.target.value; },
          }),
          el('span', { className: 'tejas-field-help' }, 'Solar panel surface temperature (often 10–25°C warmer than ambient in bright sun).')
        ),
        el(
          'div',
          { className: 'om-actions' },
          el('button', { type: 'button', className: 'btn btn-secondary', onClick: onClose, disabled: submitting }, 'Cancel'),
          el(
            'button',
            { type: 'submit', className: 'btn btn-primary', disabled: submitting },
            submitting ? iconEl('loader', { size: 14, className: 'spin' }) : null,
            el('span', null, isEdit ? 'Save Changes' : 'Save Reading')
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
