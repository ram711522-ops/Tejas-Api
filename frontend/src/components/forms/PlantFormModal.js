
import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { createPlant, updatePlant } from '../../api/plantsApi.js';
import { createLocationPicker } from './LocationPicker.js';

const PLANT_TYPE_PRESETS = [
  'grid_tied',
  'utility_scale',
  'rooftop',
  'hybrid',
  'off_grid',
];

function buildInitialValues(plant) {
  if (!plant) {
    return {
      plant_name: '',
      plant_type: 'grid_tied',
      installed_capacity_mw: '',
      latitude: '',
      longitude: '',
      tilt: '',
      azimuth: '',
    };
  }

  return {
    plant_name: plant.plant_name || '',
    plant_type: plant.plant_type || 'grid_tied',
    installed_capacity_mw:
      plant.installed_capacity_mw !== undefined &&
      plant.installed_capacity_mw !== null
        ? String(plant.installed_capacity_mw)
        : '',
    latitude:
      plant.latitude !== undefined && plant.latitude !== null
        ? String(plant.latitude)
        : '',
    longitude:
      plant.longitude !== undefined && plant.longitude !== null
        ? String(plant.longitude)
        : '',
    tilt:
      plant.tilt !== undefined && plant.tilt !== null
        ? String(plant.tilt)
        : '',
    azimuth:
      plant.azimuth !== undefined && plant.azimuth !== null
        ? String(plant.azimuth)
        : '',
  };
}

