import { clearEl, el, svgEl } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { dismissToast, getToasts, subscribeToasts } from '../../state/store.js';

export function EmptyState({ icon = 'info', title, description, action = null }) {
  return el(
    'div',
    { className: 'es-empty' },
    el('div', { className: 'es-iconWrap' }, iconEl(icon, { size: 22 })),
    el('h3', { className: 'es-title' }, title || 'Nothing here yet'),
    description ? el('p', { className: 'es-description' }, description) : null,
    action ? el('div', { className: 'es-action' }, action) : null
  );
}

export function ErrorState({ title = 'Request Failed', error, onRetry }) {
  const message =
    typeof error === 'string'
      ? error
      : error?.message || 'An unexpected error occurred while contacting TEJAS.';

  return el(
    'div',
    { className: 'er-card', role: 'alert' },
    el('div', { className: 'er-icon' }, iconEl('alert-triangle', { size: 18 })),
    el(
      'div',
      { className: 'er-body' },
      el('div', { className: 'er-title' }, title),
      el('p', { className: 'er-message' }, message),
      onRetry
        ? el(
            'div',
            { style: { marginTop: '10px' } },
            el(
              'button',
              { type: 'button', className: 'btn btn-secondary btn-sm', onClick: onRetry },
              iconEl('refresh-cw', { size: 13 }),
              el('span', null, 'Retry')
            )
          )
        : null
    )
  );
}

export function LoadingState({ variant = 'orbital', message = 'Loading telemetry...', rows = 4, cards = 4 }) {
  if (variant === 'cards') {
    const grid = el('div', { className: 'ls-skeletonCardGrid' });
    for (let i = 0; i < cards; i += 1) {
      grid.appendChild(
        el(
          'div',
          { className: 'ls-skeletonCard' },
          el('div', { className: 'skeleton ls-skeletonKpiTitle' }),
          el('div', { className: 'skeleton ls-skeletonKpiValue' }),
          el('div', { className: 'skeleton ls-skeletonKpiSub' })
        )
      );
    }
    return el(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '10px' }, 'aria-busy': 'true' },
      grid,
      message ? el('div', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, message) : null
    );
  }

  if (variant === 'chart') {
    return el(
      'div',
      { className: 'surface-card ls-skeletonChart', 'aria-busy': 'true' },
      el('div', { className: 'skeleton ls-skeletonChartHeader' }),
      el('div', { className: 'skeleton ls-skeletonChartBody' }),
      message ? el('div', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, message) : null
    );
  }

  if (variant === 'skeleton') {
    const list = el('div', { className: 'ls-skeletonList', 'aria-busy': 'true' });
    for (let i = 0; i < rows; i += 1) {
      list.appendChild(el('div', { className: `skeleton ${i % 2 === 1 ? 'ls-skeletonRowShort' : 'ls-skeletonRow'}` }));
    }
    if (message) {
      list.appendChild(el('div', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, message));
    }
    return list;
  }

  const svg = svgEl('svg', { className: 'ls-orbitSvg', viewBox: '0 0 64 64', width: 48, height: 48 });
  svg.appendChild(svgEl('circle', { cx: 32, cy: 32, r: 26, fill: 'none', stroke: 'var(--color-accent)', 'stroke-width': 1.5, 'stroke-dasharray': '10 6', class: 'ls-ringOuter' }));
  svg.appendChild(svgEl('circle', { cx: 32, cy: 32, r: 17, fill: 'none', stroke: 'var(--color-predicted)', 'stroke-width': 1.5, 'stroke-dasharray': '6 6', class: 'ls-ringInner' }));
  svg.appendChild(svgEl('circle', { cx: 32, cy: 32, r: 6, fill: 'var(--color-accent-bright)', class: 'ls-sunCore' }));

  return el(
    'div',
    { className: 'ls-container', 'aria-busy': 'true' },
    svg,
    el('span', { className: 'ls-label' }, message)
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}) {
  if (!open) return null;
  const isDanger = tone === 'danger';
  const dialog = el(
    'div',
    {
      className: 'cd-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      onClick: (e) => {
        if (e.target === dialog && !loading) onCancel?.();
      },
    },
    el(
      'div',
      { className: `cd-dialog ${isDanger ? '' : 'cd-dialogPrimary'}` },
      el(
        'div',
        { className: 'cd-header' },
        el(
          'div',
          { className: isDanger ? 'cd-iconDanger' : 'cd-iconPrimary' },
          iconEl(isDanger ? 'alert-triangle' : 'info', { size: 18 })
        ),
        el(
          'div',
          null,
          el('h3', { className: 'cd-title' }, title),
          description ? el('p', { className: 'cd-description' }, description) : null
        )
      ),
      el(
        'div',
        { className: 'cd-actions' },
        el(
          'button',
          { type: 'button', className: 'btn btn-secondary btn-sm', onClick: onCancel, disabled: loading },
          cancelLabel
        ),
        el(
          'button',
          {
            type: 'button',
            className: `btn ${isDanger ? 'btn-danger' : 'btn-primary'} btn-sm`,
            onClick: onConfirm,
            disabled: loading,
          },
          loading ? iconEl('loader', { size: 13, className: 'spin' }) : null,
          el('span', null, confirmLabel)
        )
      )
    )
  );
  return dialog;
}

const TOAST_TONES = {
  success: { cls: 'tc-success', icon: 'check-circle', color: 'var(--color-success)' },
  warning: { cls: 'tc-warning', icon: 'alert-triangle', color: 'var(--color-warning)' },
  error: { cls: 'tc-error', icon: 'x-circle', color: 'var(--color-danger)' },
  info: { cls: 'tc-info', icon: 'info', color: 'var(--color-info)' },
};

export function mountToastContainer(parent) {
  const stack = el('div', { className: 'tc-stack', role: 'region', 'aria-label': 'Notifications' });

  const render = (items) => {
    clearEl(stack);
    for (const item of items) {
      const cfg = TOAST_TONES[item.tone] || TOAST_TONES.info;
      stack.appendChild(
        el(
          'div',
          { className: `tc-toast ${cfg.cls}`, role: 'status' },
          iconEl(cfg.icon, { size: 16, style: { color: cfg.color, marginTop: '1px' } }),
          el(
            'div',
            { className: 'tc-content' },
            item.title ? el('div', { className: 'tc-title' }, item.title) : null,
            item.message ? el('div', { className: 'tc-message' }, item.message) : null
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'tc-closeBtn',
              'aria-label': 'Dismiss notification',
              onClick: () => dismissToast(item.id),
            },
            iconEl('x', { size: 14 })
          )
        )
      );
    }
  };

  render(getToasts());
  const unsub = subscribeToasts(render);
  parent.appendChild(stack);
  return unsub;
}
