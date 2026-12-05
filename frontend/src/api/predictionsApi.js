import { invalidateApiCache } from './cache.js';
import { apiClient } from './client.js';
import {
  sanitizeFuturePredictionParams,
  sanitizeSolarInput,
  validateFuturePredictionResponse,
} from './contracts.js';

export async function predictManual(payload, signal) {
  const cleanPayload = sanitizeSolarInput(payload);
  const { data } = await apiClient.post('/predict', cleanPayload, { signal });
  return data;
}

export async function previewAutomaticPrediction(plantId, signal) {
  const { data } = await apiClient.get(
    `/plants/${encodeURIComponent(plantId)}/predict/automatic`,
    { signal }
  );
  return data;
}

export async function predictFuturePower(plantId, date, hour, signal) {
  const clean = sanitizeFuturePredictionParams({ plantId, date, hour });
  const { data } = await apiClient.get(
    `/plants/${encodeURIComponent(clean.plant_id)}/predict/future`,
    {
      params: { date: clean.date, hour: clean.hour },
      signal,
    }
  );
  return validateFuturePredictionResponse(data);
}

export async function predictHourlyPower(plantId, date, signal) {
  const cleanPlantId = String(plantId || '').trim();
  if (!cleanPlantId) throw new Error('Select a valid solar plant before generating a daily profile.');
  const { data } = await apiClient.get(
    `/plants/${encodeURIComponent(cleanPlantId)}/predict/hourly`,
    {
      params: date ? { date } : undefined,
      signal,
    }
  );
  return data;
}

export async function runAutomaticPrediction(plantId) {
  const { data } = await apiClient.post(
    `/plants/${encodeURIComponent(plantId)}/predict/automatic`
  );
  if (data?.forecast_saved) {
    invalidateApiCache('forecasts:');
  }
  return data;
}
