import { cachedRequest } from './cache.js';
import { apiClient } from './client.js';
import { API_CONFIG } from './config.js';
import {
  getConnectionSnapshot,
  recordHealthFailure,
  recordHealthSuccess,
  subscribeConnectionState,
} from './connectionState.js';
import { validateHealthResponse } from './contracts.js';

export { getConnectionSnapshot };

export function subscribeSystemHealth(listener) {
  return subscribeConnectionState(listener);
}

export async function getApiRoot(signal) {
  const { data } = await apiClient.get('/', {
    publicEndpoint: true,
    timeout: API_CONFIG.healthTimeoutMs,
    signal,
  });
  return data;
}

export async function getSystemHealth(_signal, { force = false } = {}) {
  try {
    let fetchedFresh = false;
    const health = await cachedRequest(
      'system:health',
      async () => {
        fetchedFresh = true;
        const { data } = await apiClient.get('/health', {
          publicEndpoint: true,
          timeout: API_CONFIG.healthTimeoutMs,
        });
        return validateHealthResponse(data);
      },
      { ttlMs: API_CONFIG.healthCacheTtlMs, force }
    );
    if (fetchedFresh || !getConnectionSnapshot().lastSuccessAt) {
      recordHealthSuccess(health);
    }
    return health;
  } catch (err) {
    if (!err?.isCanceled) {
      recordHealthFailure(err);
    }
    throw err;
  }
}
