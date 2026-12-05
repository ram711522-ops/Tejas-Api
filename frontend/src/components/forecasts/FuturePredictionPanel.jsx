import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck,
  CalendarClock,
  Clock,
  CloudSun,
  Cpu,
  Droplets,
  Gauge,
  Info,
  Lightbulb,
  Loader2,
  Sparkles,
  Sun,
  Thermometer,
  Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { createForecast } from '../../api/forecastsApi';
import { predictFuturePower } from '../../api/predictionsApi';
import {
  formatForecastDateTime,
  formatHour12Label,
  getLocalYmdDate,
  toUtcIso,
} from '../../utils/date';
import { formatModelDisplayLabel, sanitizePredictionText } from '../../utils/modelDisplay';
import { buildFuturePredictionExplanation } from '../../utils/predictionExplanation';
import { StatusIndicator } from '../data-display/StatusIndicator';
import { EmptyState } from '../feedback/EmptyState';
import { ErrorState } from '../feedback/ErrorState';
import { FieldHelp, InfoTooltip } from '../help';
import styles from './FuturePredictionPanel.module.css';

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
        `Predicted generation exceeded the plant's installed capacity (${Number(
          result.installed_capacity_kw
        ).toLocaleString()} kW) and was capped at the rated limit.`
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
      `Predicted generation exceeded the plant's installed capacity (${Number(
        result.installed_capacity_kw
      ).toLocaleString()} kW) and was capped at the rated limit.`
    );
  }

  // Fallback friendly note if warnings explicitly flag baseline without standard wording
  if (!hasBaselineNotice && result.warnings?.some((w) => /baseline/i.test(w))) {
    notices.push(
      'This prediction uses a baseline solar model approximation scaled to this plant’s installed capacity.'
    );
  }

  return [...new Set(notices)];
}

