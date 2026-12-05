import { el } from '../../utils/dom.js';

const TONE_CLASS = {
  success: 'si-success',
  warning: 'si-warning',
  danger: 'si-danger',
  high: 'si-high',
  info: 'si-info',
  neutral: 'si-neutral',
};

export function StatusIndicator({ tone = 'neutral', label, showDot = true, title }) {
  return el(
    'span',
    {
      className: `si-badge ${TONE_CLASS[tone] || 'si-neutral'}`,
      title: title || undefined,
    },
    showDot ? el('span', { className: 'si-dot', 'aria-hidden': 'true' }) : null,
    el('span', null, label ?? '')
  );
}
