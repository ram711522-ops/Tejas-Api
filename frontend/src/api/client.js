import { buildBasicAuthHeader } from '../utils/auth.js';
import { parseApiError } from '../utils/errorParser.js';
import { API_CONFIG, DEFAULT_API_BASE_URL, RUNTIME_API_BASE_URL, normalizeBaseUrl } from './config.js';
import { getConnectionSnapshot, reportProtectedAuthError, reportProtectedAuthSuccess } from './connectionState.js';

export { DEFAULT_API_BASE_URL, RUNTIME_API_BASE_URL };

let currentBaseUrl = API_CONFIG.baseUrl;

export function setClientBaseUrl(baseUrl) {
  currentBaseUrl = normalizeBaseUrl(baseUrl);
}

export function getClientBaseUrl() {
  return currentBaseUrl;
}

function buildUrl(path, params) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${currentBaseUrl}${cleanPath}`);
  if (params && typeof params === 'object') {
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && val !== null && val !== '') {
        url.searchParams.set(key, String(val));
      }
    }
  }
  return url.toString();
}

async function request(method, path, { params, body, timeout = API_CONFIG.timeoutMs, signal, publicEndpoint = false, headers = {} } = {}) {
  const url = buildUrl(path, params);
  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  if (body !== undefined && body !== null) {
    reqHeaders['Content-Type'] = 'application/json';
  }

  const isPublicMode = getConnectionSnapshot().health?.public_demo_mode === true;
  if (!publicEndpoint && !isPublicMode && !reqHeaders.Authorization) {
    const authHeader = buildBasicAuthHeader();
    if (authHeader) {
      reqHeaders.Authorization = authHeader;
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const abortFromCaller = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      const err = new Error('Request cancelled.');
      err.name = 'AbortError';
      err.isCanceled = true;
      throw err;
    }
    signal.addEventListener('abort', abortFromCaller, { once: true });
  }

  if (timeout > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
  }

  try {
    const response = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    let data = null;
    const contentType = response.headers.get('content-type') || '';
    if (response.status !== 204) {
      if (contentType.includes('application/json')) {
        data = await response.json().catch(() => null);
      } else {
        const text = await response.text().catch(() => '');
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text ? { detail: text } : null;
        }
      }
    }

    if (!response.ok) {
      const parsed = parseApiError({ response: { status: response.status, data } });
      if (parsed.isAuthError) {
        reportProtectedAuthError();
      }
      const err = new Error(parsed.message);
      err.name = 'ApiError';
      err.status = parsed.status;
      err.fieldErrors = parsed.fieldErrors;
      err.isAuthError = parsed.isAuthError;
      err.isNetworkError = parsed.isNetworkError;
      err.isCanceled = false;
      throw err;
    }

    if (!publicEndpoint) {
      reportProtectedAuthSuccess();
    }

    return { data, status: response.status };
  } catch (rawErr) {
    if (rawErr?.name === 'ApiError') {
      throw rawErr;
    }
    const isAbort = rawErr?.name === 'AbortError';
    const parsed = parseApiError(
      timedOut
        ? { isTimeout: true }
        : isAbort
          ? { name: 'AbortError', isCanceled: true }
          : rawErr
    );
    const err = new Error(parsed.message);
    err.name = 'ApiError';
    err.status = parsed.status;
    err.fieldErrors = parsed.fieldErrors;
    err.isAuthError = parsed.isAuthError;
    err.isNetworkError = parsed.isNetworkError;
    err.isCanceled = Boolean(parsed.isCanceled);
    err.originalError = rawErr;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', abortFromCaller);
  }
}

export const apiClient = {
  get: (path, opts = {}) => request('GET', path, opts),
  post: (path, body = undefined, opts = {}) => request('POST', path, { ...opts, body }),
  put: (path, body = undefined, opts = {}) => request('PUT', path, { ...opts, body }),
  delete: (path, opts = {}) => request('DELETE', path, opts),
};
