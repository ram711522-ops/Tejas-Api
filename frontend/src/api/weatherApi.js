import { cachedRequest } from './cache.js';
import { apiClient } from './client.js';
import { API_CONFIG } from './config.js';
import { validateWeatherResponse } from './contracts.js';

export async function getPlantWeather(plantId, _signal, { force = false } = {}) {
  return cachedRequest(
    `weather:${plantId}`,
    async () => {
      const { data } = await apiClient.get(`/plants/${encodeURIComponent(plantId)}/weather`, {
        timeout: API_CONFIG.weatherTimeoutMs,
      });
      return validateWeatherResponse(data);
    },
    { ttlMs: API_CONFIG.defaultCacheTtlMs, force }
  );
}
