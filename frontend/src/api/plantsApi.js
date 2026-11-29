import { cachedRequest, invalidateApiCache } from './cache';
import { apiClient } from './client';
import { API_CONFIG } from './config';
import {
  sanitizePlantCreate,
  sanitizePlantUpdate,
  validatePlantListResponse,
  validatePlantResponse,
} from './contracts';

export async function listPlants(_signal, { force = false } = {}) {
  return cachedRequest(
    'plants:list',
    async () => {
      // Do not bind shared cached plant fetches to a single mount's AbortSignal;
      // StrictMode unmounts or route transitions would otherwise cancel the inflight request.
      const { data } = await apiClient.get('/plants');
      return validatePlantListResponse(data);
    },
    { ttlMs: API_CONFIG.defaultCacheTtlMs, force }
  );
}

export async function getPlant(plantId, _signal, { force = false } = {}) {
  return cachedRequest(
    `plants:detail:${plantId}`,
    async () => {
      const { data } = await apiClient.get(`/plants/${encodeURIComponent(plantId)}`);
      return validatePlantResponse(data);
    },
    { ttlMs: API_CONFIG.defaultCacheTtlMs, force }
  );
}

export async function createPlant(payload) {
  const cleanPayload = sanitizePlantCreate(payload);
  const { data } = await apiClient.post('/plants', cleanPayload);
  invalidateApiCache('plants:');
  return validatePlantResponse(data);
}

export async function updatePlant(plantId, payload) {
  const cleanPayload = sanitizePlantUpdate(payload);
  const { data } = await apiClient.put(`/plants/${encodeURIComponent(plantId)}`, cleanPayload);
  invalidateApiCache('plants:');
  return validatePlantResponse(data);
}

export async function deletePlant(plantId) {
  await apiClient.delete(`/plants/${encodeURIComponent(plantId)}`);
  invalidateApiCache('plants:');
  invalidateApiCache('forecasts:');
  invalidateApiCache('readings:');
  invalidateApiCache('alerts:');
}
