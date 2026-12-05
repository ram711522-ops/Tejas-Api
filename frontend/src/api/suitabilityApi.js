import { cachedRequest } from './cache.js';
import { apiClient } from './client.js';
import { API_CONFIG } from './config.js';

export async function getSuitabilityRegions(_signal, { force = false } = {}) {
  return cachedRequest(
    'suitability:regions',
    async () => {
      const { data } = await apiClient.get('/site-suitability/regions');
      return data;
    },
    { ttlMs: API_CONFIG.defaultCacheTtlMs, force }
  );
}

export async function analyzeSiteSuitability(
  { state, district, desired_capacity_mw = null },
  signal
) {
  const payload = {
    state,
    district,
    ...(desired_capacity_mw !== null &&
    desired_capacity_mw !== undefined &&
    desired_capacity_mw !== ''
      ? { desired_capacity_mw: Number(desired_capacity_mw) }
      : {}),
  };

  const { data } = await apiClient.post('/site-suitability/analyze', payload, {
    signal,
    timeout: 90000,
  });
  return data;
}
