import { cachedRequest } from './cache';
import { apiClient } from './client';
import { API_CONFIG } from './config';
import {
  getConnectionSnapshot,
  recordHealthFailure,
  recordHealthSuccess,
  subscribeConnectionState,
} from './connectionState';
import { validateHealthResponse } from './contracts';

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
        // Do not tie the shared cached /health request to a single mount's AbortSignal;
        // StrictMode double-mounts or route transitions would otherwise cancel inflight
        // health checks for concurrent subscribers like CommandNav.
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
