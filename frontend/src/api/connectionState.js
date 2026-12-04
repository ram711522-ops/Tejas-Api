/**
 * Shared connection and authentication state across API client and health subscribers.
 * Kept separate from systemApi.js and client.js to avoid circular imports.
 */

const listeners = new Set();

let state = {
  health: null,
  healthError: null,
  authRequired: false,
  lastCheckedAt: null,
  lastSuccessAt: null,
};

function emit() {
  const snapshot = {
    ...state,
    data: state.health,
    error: state.healthError,
  };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function subscribeConnectionState(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getConnectionSnapshot() {
  return { ...state };
}

export function recordHealthSuccess(health, checkedAt = new Date().toISOString()) {
  state = {
    ...state,
    health,
    healthError: null,
    lastCheckedAt: checkedAt,
    lastSuccessAt: checkedAt,
  };
  emit();
}

export function recordHealthFailure(error, checkedAt = new Date().toISOString()) {
  state = {
    ...state,
    health: null,
    healthError: error,
    lastCheckedAt: checkedAt,
  };
  emit();
}

export function reportProtectedAuthError() {
  if (state.authRequired) return;
  state = {
    ...state,
    authRequired: true,
  };
  emit();
}

export function reportProtectedAuthSuccess() {
  if (!state.authRequired) return;
  state = {
    ...state,
    authRequired: false,
  };
  emit();
}

export function resetConnectionState() {
  state = {
    health: null,
    healthError: null,
    authRequired: false,
    lastCheckedAt: null,
    lastSuccessAt: null,
  };
}
