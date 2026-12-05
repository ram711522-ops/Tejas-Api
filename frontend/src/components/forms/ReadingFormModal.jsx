import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { createReading, updateReading } from '../../api/readingsApi';
import { formatTimestamp, toUtcIso } from '../../utils/date';
import { FieldHelp, FormSection, StepGuide } from '../help';
import styles from './ObservatoryModal.module.css';

const SOURCE_OPTIONS = [
  { value: 'scada', label: 'scada — Automated SCADA monitoring' },
  { value: 'inverter', label: 'inverter — Direct solar inverter reading' },
  { value: 'meter', label: 'meter — Utility export meter' },
  { value: 'historical_dataset', label: 'historical_dataset — Imported historical log' },
  { value: 'manual', label: 'manual — Manual field inspection' },
];

function toLocalDateTimeInput(isoString) {
  const date = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function ReadingFormModal({
  open,
  mode = 'create',
  initialReading = null,
  plants = [],
  defaultPlantId = '',
  onClose,
  onSuccess,
}) {
  const [plantId, setPlantId] = useState('');
  const [timestampLocal, setTimestampLocal] = useState('');
  const [ambientTemp, setAmbientTemp] = useState('');
  const [moduleTemp, setModuleTemp] = useState('');
  const [irradiation, setIrradiation] = useState('');
  const [actualPower, setActualPower] = useState('');
  const [source, setSource] = useState('scada');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    if (mode === 'edit' && initialReading) {
      setPlantId(initialReading.plant_id || '');
      setTimestampLocal(toLocalDateTimeInput(initialReading.timestamp));
      setAmbientTemp(
        initialReading.ambient_temperature !== undefined &&
          initialReading.ambient_temperature !== null
          ? String(initialReading.ambient_temperature)
          : ''
      );
      setModuleTemp(
        initialReading.module_temperature !== undefined &&
          initialReading.module_temperature !== null
          ? String(initialReading.module_temperature)
          : ''
      );
      setIrradiation(
        initialReading.irradiation !== undefined && initialReading.irradiation !== null
          ? String(initialReading.irradiation)
          : ''
      );
      setActualPower(
        initialReading.actual_power_kw !== undefined && initialReading.actual_power_kw !== null
          ? String(initialReading.actual_power_kw)
          : ''
      );
      setSource(initialReading.source || 'scada');
    } else {
      setPlantId(defaultPlantId || plants[0]?.plant_id || '');
      setTimestampLocal(toLocalDateTimeInput(new Date().toISOString()));
      // Never invent default sensor measurements in create mode
      setAmbientTemp('');
      setModuleTemp('');
      setIrradiation('');
      setActualPower('');
      setSource('scada');
    }
  }, [open, mode, initialReading, plants, defaultPlantId]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !submitting) onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  const selectedPlant = useMemo(
    () => plants.find((p) => p.plant_id === plantId) || null,
    [plants, plantId]
  );

  const ratedCapacityKw = useMemo(() => {
    const mw = Number(selectedPlant?.installed_capacity_mw);
    return Number.isFinite(mw) && mw > 0 ? mw * 1000 : null;
  }, [selectedPlant]);

  const sanityWarnings = useMemo(() => {
    const warnings = [];
    const pwr = actualPower !== '' ? Number(actualPower) : NaN;
    const irr = irradiation !== '' ? Number(irradiation) : NaN;
    const amb = ambientTemp !== '' ? Number(ambientTemp) : NaN;
    const mod = moduleTemp !== '' ? Number(moduleTemp) : NaN;

    if (Number.isFinite(pwr) && ratedCapacityKw !== null && pwr > ratedCapacityKw) {
      warnings.push(
        `Entered power (${pwr.toLocaleString()} kW) is higher than ${
          selectedPlant?.plant_name || plantId
        }'s rated capacity (${ratedCapacityKw.toLocaleString()} kW). Double-check your units (kW), or continue if this peak reading is genuine.`
      );
    }
    if (Number.isFinite(irr) && irr > 0.25 && Number.isFinite(pwr) && pwr === 0) {
      warnings.push(
        `Sunlight is present (${irr.toFixed(2)} kW/m²) while actual power is 0 kW. Verify if inverters are offline or curtailed.`
      );
    }
    if (Number.isFinite(amb) && Number.isFinite(mod) && mod < amb - 5) {
      warnings.push(
        `Module temperature (${mod.toFixed(1)} °C) is more than 5 °C cooler than surrounding air (${amb.toFixed(1)} °C). Check sensor values.`
      );
    }
    return warnings;
  }, [actualPower, irradiation, ambientTemp, moduleTemp, ratedCapacityKw, selectedPlant, plantId]);

  const activeStep = useMemo(() => {
    if (!plantId || !timestampLocal) return 1;
    if (actualPower === '') return 2;
    if (irradiation === '' || ambientTemp === '' || moduleTemp === '') return 3;
    return 4;
  }, [plantId, timestampLocal, actualPower, irradiation, ambientTemp, moduleTemp]);

  if (!open) return null;

  const parseRequiredFinite = (raw, label) => {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) {
      return { error: `${label} is required.` };
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      return { error: `${label} must be a valid finite number.` };
    }
    return { value: num };
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (mode === 'create' && !String(plantId || '').trim()) {
      setErrorMsg('Please select a solar plant in Step 1.');
      return;
    }

    if (!timestampLocal) {
      setErrorMsg('Reading timestamp is required.');
      return;
    }

    let utcIso;
    try {
      utcIso = toUtcIso(new Date(timestampLocal));
    } catch {
      setErrorMsg('Provide a valid reading date and time.');
      return;
    }

    const powerParsed = parseRequiredFinite(actualPower, 'Actual power (kW)');
    if (powerParsed.error) {
      setErrorMsg(powerParsed.error);
      return;
    }
    if (powerParsed.value < 0) {
      setErrorMsg('Actual power must be >= 0 kW.');
      return;
    }

    const irrParsed = parseRequiredFinite(irradiation, 'Irradiation (kW/m²)');
    if (irrParsed.error) {
      setErrorMsg(irrParsed.error);
      return;
    }
    if (irrParsed.value < 0) {
      setErrorMsg('Irradiation must be >= 0 kW/m².');
      return;
    }

    const ambParsed = parseRequiredFinite(ambientTemp, 'Ambient temperature (°C)');
    if (ambParsed.error) {
      setErrorMsg(ambParsed.error);
      return;
    }

    const modParsed = parseRequiredFinite(moduleTemp, 'Module temperature (°C)');
    if (modParsed.error) {
      setErrorMsg(modParsed.error);
      return;
    }

    const payloadFields = {
      timestamp: utcIso,
      ambient_temperature: ambParsed.value,
      module_temperature: modParsed.value,
      irradiation: irrParsed.value,
      actual_power_kw: powerParsed.value,
      source,
    };

    setSubmitting(true);
    try {
      let saved;
      if (mode === 'edit' && initialReading) {
        saved = await updateReading(initialReading.id, payloadFields);
      } else {
        saved = await createReading({ plant_id: plantId.trim(), ...payloadFields });
      }
      onSuccess?.(saved, mode);
      onClose?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Unable to save actual reading. Check values and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  let reviewTimestampLabel = '—';
  if (timestampLocal) {
    try {
      reviewTimestampLabel = formatTimestamp(toUtcIso(new Date(timestampLocal)));
    } catch {
      reviewTimestampLabel = 'Invalid date/time';
    }
  }

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="reading-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose?.();
      }}
    >
      <div className={styles.modal}>
        <div className={styles.header}>
          <div>
            <h2 id="reading-modal-title" className={styles.title}>
              {mode === 'edit' ? `Edit Reading #${initialReading?.id}` : 'Record Actual Generation Reading'}
            </h2>
            <p className={styles.subtitle}>
              Follow the 5 guided steps to log real electricity generated and site weather conditions.
            </p>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            disabled={submitting}
            aria-label="Close reading modal"
          >
            <X size={16} />
          </button>
        </div>

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          <StepGuide
            label="Actual reading steps"
            currentStep={activeStep}
            steps={[
              { title: '1. Select Plant', description: 'Pick site & time' },
              { title: '2. Actual Power', description: 'Enter kW output' },
              { title: '3. Weather Sensors', description: 'Sun & temperatures' },
              { title: '4. Review Values', description: 'Check units & notes' },
              { title: '5. Save Reading', description: 'Log & check forecast' },
            ]}
          />

          {errorMsg ? (
            <div className={styles.formErrorBanner} role="alert">
              {errorMsg}
            </div>
          ) : null}

          <FormSection
            step="Step 1"
            title="Select the Solar Plant & Measurement Time"
            ariaLabel="Reading plant and time selection"
            description="Choose which plant produced this electricity and when the meter/inverter recorded it."
          >
            <div className={styles.row2}>
              <div className={styles.field}>
                <label htmlFor="rd-plant" className={styles.label}>
                  Solar Plant<span className={styles.req}>*</span>
                </label>
                {mode === 'edit' ? (
                  <input id="rd-plant" className="input-field mono" value={plantId} disabled />
                ) : (
                  <select
                    id="rd-plant"
                    className="select-field"
                    value={plantId}
                    onChange={(e) => setPlantId(e.target.value)}
                  >
                    {plants.map((p) => (
                      <option key={p.plant_id} value={p.plant_id}>
                        {p.plant_id} — {p.plant_name}
                      </option>
                    ))}
                  </select>
                )}
                <FieldHelp
                  required
                  description={
                    ratedCapacityKw !== null
                      ? `Rated plant capacity: ${ratedCapacityKw.toLocaleString()} kW (${selectedPlant?.installed_capacity_mw} MW).`
                      : 'Select the solar site for this reading.'
                  }
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="rd-ts" className={styles.label}>
                  Reading Date &amp; Time<span className={styles.req}>*</span>
                </label>
                <input
                  id="rd-ts"
                  type="datetime-local"
                  className="input-field mono"
                  value={timestampLocal}
                  onChange={(e) => setTimestampLocal(e.target.value)}
                />
                <FieldHelp
                  required
                  description="Local date and time when this reading was measured."
                />
              </div>
            </div>
          </FormSection>

          <FormSection
            step="Step 2"
            title="Enter the Actual Measurement"
            ariaLabel="Power generation measurement"
            description="Enter real electricity produced (never use forecast estimates as actual measurements)."
          >
            <div className={styles.field}>
              <label htmlFor="rd-power" className={styles.label}>
                Actual Power (kW)<span className={styles.req}>*</span>
              </label>
              <input
                id="rd-power"
                type="number"
                step="0.1"
                min="0"
                className="input-field tabular-nums"
                placeholder="e.g. 2190.4"
                value={actualPower}
                onChange={(e) => setActualPower(e.target.value)}
              />
              <FieldHelp
                required
                unit="kW (Kilowatts)"
                description="Enter the electrical power currently being generated by your solar plant. You can find this value in your inverter or plant monitoring system."
                example={
                  ratedCapacityKw !== null
                    ? `0 at night up to ${ratedCapacityKw.toLocaleString()} kW at full sun`
                    : '2190.4'
                }
              />
            </div>
          </FormSection>

          <FormSection
            step="Step 3"
            title="Enter Available Environmental Measurements & Source"
            ariaLabel="Environmental and source inputs"
            description="Sunlight and temperature values explain how weather affected the power output above."
          >
            <div className={styles.row2}>
              <div className={styles.field}>
                <label htmlFor="rd-irr" className={styles.label}>
                  Irradiation (kW/m²)<span className={styles.req}>*</span>
                </label>
                <input
                  id="rd-irr"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 0.72"
                  className="input-field mono"
                  value={irradiation}
                  onChange={(e) => setIrradiation(e.target.value)}
                />
                <FieldHelp
                  required
                  unit="kW/m² (Solar sunlight intensity)"
                  description="Enter the amount of solar energy reaching the panel area."
                  example="0.72 (bright sun ~0.8–1.0, cloudy ~0.2, night 0)"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="rd-source" className={styles.label}>
                  Measurement Source<span className={styles.req}>*</span>
                </label>
                <select
                  id="rd-source"
                  className="select-field"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  {SOURCE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <FieldHelp
                  required
                  description="Choose which device or system supplied this reading."
                />
              </div>
            </div>

            <div className={styles.row2}>
              <div className={styles.field}>
                <label htmlFor="rd-amb" className={styles.label}>
                  Ambient Temp (°C)<span className={styles.req}>*</span>
                </label>
                <input
                  id="rd-amb"
                  type="number"
                  step="0.1"
                  placeholder="e.g. 28.5"
                  className="input-field mono"
                  value={ambientTemp}
                  onChange={(e) => setAmbientTemp(e.target.value)}
                />
                <FieldHelp
                  required
                  unit="°C (Celsius)"
                  description="Enter the surrounding air temperature at the plant site."
                  example="28.5"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="rd-mod" className={styles.label}>
                  Module Temp (°C)<span className={styles.req}>*</span>
                </label>
                <input
                  id="rd-mod"
                  type="number"
                  step="0.1"
                  placeholder="e.g. 41.2"
                  className="input-field mono"
                  value={moduleTemp}
                  onChange={(e) => setModuleTemp(e.target.value)}
                />
                <FieldHelp
                  required
                  unit="°C (Celsius)"
                  description="Enter the temperature of the solar panel module surface."
                  example="41.2 (panels run warmer than air in sunlight)"
                />
              </div>
            </div>
          </FormSection>

          <FormSection
            step="Step 4"
            title="Review Entered Values, Units & Warnings"
            ariaLabel="Review entered reading values"
            description="Confirm your numbers look right before saving."
          >
            <div
              aria-label="Reading review summary"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '8px',
                fontSize: '12px',
              }}
            >
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Plant:</span>{' '}
                <strong>{selectedPlant ? `${selectedPlant.plant_name} (${plantId})` : plantId || '—'}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>When:</span>{' '}
                <strong>{reviewTimestampLabel}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Actual Power:</span>{' '}
                <strong>{actualPower !== '' ? `${actualPower} kW` : 'Not entered'}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Irradiation:</span>{' '}
                <strong>{irradiation !== '' ? `${irradiation} kW/m²` : 'Not entered'}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Air / Panel Temp:</span>{' '}
                <strong>
                  {ambientTemp !== '' ? `${ambientTemp}°C` : '—'} /{' '}
                  {moduleTemp !== '' ? `${moduleTemp}°C` : '—'}
                </strong>
              </div>
            </div>

            {sanityWarnings.length > 0 ? (
              <div
                role="status"
                aria-label="Measurement sanity warnings"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-warning-border)',
                  background: 'var(--color-warning-bg)',
                  color: 'var(--text-primary)',
                  fontSize: '12px',
                }}
              >
                {sanityWarnings.map((warning) => (
                  <div key={warning} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                    <AlertTriangle
                      size={15}
                      style={{ color: 'var(--color-warning)', flexShrink: 0, marginTop: '2px' }}
                    />
                    <span>{warning}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </FormSection>

          <div className={styles.actions}>
            <span style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginRight: 'auto' }}>
              Step 5: Saving logs this reading and checks it against any saved forecast.
            </span>
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? <Loader2 size={14} className="spin" /> : null}
              <span>{mode === 'edit' ? 'Save Reading' : 'Save Reading'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
