const PLANT_ID_REGEX = /^[A-Za-z0-9_-]+$/;
const FORECAST_SOURCES = new Set(['ml_model', 'external', 'manual']);
const TZ_REGEX = /(Z|[+-]\d{2}:\d{2})$/i;

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label} response: expected object.`);
  }
  return value;
}

function assertArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${label} response: expected array.`);
  }
  return value;
}

function extractArrayPayload(value, label) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value.value)) return value.value;
    if (Array.isArray(value.items)) return value.items;
    if (Array.isArray(value.results)) return value.results;
    if (Array.isArray(value.data)) return value.data;
  }
  return assertArray(value, label);
}

function assertFiniteNumber(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number.`);
  }
  return value;
}

function ensureTimezoneTimestamp(value, field) {
  const str = String(value || '').trim();
  if (!str || !TZ_REGEX.test(str) || Number.isNaN(new Date(str).getTime())) {
    throw new Error(`${field} must be an ISO-8601 datetime with timezone (e.g. ...Z or +05:30).`);
  }
  return str;
}

export function sanitizePlantCreate(payload) {
  const plant_name = String(payload.plant_name || '').trim();
  const plant_type = String(payload.plant_type || '').trim();

  if (!plant_name || plant_name.length > 100) {
    throw new Error('plant_name must be 1–100 characters.');
  }

  if (!plant_type || plant_type.length > 50) {
    throw new Error('plant_type must be 1–50 characters.');
  }

  const latitude = assertFiniteNumber(Number(payload.latitude), 'latitude');
  const longitude = assertFiniteNumber(Number(payload.longitude), 'longitude');
  const installed_capacity_mw = assertFiniteNumber(
    Number(payload.installed_capacity_mw),
    'installed_capacity_mw'
  );

  if (latitude < -90 || latitude > 90) {
    throw new Error('latitude must be between -90 and 90.');
  }

  if (longitude < -180 || longitude > 180) {
    throw new Error('longitude must be between -180 and 180.');
  }

  if (installed_capacity_mw <= 0) {
    throw new Error('installed_capacity_mw must be greater than 0.');
  }

  const out = {
    plant_name,
    plant_type,
    latitude,
    longitude,
    installed_capacity_mw,
    tilt: payload.tilt !== undefined && payload.tilt !== null && payload.tilt !== ''
      ? assertFiniteNumber(Number(payload.tilt), 'tilt')
      : null,
    azimuth: payload.azimuth !== undefined && payload.azimuth !== null && payload.azimuth !== ''
      ? assertFiniteNumber(Number(payload.azimuth), 'azimuth')
      : null,
  };

  if (out.tilt !== null && (out.tilt < 0 || out.tilt > 90)) {
    throw new Error('tilt must be between 0 and 90.');
  }

  if (out.azimuth !== null && (out.azimuth < 0 || out.azimuth > 360)) {
    throw new Error('azimuth must be between 0 and 360.');
  }

  return out;
}

export function sanitizePlantUpdate(payload) {
  const allowed = ['plant_name', 'plant_type', 'latitude', 'longitude', 'installed_capacity_mw', 'tilt', 'azimuth'];
  const clean = {};
  for (const key of allowed) {
    if (key in payload && payload[key] !== undefined) {
      clean[key] = payload[key];
    }
  }
  if (Object.keys(clean).length === 0) {
    throw new Error('Provide at least one plant field to update.');
  }
  return clean;
}

export function sanitizeForecastCreate(payload) {
  const plant_id = String(payload.plant_id || '').trim();
  if (!plant_id) throw new Error('plant_id is required.');
  if (!FORECAST_SOURCES.has(payload.source)) {
    throw new Error('source must be one of ml_model, external, or manual.');
  }
  const predicted_power_kw = assertFiniteNumber(Number(payload.predicted_power_kw), 'predicted_power_kw');
  if (predicted_power_kw < 0) throw new Error('predicted_power_kw must be >= 0.');

  return {
    plant_id,
    forecast_timestamp: ensureTimezoneTimestamp(payload.forecast_timestamp, 'forecast_timestamp'),
    predicted_power_kw,
    source: payload.source,
    model_version: payload.model_version ? String(payload.model_version).trim() : null,
  };
}

export function sanitizeFuturePredictionParams({ plantId, date, hour }) {
  const cleanPlantId = String(plantId || '').trim();
  if (!cleanPlantId || cleanPlantId.length > 50 || !PLANT_ID_REGEX.test(cleanPlantId)) {
    throw new Error('Select a valid solar plant before generating a prediction.');
  }

  const cleanDate = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    throw new Error('Target date must be a valid YYYY-MM-DD date.');
  }
  const [year, month, day] = cleanDate.split('-').map(Number);
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() + 1 !== month ||
    utcCheck.getUTCDate() !== day
  ) {
    throw new Error('Target date is not a valid calendar date.');
  }

  if (typeof hour === 'boolean' || hour === '' || hour === null || hour === undefined) {
    throw new Error('Target hour must be an integer between 0 and 23.');
  }
  const cleanHour = typeof hour === 'number' ? hour : Number(String(hour).trim());
  if (!Number.isInteger(cleanHour) || cleanHour < 0 || cleanHour > 23) {
    throw new Error('Target hour must be an integer between 0 and 23.');
  }

  return {
    plant_id: cleanPlantId,
    date: cleanDate,
    hour: cleanHour,
  };
}

export function validateHealthResponse(data) {
  const obj = assertObject(data, 'health');
  if (typeof obj.status !== 'string' || typeof obj.model_loaded !== 'boolean') {
    throw new Error('Invalid health response: missing status or model_loaded.');
  }
  return obj;
}

export function validatePlantResponse(data) {
  const obj = assertObject(data, 'plant');
  if (typeof obj.plant_id !== 'string' || typeof obj.plant_name !== 'string') {
    throw new Error('Invalid plant response: missing plant_id or plant_name.');
  }
  return obj;
}

export function validatePlantListResponse(data) {
  return extractArrayPayload(data, 'plants list').map(validatePlantResponse);
}

export function validateForecastResponse(data) {
  const obj = assertObject(data, 'forecast');
  if (typeof obj.id !== 'number' || typeof obj.plant_id !== 'string') {
    throw new Error('Invalid forecast response.');
  }
  return obj;
}

export function validateForecastListResponse(data) {
  return extractArrayPayload(data, 'forecasts list').map(validateForecastResponse);
}

export function validateFuturePredictionResponse(data) {
  const obj = assertObject(data, 'future prediction');
  if (typeof obj.plant_id !== 'string') {
    throw new Error('Invalid future prediction response: missing plant_id.');
  }
  assertFiniteNumber(obj.predicted_power_kw, 'predicted_power_kw');
  return obj;
}
