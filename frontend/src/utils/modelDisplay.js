/**
 * User-facing formatting helpers that translate technical ML algorithm/model
 * identifiers into clear, non-technical terminology for display only.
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

export function formatModelDisplayLabel(modelVersion) {
  const raw = String(modelVersion || '').trim();
  if (!raw) return 'ML Model';
  if (/svr|support[\s_-]?vector|rbf|sklearn|pipeline/i.test(raw)) {
    return 'ML Model';
  }
  return raw;
}
