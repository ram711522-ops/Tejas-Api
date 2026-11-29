import { cachedRequest } from './cache';
import { apiClient } from './client';
import { API_CONFIG } from './config';
import { validateHealthResponse } from './contracts';

const healthListeners = new Set();

export function subscribeSystemHealth(listener) {
  healthListeners.add(listener);
  return () => {
    healthListeners.delete(listener);
  };
}

function notifyHealthListeners(event) {
  for (const listener of healthListeners) {
    listener(event);
  }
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
    const health = await cachedRequest(
      'system:health',
      async () => {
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
    notifyHealthListeners({ data: health, error: null });
    return health;
  } catch (err) {
    if (!err?.isCanceled) {
      notifyHealthListeners({ data: null, error: err });
    }
    throw err;
  }
}
