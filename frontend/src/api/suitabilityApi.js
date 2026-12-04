import { cachedRequest } from './cache';
import { apiClient } from './client';
import { API_CONFIG } from './config';

/**
 * Fetch available Indian states and districts for on-demand suitability screening.
 */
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

/**
 * Trigger on-demand multi-source solar site suitability screening for a district.
 */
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