export function FuturePredictionPanel({
  plants = [],
  plantsLoading = false,
  initialPlantId = '',
  onForecastSaved,
}) {
  const todayYmd = getLocalYmdDate(0);
  const defaultTomorrowYmd = getLocalYmdDate(1);

  const [plantId, setPlantId] = useState('');
  const [targetDate, setTargetDate] = useState(defaultTomorrowYmd);
  const [targetHour, setTargetHour] = useState('13');

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [validationError, setValidationError] = useState('');
  const [apiError, setApiError] = useState(null);

  const [savingForecast, setSavingForecast] = useState(false);
  const [savedForecast, setSavedForecast] = useState(null);
  const [saveError, setSaveError] = useState(null);

  const abortRef = useRef(null);

  useEffect(() => {
    setPlantId((prev) => {
      if (prev && plants.some((p) => p.plant_id === prev)) return prev;
      if (initialPlantId && plants.some((p) => p.plant_id === initialPlantId)) {
        return initialPlantId;
      }
      return plants[0]?.plant_id || '';
    });
  }, [plants, initialPlantId]);

  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const selectedPlant = useMemo(
    () => plants.find((p) => p.plant_id === plantId) || null,
    [plants, plantId]
  );

  const advisoryNotices = useMemo(() => buildAdvisoryNotices(result), [result]);
  const explanation = useMemo(() => buildFuturePredictionExplanation(result), [result]);

  const executePrediction = async () => {
    setValidationError('');
    setApiError(null);

    if (!plantId) {
      setValidationError('Select a registered solar plant before generating a prediction.');
      return;
    }

    const cleanDate = String(targetDate || '').trim();
    if (!isValidYmd(cleanDate)) {
      setValidationError('Enter a valid date in YYYY-MM-DD format.');
      return;
    }

    if (cleanDate < getLocalYmdDate(0)) {
      setValidationError(
        'Selected date is in the past. Choose today (for a later hour) or a future date.'
      );
      return;
    }

    const parsedHour = Number(targetHour);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      setValidationError('Select a valid local hour between 12:00 AM (00:00) and 11:00 PM (23:00).');
      return;
    }

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setSavedForecast(null);
    setSaveError(null);
    try {
      const prediction = await predictFuturePower(
        plantId,
        cleanDate,
        parsedHour,
        controller.signal
      );
      setResult(prediction);
    } catch (err) {
      if (err?.isCanceled) return;
      setResult(null);
      setApiError(err);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    executePrediction();
  };

  const saveTimestampUtc = useMemo(() => resolveForecastTimestampUtc(result), [result]);
  const canSaveForecast = Boolean(
    result &&
      result.plant_id &&
      Number.isFinite(Number(result.predicted_power_kw)) &&
      Number(result.predicted_power_kw) >= 0 &&
      saveTimestampUtc
  );

  const handleSaveForecast = async () => {
    if (!canSaveForecast || savingForecast || savedForecast) return;
    setSavingForecast(true);
    setSaveError(null);
    try {
      const created = await createForecast({
        plant_id: result.plant_id,
        forecast_timestamp: saveTimestampUtc,
        predicted_power_kw: Number(result.predicted_power_kw),
        source: 'ml_model',
        model_version: result.model_version || null,
      });
      setSavedForecast(created);
      await onForecastSaved?.(created, result);
    } catch (err) {
      setSaveError(err);
    } finally {
      setSavingForecast(false);
    }
  };

  const resetPredictionInputsState = () => {
    setValidationError('');
    setApiError(null);
    setResult(null);
    setSavedForecast(null);
    setSaveError(null);
  };

  const predictedKw = Number(result?.predicted_power_kw ?? 0);
  const predictedMw = predictedKw / 1000;
  const capacityKw = Number(result?.installed_capacity_kw ?? 0);
  const capacityMw = capacityKw / 1000;

  return (
    <section className={styles.panel} aria-label="Section A: Generate Future Prediction">
      <div className={styles.header}>
        <div>
          <span className="eyebrow">SECTION A · GENERATE FUTURE PREDICTION</span>
          <h2 className={styles.title}>Generate Future Prediction</h2>
          <p className={styles.subtitle}>
            Select a registered solar plant, future date, and local hour to calculate a modelled
            generation preview from Open-Meteo weather forecasts.
          </p>
        </div>
        <div className={styles.headerBadge}>
          <CalendarClock size={16} style={{ color: 'var(--color-accent)' }} />
          <span className="mono">Modelled Forecast Engine</span>
        </div>
      </div>

      {!plantsLoading && plants.length === 0 ? (
        <EmptyState
          icon={Cpu}
          title="No plants available for future prediction"
          description="Register a solar plant with site coordinates and installed capacity before predicting future solar generation."
          action={
            <Link to="/plants" className="btn btn-primary btn-sm">
              <span>Register Plant</span>
            </Link>
          }
        />
      ) : (
        <div className={styles.layout}>
          <form className={styles.formCard} onSubmit={handleSubmit} noValidate>
            <div className={styles.formFields}>
              <div className={styles.field}>
                <label htmlFor="future-plant" className={styles.label}>
                  Solar Plant
                </label>
                <select
                  id="future-plant"
                  className="select-field"
                  value={plantId}
                  disabled={loading || plantsLoading}
                  onChange={(e) => {
                    setPlantId(e.target.value);
                    resetPredictionInputsState();
                  }}
                >
                  {plants.length === 0 ? <option value="">Loading plants...</option> : null}
                  {plants.map((plant) => (
                    <option key={plant.plant_id} value={plant.plant_id}>
                      {plant.plant_id} — {plant.plant_name} ({plant.installed_capacity_mw} MW)
                    </option>
                  ))}
                </select>
                <FieldHelp
                  required
                  description="Choose the solar plant whose location and size will be used for this forecast."
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="future-date" className={styles.label}>
                  Target Date
                </label>
                <input
                  id="future-date"
                  type="date"
                  min={todayYmd}
                  className="input-field mono"
                  value={targetDate}
                  disabled={loading}
                  onChange={(e) => {
                    setTargetDate(e.target.value);
                    resetPredictionInputsState();
                  }}
                />
                <FieldHelp
                  required
                  description="Choose today (for an upcoming hour) or a future date in the weather forecast horizon."
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="future-hour" className={styles.label}>
                  Target Hour (Plant Local Time)
                </label>
                <select
                  id="future-hour"
                  className="select-field mono"
                  value={targetHour}
                  disabled={loading}
                  onChange={(e) => {
                    setTargetHour(e.target.value);
                    resetPredictionInputsState();
                  }}
                >
                  {HOUR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <FieldHelp
                  required
                  description="Hour of the day at the plant site (midday sunny hours normally give the highest estimates; night hours give 0 kW)."
                />
              </div>
            </div>

            {selectedPlant ? (
              <div className={styles.plantHint}>
                <span>
                  Site: <strong>{selectedPlant.plant_name}</strong> ({Number(selectedPlant.latitude).toFixed(3)}°,{' '}
                  {Number(selectedPlant.longitude).toFixed(3)}°)
                </span>
                <span>
                  Rated Capacity:{' '}
                  <strong>
                    {(Number(selectedPlant.installed_capacity_mw) * 1000).toLocaleString()} kW
                  </strong>{' '}
                  ({selectedPlant.installed_capacity_mw} MW)
                </span>
              </div>
            ) : null}

            {validationError ? (
              <div className={styles.validationBanner} role="alert">
                {validationError}
              </div>
            ) : null}

            <div className={styles.formFooter}>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Preview calculation only — nothing is saved to forecast history
              </span>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading || !plantId}
              >
                {loading ? <Loader2 size={14} className="spin" /> : <Zap size={14} />}
                <span>{loading ? 'Generating Prediction...' : 'Generate Prediction'}</span>
              </button>
            </div>
          </form>

          <div className={styles.resultColumn}>
            {loading ? (
              <div className={styles.loadingCard} role="status" aria-live="polite">
                <Loader2 size={18} className="spin" style={{ color: 'var(--color-accent)' }} />
                <div>
                  <div className={styles.loadingTitle}>Generating future solar prediction...</div>
                  <p className={styles.loadingSub}>
                    Fetching Open-Meteo hourly forecast for {plantId} on {targetDate} at{' '}
                    {formatHour12Label(targetHour)}.
                  </p>
                </div>
              </div>
            ) : apiError ? (
              <ErrorState
                title="Could not generate future prediction"
                error={apiError}
                onRetry={executePrediction}
              />
            ) : result ? (
              <div className={styles.resultCard} aria-label="Future prediction result">
                <div className={styles.resultHeader}>
                  <div>
                    <span className="eyebrow">
                      {result.plant_name || result.plant_id} ({result.plant_id}) · ESTIMATED FORECAST (NOT ACTUAL GENERATION)
                    </span>
                    <div className={styles.powerReadout}>
                      <span className={styles.powerKw}>
                        {predictedKw.toLocaleString(undefined, { maximumFractionDigits: 2 })}{' '}
                        <span className={styles.powerUnit}>kW</span>
                      </span>
                      <span className={styles.powerMw}>({predictedMw.toFixed(2)} MW)</span>
                    </div>
                    <div className={styles.timestampRow}>
                      <Clock size={12} />
                      <span>
                        {formatForecastDateTime(
                          result.forecast_timestamp_local,
                          result.target_date,
                          result.target_hour
                        )}{' '}
                        ({result.plant_timezone})
                      </span>
                    </div>
                  </div>
                  <StatusIndicator
                    tone={savedForecast ? 'success' : 'info'}
                    label={
                      savedForecast
                        ? `Saved Forecast #${savedForecast.id}`
                        : 'Forecast Preview — Not Saved'
                    }
                  />
                </div>

                {canSaveForecast ? (
                  <div
                    className={`${styles.saveBar} ${savedForecast ? styles.saveBarConfirmed : ''}`}
                    aria-live="polite"
                  >
                    <div className={styles.saveBarText}>
                      {savedForecast ? (
                        <>
                          <BookmarkCheck
                            size={15}
                            style={{ color: 'var(--color-success)', flexShrink: 0 }}
                          />
                          <span>
                            <strong>Saved to Forecast History</strong> as record #{savedForecast.id}{' '}
                            (
                            {Number(savedForecast.predicted_power_kw).toLocaleString(undefined, {
                              maximumFractionDigits: 2,
                            })}{' '}
                            kW).
                          </span>
                        </>
                      ) : (
                        <>
                          <Info
                            size={14}
                            style={{ color: 'var(--color-predicted)', flexShrink: 0 }}
                          />
                          <span>
                            Preview calculation complete. Click <strong>Save Forecast</strong> to
                            store this prediction in Saved Forecast History.
                          </span>
                        </>
                      )}
                    </div>
                    {!savedForecast ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleSaveForecast}
                        disabled={savingForecast}
                      >
                        {savingForecast ? (
                          <Loader2 size={14} className="spin" />
                        ) : (
                          <BookmarkCheck size={14} />
                        )}
                        <span>{savingForecast ? 'Saving Forecast...' : 'Save Forecast'}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {saveError ? (
                  <ErrorState
                    title="Could not save prediction to forecast history"
                    error={saveError}
                    onRetry={handleSaveForecast}
                  />
                ) : null}

                {/* Weather Information */}
                <div>
                  <div className={styles.sectionLabel}>Forecast Weather Conditions</div>
                  <div className={styles.weatherGrid}>
                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>
                        <Thermometer size={11} style={{ color: 'var(--color-accent)' }} />
                        <span>Ambient Temp</span>
                      </div>
                      <div className={styles.metricVal}>
                        {result.ambient_temperature_c ?? '—'}
                        <span className={styles.metricUnit}>°C</span>
                      </div>
                    </div>

                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>
                        <Droplets size={11} style={{ color: 'var(--color-predicted)' }} />
                        <span>Humidity</span>
                      </div>
                      <div className={styles.metricVal}>
                        {result.relative_humidity_percent !== null &&
                        result.relative_humidity_percent !== undefined
                          ? result.relative_humidity_percent
                          : '—'}
                        <span className={styles.metricUnit}>%</span>
                      </div>
                    </div>

                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>
                        <CloudSun size={11} style={{ color: 'var(--color-teal)' }} />
                        <span>Irradiation</span>
                      </div>
                      <div className={styles.metricVal}>
                        {result.irradiation_kw_m2 !== null && result.irradiation_kw_m2 !== undefined
                          ? Number(result.irradiation_kw_m2).toFixed(3)
                          : '—'}
                        <span className={styles.metricUnit}>kW/m²</span>
                      </div>
                    </div>

                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>
                        <Sun size={11} style={{ color: 'var(--color-accent)' }} />
                        <span>Shortwave Radiation</span>
                      </div>
                      <div className={styles.metricVal}>
                        {result.shortwave_radiation_w_m2 ?? '—'}
                        <span className={styles.metricUnit}>W/m²</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Prediction Details */}
                <div>
                  <div className={styles.sectionLabel}>Prediction Details</div>
                  <div className={styles.detailsGrid}>
                    <div className={styles.detailPill}>
                      <span className={styles.detailLabel}>Est. Module Temp</span>
                      <span className={styles.detailValue}>{result.module_temperature_c} °C</span>
                    </div>
                    <div className={styles.detailPill}>
                      <span className={styles.detailLabel}>
                        <Gauge size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                        Capacity Factor
                      </span>
                      <span className={styles.detailValue}>
                        {result.capacity_factor !== null && result.capacity_factor !== undefined
                          ? `${(Number(result.capacity_factor) * 100).toFixed(1)}%`
                          : '—'}
                      </span>
                      <InfoTooltip
                        label="What does this mean?"
                        title="Expected Capacity Share"
                        summary="Percentage of the plant's maximum rated size expected to be produced at this hour based on forecast sunlight and weather."
                      />
                    </div>
                    <div className={styles.detailPill}>
                      <span className={styles.detailLabel}>Installed Capacity</span>
                      <span className={styles.detailValue}>
                        {capacityKw.toLocaleString()} kW ({capacityMw.toFixed(2)} MW)
                      </span>
                    </div>
                    <div className={styles.detailPill}>
                      <span className={styles.detailLabel}>Prediction Engine</span>
                      <span className={styles.detailValue}>
                        {formatModelDisplayLabel(result.model_version)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Why This Prediction? */}
                {explanation ? (
                  <div className={styles.explanationCard} aria-label="Why This Prediction?">
                    <div className={styles.explanationHeader}>
                      <Lightbulb
                        size={14}
                        style={{ color: 'var(--color-accent)', flexShrink: 0 }}
                      />
                      <h3 className={styles.explanationTitle}>{explanation.title}</h3>
                    </div>
                    <ul className={styles.explanationList}>
                      {explanation.factors.map((factor) => (
                        <li
                          key={factor.key || factor.label}
                          className={styles.explanationItem}
                        >
                          {factor.detail}
                        </li>
                      ))}
                    </ul>
                    <p className={styles.explanationSummary}>
                      <strong>Overall:</strong> {explanation.summary}
                    </p>
                  </div>
                ) : null}

                {/* Informational / Advisory Warnings */}
                {advisoryNotices.length > 0 ? (
                  <div className={styles.advisoryList} role="status" aria-live="polite">
                    {advisoryNotices.map((notice) => (
                      <div key={notice} className={styles.advisoryBanner}>
                        <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>{notice}</span>
                      </div>
                    ))}
                  </div>
                ) : null}

                {result.scaling_note ? (
                  <p className={styles.scalingNote}>
                    {sanitizePredictionText(result.scaling_note)} (UTC forecast:{' '}
                    {result.forecast_timestamp_utc})
                  </p>
                ) : null}
              </div>
            ) : (
              <div className={styles.emptyCard} aria-label="Future prediction empty state">
                <Sparkles size={18} style={{ color: 'var(--color-accent)' }} />
                <div>
                  <div className={styles.emptyTitle}>No future prediction generated yet</div>
                  <p className={styles.emptyText}>
                    Choose a plant, future date, and hour on the left, then click{' '}
                    <strong>Generate Prediction</strong> to forecast solar output from Open-Meteo
                    hourly weather.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
