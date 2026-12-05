import { el } from '../../utils/dom.js';

export function PageHeader({ title, subtitle, breadcrumb, eyebrow, actions = null }) {
  const metaLabel = breadcrumb || eyebrow;
  return el(
    'div',
    { className: 'ph-header' },
    el(
      'div',
      null,
      metaLabel ? el('div', { className: 'ph-meta eyebrow' }, metaLabel) : null,
      el('h1', { className: 'ph-title' }, title),
      subtitle ? el('p', { className: 'ph-subtitle' }, subtitle) : null
    ),
    actions ? el('div', { className: 'ph-actions' }, actions) : null
  );
}
