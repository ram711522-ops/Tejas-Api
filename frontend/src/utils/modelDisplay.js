/**
 * User-facing formatting helpers that translate technical ML algorithm/model
 * identifiers into clear, non-technical terminology for display only.
 * Underlying backend API payloads and database values remain unchanged.
 */

/**
 * Replaces technical ML algorithm names (e.g., SVR, Support Vector Regression)
 * in explanation text with accessible user-facing wording.
 */
export function sanitizePredictionText(text) {
  if (typeof text !== 'string' || !text.trim()) return text;
  let cleaned = text;
  cleaned = cleaned.replace(/\bSupport Vector Regression\b/gi, 'AI Prediction Engine');
  cleaned = cleaned.replace(/\bSupport Vector Regressor\b/gi, 'AI Prediction Engine');
  cleaned = cleaned.replace(/\bSVR\s+Pipeline\b/gi, 'ML Model');
  cleaned = cleaned.replace(/\bSVR\s+model\b/gi, 'ML model');
  cleaned = cleaned.replace(/\bSVR\b/g, 'ML Model');
  return cleaned;
}

/**
 * Formats an internal model_version string into a clean user-facing label
 * without exposing algorithm or library names (SVR, RBF, sklearn, etc.).
 */
export function formatModelDisplayLabel(modelVersion) {
  const raw = String(modelVersion || '').trim();
  if (!raw) return 'ML Model';
  if (/svr|support[\s_-]?vector|rbf|sklearn|pipeline/i.test(raw)) {
    return 'ML Model';
  }
  return raw;
}
