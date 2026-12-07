export const RUNTIME_API_BASE_URL =
  typeof window !== 'undefined'
    ? String(window.TEJAS_CONFIG?.API_BASE_URL || '').trim().replace(/\/+$/, '')
    : '';

export const DEFAULT_API_BASE_URL =
  RUNTIME_API_BASE_URL || 'http://localhost:8000';

export const API_CONFIG = {
  baseUrl: DEFAULT_API_BASE_URL,
  timeoutMs: 15000,
  healthTimeoutMs: 6000,
  weatherTimeoutMs: 15000,
  defaultCacheTtlMs: 30000,
  healthCacheTtlMs: 15000,
};

export function normalizeBaseUrl(url) {
  const cleaned = String(url || '').trim().replace(/\/+$/, '');
  return cleaned || DEFAULT_API_BASE_URL;
}
