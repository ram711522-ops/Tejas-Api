import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { createAlert, updateAlert } from '../../api/alertsApi.js';

export function mountAlertFormModal(
  container,
  { open, mode = 'create', initialAlert = null, plants = [], defaultPlantId = '', onClose, onSuccess }
) {
  clearEl(container);
  if (!open) return () => {};

  const isEdit = mode === 'edit' && Boolean(initialAlert);
  let plantId = initialAlert?.plant_id || defaultPlantId || plants[0]?.plant_id || '';
  let predictedPowerKw = initialAlert?.predicted_power_kw !== undefined ? String(initialAlert.predicted_power_kw) : '';
  let actualPowerKw = initialAlert?.actual_power_kw !== undefined ? String(initialAlert.actual_power_kw) : '';
  let severity = initialAlert?.severity || 'medium';
  let status = initialAlert?.status || 'open';
  let message = initialAlert?.message || '';
  let error = '';
  let submitting = false;

  const backdrop = el('div', {
    className: 'om-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': isEdit ? 'Edit Alert' : 'Create Alert',
    onClick: (e) => {
      if (e.target === backdrop && !submitting) onClose?.();
    },
  });

  const render = () => {
    clearEl(backdrop);

    const plantSelect = el(
      'select',
      {
        id: 'al-plant',
        className: 'select-field',
        disabled: isEdit || submitting,
        value: plantId,
        onChange: (e) => { plantId = e.target.value; },
      },
      ...plants.map((p) => el('option', { value: p.plant_id }, `${p.plant_id} — ${p.plant_name}`))
    );
    plantSelect.value = plantId;

    const sevSelect = el(
      'select',
      { id: 'al-sev', className: 'select-field', disabled: submitting, value: severity, onChange: (e) => { severity = e.target.value; } },
      el('option', { value: 'low' }, 'low'),
      el('option', { value: 'medium' }, 'medium'),
      el('option', { value: 'high' }, 'high')
    );
    sevSelect.value = severity;

    const statSelect = el(
      'select',
      { id: 'al-status', className: 'select-field', disabled: submitting, value: status, onChange: (e) => { status = e.target.value; } },
      el('option', { value: 'open' }, 'open'),
      el('option', { value: 'acknowledged' }, 'acknowledged'),
      el('option', { value: 'resolved' }, 'resolved')
    );
    statSelect.value = status;

    const modal = el(
      'div',
      { className: 'surface-card om-modal' },
      el(
        'div',
        { className: 'om-header' },
        el(
          'div',
          null,
          el('h2', { className: 'om-title' }, isEdit ? `Edit Alert #${initialAlert.id}` : 'Create Operational Alert'),
          el(
            'p',
            { className: 'om-subtitle' },
            isEdit ? 'Modify severity, lifecycle status, or operator message' : 'Log a manual operational or deviation alert in MySQL'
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
            if (!message.trim()) { error = 'Alert message is required.'; render(); return; }
            if (!isEdit) {
              if (!plantId) { error = 'Select a plant.'; render(); return; }
              const pred = Number(predictedPowerKw);
              const act = Number(actualPowerKw);
              if (!Number.isFinite(pred) || pred < 0 || !Number.isFinite(act) || act < 0) {
                error = 'Predicted and actual power must be valid numbers >= 0.';
                render();
                return;
              }
            }
            submitting = true;
            render();
            try {
              let saved;
              if (isEdit) {
                saved = await updateAlert(initialAlert.id, { severity, status, message: message.trim() });
              } else {
                const pred = Number(predictedPowerKw);
                const act = Number(actualPowerKw);
                const residual = Number((act - pred).toFixed(2));
                const devPct = pred > 0 ? Number(((Math.abs(residual) / pred) * 100).toFixed(2)) : null;
                saved = await createAlert({
                  plant_id: plantId,
                  predicted_power_kw: pred,
                  actual_power_kw: act,
                  residual_kw: residual,
                  deviation_percent: devPct,
                  severity,
                  status,
                  message: message.trim(),
                });
              }
              await onSuccess?.(saved, isEdit ? 'edit' : 'create');
              onClose?.();
            } catch (err) {
              error = err?.message || 'Failed to save alert.';
              submitting = false;
              render();
            }
          },
        },
        error ? el('div', { className: 'om-formErrorBanner', role: 'alert' }, error) : null,
        !isEdit
          ? [
              el(
                'div',
                { className: 'om-field' },
                el('label', { for: 'al-plant', className: 'om-label' }, 'Solar Plant', el('span', { className: 'om-req' }, '*')),
                plantSelect
              ),
              el(
                'div',
                { className: 'om-row2' },
                el(
                  'div',
                  { className: 'om-field' },
                  el('label', { for: 'al-pred', className: 'om-label' }, 'Predicted Power (kW)', el('span', { className: 'om-req' }, '*')),
                  el('input', {
                    id: 'al-pred',
                    type: 'number',
                    step: '0.01',
                    min: '0',
                    className: 'input-field mono',
                    value: predictedPowerKw,
                    disabled: submitting,
                    onInput: (e) => { predictedPowerKw = e.target.value; },
                  })
                ),
                el(
                  'div',
                  { className: 'om-field' },
                  el('label', { for: 'al-act', className: 'om-label' }, 'Actual Power (kW)', el('span', { className: 'om-req' }, '*')),
                  el('input', {
                    id: 'al-act',
                    type: 'number',
                    step: '0.01',
                    min: '0',
                    className: 'input-field mono',
                    value: actualPowerKw,
                    disabled: submitting,
                    onInput: (e) => { actualPowerKw = e.target.value; },
                  })
                )
              ),
            ]
          : null,
        el(
          'div',
          { className: 'om-row2' },
          el('div', { className: 'om-field' }, el('label', { for: 'al-sev', className: 'om-label' }, 'Severity'), sevSelect),
          el('div', { className: 'om-field' }, el('label', { for: 'al-status', className: 'om-label' }, 'Status'), statSelect)
        ),
        el(
          'div',
          { className: 'om-field' },
          el('label', { for: 'al-msg', className: 'om-label' }, 'Operator Message', el('span', { className: 'om-req' }, '*')),
          el('input', {
            id: 'al-msg',
            className: 'input-field',
            placeholder: 'e.g. Inverter string output dropped below threshold',
            value: message,
            disabled: submitting,
            onInput: (e) => { message = e.target.value; },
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
            el('span', null, isEdit ? 'Save Changes' : 'Create Alert')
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
