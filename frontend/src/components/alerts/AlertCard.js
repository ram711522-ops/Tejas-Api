import { el } from '../../utils/dom.js';
import { formatRelativeTime, formatTimestamp } from '../../utils/date.js';
import { StatusIndicator } from '../data-display/StatusIndicator.js';

const SEVERITY_TONE = {
  high: 'high',
  medium: 'warning',
  low: 'neutral',
};

const STATUS_TONE = {
  open: 'danger',
  acknowledged: 'warning',
  resolved: 'success',
};

const SEVERITY_BORDER = {
  high: 'ac-severityHigh',
  medium: 'ac-severityMedium',
  low: 'ac-severityLow',
};

export function AlertCard({ alert }) {
  const severity = String(alert.severity || 'medium').toLowerCase();
  const status = String(alert.status || 'open').toLowerCase();

  return el(
    'article',
    { className: `ac-card ${SEVERITY_BORDER[severity] || ''}` },
    el(
      'div',
      { className: 'ac-topRow' },
      el(
        'div',
        { className: 'ac-badges' },
        StatusIndicator({
          tone: SEVERITY_TONE[severity] || 'warning',
          label: severity.toUpperCase(),
        }),
        el('code', { className: 'mono ac-plantCode' }, alert.plant_id)
      ),
      StatusIndicator({
        tone: STATUS_TONE[status] || 'neutral',
        label: status,
      })
    ),
    el('p', { className: 'ac-message' }, alert.message),
    el(
      'div',
      { className: 'ac-bottomRow' },
      el(
        'span',
        { className: 'tabular-nums' },
        `Pred ${Number(alert.predicted_power_kw).toFixed(0)} kW vs Actual ${Number(alert.actual_power_kw).toFixed(0)} kW` +
          (alert.deviation_percent !== null && alert.deviation_percent !== undefined
            ? ` (${Number(alert.deviation_percent).toFixed(1)}% dev)`
            : '')
      ),
      el('span', { title: formatTimestamp(alert.triggered_at) }, formatRelativeTime(alert.triggered_at))
    )
  );
}