export function mountPlantFormModal(
  container,
  { open, initialPlant = null, onClose, onSaved }
) {
  clearEl(container);

  if (!open) return () => {};

  const isEdit = Boolean(initialPlant);
  let values = buildInitialValues(initialPlant);

  let locationMeta = {
    address: initialPlant?.formatted_address || '',
    placeName: initialPlant?.plant_name || '',
  };

  let fieldErrors = {};
  let submitError = '';
  let submitting = false;
  let pickerCtrl = null;

  const backdrop = el('div', {
    className: 'pfm-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'plant-form-title',
    onClick: (e) => {
      if (e.target === backdrop && !submitting) {
        onClose?.();
      }
    },
  });

  const validate = () => {
    const errors = {};

    const pname = values.plant_name.trim();
    const ptype = values.plant_type.trim();

    if (!pname) {
      errors.plant_name = 'Plant name is required.';
    } else if (pname.length > 100) {
      errors.plant_name = 'Plant name must be at most 100 characters.';
    }

    if (!ptype) {
      errors.plant_type = 'Plant type is required.';
    } else if (ptype.length > 50) {
      errors.plant_type = 'Plant type must be at most 50 characters.';
    }

    const cap = Number(values.installed_capacity_mw);

    if (
      values.installed_capacity_mw === '' ||
      !Number.isFinite(cap) ||
      cap <= 0
    ) {
      errors.installed_capacity_mw =
        'Capacity must be a number greater than 0 MW.';
    }

    const lat = Number(values.latitude);

    if (
      values.latitude === '' ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90
    ) {
      errors.latitude = 'Latitude must be between -90 and 90.';
    }

    const lon = Number(values.longitude);

    if (
      values.longitude === '' ||
      !Number.isFinite(lon) ||
      lon < -180 ||
      lon > 180
    ) {
      errors.longitude = 'Longitude must be between -180 and 180.';
    }

    if (values.tilt !== '') {
      const tilt = Number(values.tilt);

      if (!Number.isFinite(tilt) || tilt < 0 || tilt > 90) {
        errors.tilt = 'Tilt must be between 0° and 90°.';
      }
    }

    if (values.azimuth !== '') {
      const azimuth = Number(values.azimuth);

      if (
        !Number.isFinite(azimuth) ||
        azimuth < 0 ||
        azimuth > 360
      ) {
        errors.azimuth = 'Azimuth must be between 0° and 360°.';
      }
    }

    return errors;
  };

  const renderModal = () => {
    if (pickerCtrl) {
      pickerCtrl.destroy?.();
      pickerCtrl = null;
    }

    clearEl(backdrop);

    const modal = el('div', {
      className: 'surface-card pfm-modal',
    });

    // Modal header
    modal.appendChild(
      el(
        'div',
        { className: 'pfm-header' },

        el(
          'div',
          null,

          el(
            'h2',
            {
              id: 'plant-form-title',
              className: 'pfm-title',
            },
            isEdit
              ? `Edit Plant — ${initialPlant.plant_id}`
              : 'Register Solar Plant'
          ),

          el(
            'p',
            { className: 'pfm-subtitle' },
            isEdit
              ? 'Update plant parameters. Plant ID is permanent and cannot be modified.'
              : 'Add a new solar plant to MySQL for weather, prediction, and alert monitoring.'
          )
        ),

        el(
          'button',
          {
            type: 'button',
            className: 'pfm-closeBtn',
            onClick: () => !submitting && onClose?.(),
            disabled: submitting,
            'aria-label': 'Close modal',
          },
          iconEl('x', { size: 16 })
        )
      )
    );

    const setField = (name, val) => {
      values[name] = val;

      if (fieldErrors[name]) {
        delete fieldErrors[name];
      }

      if (submitError) {
        submitError = '';
      }
    };

    // Main form
    const form = el('form', {
      className: 'pfm-form',
      noValidate: true,

      onSubmit: async (e) => {
        e.preventDefault();

        const errs = validate();

        if (Object.keys(errs).length > 0) {
          fieldErrors = errs;
          renderModal();
          return;
        }

        submitting = true;
        submitError = '';
        fieldErrors = {};

        renderModal();

        try {
          const payload = {
            plant_name: values.plant_name.trim(),
            plant_type: values.plant_type.trim(),
            installed_capacity_mw: Number(
              values.installed_capacity_mw
            ),
            latitude: Number(values.latitude),
            longitude: Number(values.longitude),
            tilt:
              values.tilt === ''
                ? null
                : Number(values.tilt),
            azimuth:
              values.azimuth === ''
                ? null
                : Number(values.azimuth),
          };

          const saved = isEdit
            ? await updatePlant(initialPlant.plant_id, payload)
            : await createPlant(payload);

          onSaved?.(
            saved,
            isEdit ? 'updated' : 'created'
          );
        } catch (err) {
          if (
            err?.fieldErrors &&
            Object.keys(err.fieldErrors).length > 0
          ) {
            fieldErrors = err.fieldErrors;
          }

          submitError =
            err?.message || 'Could not save plant.';

          submitting = false;
          renderModal();
        }
      },
    });

    // Plant Name input
    const pnameInput = el('input', {
      id: 'plant-name-input',
      type: 'text',
      className: `input-field ${
        fieldErrors.plant_name ? 'pfm-inputError' : ''
      }`,
      placeholder: 'e.g. Anantapur Solar Park',
      value: values.plant_name,
      disabled: submitting,
      maxlength: 100,
      required: true,
      onInput: (e) =>
        setField('plant_name', e.target.value),
    });

    // Plant Type input
    const ptypeInput = el('input', {
      id: 'plant-type-input',
      type: 'text',
      list: 'tejas-plant-types',
      className: `input-field ${
        fieldErrors.plant_type ? 'pfm-inputError' : ''
      }`,
      placeholder: 'e.g. grid_tied',
      value: values.plant_type,
      disabled: submitting,
      maxlength: 50,
      required: true,
      onInput: (e) =>
        setField('plant_type', e.target.value),
    });

    const datalist = el(
      'datalist',
      { id: 'tejas-plant-types' },
      ...PLANT_TYPE_PRESETS.map((p) =>
        el('option', { value: p })
      )
    );

    // Installed Capacity input
    const capInput = el('input', {
      id: 'plant-capacity-input',
      type: 'number',
      step: 'any',
      min: '0.001',
      className: `input-field mono ${
        fieldErrors.installed_capacity_mw
          ? 'pfm-inputError'
          : ''
      }`,
      placeholder: 'e.g. 5.0',
      value: values.installed_capacity_mw,
      disabled: submitting,
      required: true,
      onInput: (e) =>
        setField('installed_capacity_mw', e.target.value),
    });

    // 1. Plant Name
    form.appendChild(
      el(
        'div',
        { className: 'pfm-field' },

        el(
          'label',
          {
            for: 'plant-name-input',
            className: 'pfm-label',
          },
          'Plant Name',
          el('span', { className: 'pfm-req' }, '*')
        ),

        pnameInput,

        fieldErrors.plant_name
          ? el(
              'span',
              { className: 'pfm-fieldError' },
              fieldErrors.plant_name
            )
          : null
      )
    );

    // 2. Plant Type
    form.appendChild(
      el(
        'div',
        { className: 'pfm-field' },

        el(
          'label',
          {
            for: 'plant-type-input',
            className: 'pfm-label',
          },
          'Plant Type',
          el('span', { className: 'pfm-req' }, '*')
        ),

        ptypeInput,
        datalist,

        el(
          'span',
          { className: 'pfm-hint' },
          'Plant ID will be generated automatically after registration.'
        ),

        fieldErrors.plant_type
          ? el(
              'span',
              { className: 'pfm-fieldError' },
              fieldErrors.plant_type
            )
          : null
      )
    );

    // 3. Installed Capacity
    form.appendChild(
      el(
        'div',
        { className: 'pfm-field' },

        el(
          'label',
          {
            for: 'plant-capacity-input',
            className: 'pfm-label',
          },
          'Installed Capacity (MW)',
          el('span', { className: 'pfm-req' }, '*')
        ),

        capInput,

        fieldErrors.installed_capacity_mw
          ? el(
              'span',
              { className: 'pfm-fieldError' },
              fieldErrors.installed_capacity_mw
            )
          : null
      )
    );

    // 4. Location picker
    pickerCtrl = createLocationPicker({
      latitude: values.latitude,
      longitude: values.longitude,
      address: locationMeta.address,
      placeName: locationMeta.placeName,
      latitudeError: fieldErrors.latitude,
      longitudeError: fieldErrors.longitude,
      disabled: submitting,

      onLocationChange: ({
        latitude,
        longitude,
        address,
        placeName,
      }) => {
        values.latitude =
          latitude === '' || latitude === null
            ? ''
            : String(latitude);

        values.longitude =
          longitude === '' || longitude === null
            ? ''
            : String(longitude);

        locationMeta = {
          address: address || '',
          placeName: placeName || '',
        };

        delete fieldErrors.latitude;
        delete fieldErrors.longitude;
      },

      onManualCoordinateChange: (field, val) =>
        setField(field, val),

      onUsePlaceAsName: (name) => {
        const clean = name.slice(0, 100);

        setField('plant_name', clean);
        pnameInput.value = clean;
      },
    });

    form.appendChild(pickerCtrl.element);

    // 5. Panel Tilt and Azimuth
    form.appendChild(
      el(
        'div',
        { className: 'pfm-row2' },

        el(
          'div',
          { className: 'pfm-field' },

          el(
            'label',
            {
              for: 'plant-tilt-input',
              className: 'pfm-label',
            },
            'Panel Tilt (°) ',
            el(
              'span',
              { className: 'pfm-hint' },
              '(optional, 0–90)'
            )
          ),

          el('input', {
            id: 'plant-tilt-input',
            type: 'number',
            step: 'any',
            min: '0',
            max: '90',
            className: `input-field mono ${
              fieldErrors.tilt ? 'pfm-inputError' : ''
            }`,
            placeholder: 'e.g. 15',
            value: values.tilt,
            disabled: submitting,
            onInput: (e) =>
              setField('tilt', e.target.value),
          }),

          fieldErrors.tilt
            ? el(
                'span',
                { className: 'pfm-fieldError' },
                fieldErrors.tilt
              )
            : null
        ),

        el(
          'div',
          { className: 'pfm-field' },

          el(
            'label',
            {
              for: 'plant-azimuth-input',
              className: 'pfm-label',
            },
            'Panel Azimuth (°) ',
            el(
              'span',
              { className: 'pfm-hint' },
              '(optional, 0–360)'
            )
          ),

          el('input', {
            id: 'plant-azimuth-input',
            type: 'number',
            step: 'any',
            min: '0',
            max: '360',
            className: `input-field mono ${
              fieldErrors.azimuth ? 'pfm-inputError' : ''
            }`,
            placeholder: 'e.g. 180',
            value: values.azimuth,
            disabled: submitting,
            onInput: (e) =>
              setField('azimuth', e.target.value),
          }),

          fieldErrors.azimuth
            ? el(
                'span',
                { className: 'pfm-fieldError' },
                fieldErrors.azimuth
              )
            : null
        )
      )
    );

    // Submission error
    if (submitError) {
      form.appendChild(
        el(
          'div',
          {
            className: 'pfm-formErrorBanner',
            role: 'alert',
          },
          submitError
        )
      );
    }

    // Form buttons
    form.appendChild(
      el(
        'div',
        { className: 'pfm-actions' },

        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary',
            onClick: () => onClose?.(),
            disabled: submitting,
          },
          'Cancel'
        ),

        el(
          'button',
          {
            type: 'submit',
            className: 'btn btn-primary',
            disabled: submitting,
          },

          submitting
            ? iconEl('loader', {
                size: 15,
                className: 'spin',
              })
            : null,

          el(
            'span',
            null,
            submitting
              ? 'Saving...'
              : isEdit
                ? 'Save Changes'
                : 'Register Plant'
          )
        )
      )
    );

    modal.appendChild(form);
    backdrop.appendChild(modal);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !submitting) {
      onClose?.();
    }
  };

  window.addEventListener('keydown', onKeyDown);

  renderModal();
  container.appendChild(backdrop);

  return () => {
    window.removeEventListener('keydown', onKeyDown);

    if (pickerCtrl) {
      pickerCtrl.destroy?.();
    }

    clearEl(container);
  };
}
