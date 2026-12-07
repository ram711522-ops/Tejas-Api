import { invalidateApiCache } from './cache.js';
import { apiClient } from './client.js';
import {
  sanitizeForecastCreate,
  sanitizeFuturePredictionParams,
  validateForecastListResponse,
  validateForecastResponse,
  validateFuturePredictionResponse,
} from './contracts.js';

export async function predictFuturePower(plantId, date, hour, signal) {
  const clean = sanitizeFuturePredictionParams({ plantId, date, hour });
  const { data } = await apiClient.get(
    `/plants/${encodeURIComponent(clean.plant_id)}/predict/future`,
    { params: { date: clean.date, hour: clean.hour }, signal }
  );
  return validateFuturePredictionResponse(data);
}

export async function predictHourlyPower(plantId, date, signal) {
  const cleanId = String(plantId || '').trim();
  if (!cleanId) throw new Error('Select a solar plant first.');
  const { data } = await apiClient.get(
    `/plants/${encodeURIComponent(cleanId)}/predict/hourly`,
    { params: date ? { date } : undefined, signal }
  );
  return data;
}

export async function listForecasts(plantId = '') {
  const params = plantId ? { plant_id: plantId, limit: 50 } : { limit: 50 };
  const { data } = await apiClient.get('/forecasts', { params });
  return validateForecastListResponse(data);
}

export async function saveForecast(payload) {
  const clean = sanitizeForecastCreate(payload);
  const { data } = await apiClient.post('/forecasts', clean);
  invalidateApiCache('forecasts:');
  return validateForecastResponse(data);
}

export async function deleteForecast(forecastId) {
  await apiClient.delete(`/forecasts/${forecastId}`);
  invalidateApiCache('forecasts:');
}
