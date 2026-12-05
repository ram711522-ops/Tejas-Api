import { DEFAULT_API_BASE_URL, setClientBaseUrl } from '../api/client.js';
import { DEFAULT_READING_FRESHNESS_HOURS } from '../utils/dashboardSelectors.js';

const SETTINGS_STORAGE_KEY = 'tejas.ui.settings';

export const DEFAULT_SETTINGS = {
  theme: 'dark',
  apiBaseUrl: DEFAULT_API_BASE_URL,
  pollingIntervalMs: 0,
  defaultDateWindow: '7d',
  readingFreshnessHours: DEFAULT_READING_FRESHNESS_HOURS,
  operatorName: 'Shift Operator',
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let settings = loadSettings();
setClientBaseUrl(settings.apiBaseUrl);
document.documentElement.dataset.theme = settings.theme === 'dark' ? 'dark' : 'light';

const settingsListeners = new Set();
const toastListeners = new Set();
let toasts = [];
let toastCounter = 0;

function persistSettings() {
  document.documentElement.dataset.theme = settings.theme === 'dark' ? 'dark' : 'light';
  setClientBaseUrl(settings.apiBaseUrl);
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
  for (const fn of settingsListeners) {
    fn(settings);
  }
}

export function getSettings() {
  return settings;
}

export function subscribeSettings(fn) {
  settingsListeners.add(fn);
  return () => settingsListeners.delete(fn);
}

export function updateSettings(patch) {
  settings = { ...settings, ...patch };
  persistSettings();
}

export function toggleTheme() {
  settings = {
    ...settings,
    theme: settings.theme === 'dark' ? 'light' : 'dark',
  };
  persistSettings();
}

export function resetSettings() {
  settings = { ...DEFAULT_SETTINGS };
  persistSettings();
}

export function getToasts() {
  return toasts;
}

export function subscribeToasts(fn) {
  toastListeners.add(fn);
  return () => toastListeners.delete(fn);
}

function emitToasts() {
  for (const fn of toastListeners) {
    fn(toasts);
  }
}

export function dismissToast(id) {
  toasts = toasts.filter((t) => t.id !== id);
  emitToasts();
}

export function addToast({ title, message, tone = 'info', durationMs = 4500 }) {
  toastCounter += 1;
  const id = `toast-${toastCounter}`;
  toasts = [...toasts, { id, title, message, tone }];
  emitToasts();
  if (durationMs > 0) {
    window.setTimeout(() => dismissToast(id), durationMs);
  }
  return id;
}
