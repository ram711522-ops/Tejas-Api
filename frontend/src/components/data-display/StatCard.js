import { el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';

const TONE_CLASSES = {
  accent: '',
  success: 'sc-toneSuccess',
  warning: 'sc-toneWarning',
  danger: 'sc-toneDanger',
  info: 'sc-toneInfo',
};

const LINE_CLASSES = {
  accent: '',
  success: 'sc-lineSuccess',
  warning: 'sc-lineWarning',
  danger: 'sc-lineDanger',
  info: 'sc-lineInfo',
};

export function StatCard({
  label,
  value,
  unit,
  subtext,
  trend,
  icon = null,
  tone = 'accent',
  highlight = false,
  loading = false,
}) {
  return el(
    'article',
    { className: `sc-card ${highlight ? 'sc-subtleGlow' : ''}` },
    el('div', { className: `sc-accentLine ${LINE_CLASSES[tone] || ''}`, 'aria-hidden': 'true' }),
    el(
      'div',
      { className: 'sc-topRow' },
      el('span', { className: 'sc-label' }, label),
      icon ? el('div', { className: `sc-iconBox ${TONE_CLASSES[tone] || ''}` }, iconEl(icon, { size: 16 })) : null
    ),
    loading
      ? [
          el('div', { className: 'skeleton sc-skeletonValue' }),
          el('div', { className: 'skeleton sc-skeletonSub' }),
        ]
      : [
          el(
            'div',
            { className: 'sc-valueRow' },
            el(
              'div',
              { className: 'sc-valueMain' },
              el('span', { className: 'tabular-nums sc-value' }, value ?? '—'),
              unit ? el('span', { className: 'sc-unit' }, unit) : null
            ),
            trend ? el('span', { className: 'mono sc-trend' }, trend) : null
          ),
          subtext ? el('div', { className: 'sc-subtext' }, subtext) : null,
        ]
  );
}
