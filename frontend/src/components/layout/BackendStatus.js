import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { getConnectionSnapshot, getSystemHealth, subscribeSystemHealth } from '../../api/systemApi.js';
import { getSettings } from '../../state/store.js';
import { hrefFor, navigate } from '../../state/router.js';
import { StatusIndicator } from '../data-display/StatusIndicator.js';

const DEFAULT_POLL_MS = 30000;

function formatCheckTime(isoString) {
  if (!isoString) return 'Not yet checked';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return 'Not yet checked';
  return dt.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function createBackendStatus({ pollIntervalMs = DEFAULT_POLL_MS } = {}) {
  const wrap = el('div', { className: 'bs-wrap' });
  const initialSnap = getConnectionSnapshot();

  let health = initialSnap.health;
  let healthError = initialSnap.healthError;
  let authRequired = initialSnap.authRequired;
  let lastSuccessAt = initialSnap.lastSuccessAt;
  let loading = !initialSnap.health && !initialSnap.healthError;
  let detailsOpen = false;
  let inflight = false;

  const checkHealth = async (force = false) => {
    if (inflight && force) return;
    inflight = true;
    loading = true;
    render();
    try {
      const data = await getSystemHealth(undefined, { force });
      health = data;
      healthError = null;
      const snap = getConnectionSnapshot();
      lastSuccessAt = snap.lastSuccessAt || new Date().toISOString();
    } catch (err) {
      if (!err?.isCanceled) {
        health = null;
        healthError = err;
      }
    } finally {
      inflight = false;
      loading = false;
      render();
    }
  };

  const render = () => {
    clearEl(wrap);
    const settings = getSettings();
    let tone = 'neutral';
    let label = 'Connecting...';
    if (!loading || health || healthError) {
      if (healthError || !health) {
        tone = 'danger';
        label = 'Backend Disconnected';
      } else if (authRequired) {
        tone = 'warning';
        label = 'Authentication Required';
      } else {
        tone = 'success';
        label = 'Backend Connected';
      }
    }

    const timeLabel = lastSuccessAt ? formatCheckTime(lastSuccessAt) : 'Pending';
    const showRetryText = tone === 'danger' || tone === 'warning';
    const dbStateText = !health
      ? 'Unverified (Backend unreachable)'
      : health.database?.connected
        ? 'Database Connected'
        : 'Database Disconnected';

    wrap.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'bs-statusBtn',
          'aria-expanded': String(detailsOpen),
          'aria-label': `Backend status: ${label}. Click for details.`,
          title: lastSuccessAt
            ? `${label} • Last check: ${timeLabel}`
            : `${label} • Checking ${settings.apiBaseUrl}/health`,
          onClick: () => {
            detailsOpen = !detailsOpen;
            render();
          },
        },
        StatusIndicator({ tone, label }),
        el('span', { className: 'bs-checkedTime' }, lastSuccessAt ? timeLabel : '—')
      )
    );

    wrap.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: `bs-retryBtn ${showRetryText ? 'bs-retryBtnLabeled' : ''}`,
          disabled: loading,
          'aria-label': 'Retry backend connection',
          title: 'Check backend connection now',
          onClick: () => checkHealth(true),
        },
        iconEl('refresh-cw', { size: 12, className: loading ? 'spin' : '' }),
        showRetryText ? el('span', null, 'Retry') : null
      )
    );

    if (detailsOpen) {
      wrap.appendChild(
        el(
          'div',
          { className: 'bs-popover', role: 'dialog', 'aria-label': 'Backend connection status details' },
          el(
            'div',
            { className: 'bs-popoverHeader' },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              iconEl('server', { size: 14, style: { color: 'var(--color-accent)' } }),
              el('span', { className: 'bs-popoverTitle' }, 'Backend Connection')
            ),
            StatusIndicator({ tone, label })
          ),
          el(
            'dl',
            { className: 'bs-metaList' },
            el('div', { className: 'bs-metaRow' }, el('dt', null, 'API Target'), el('dd', { className: 'mono' }, settings.apiBaseUrl)),
            el('div', { className: 'bs-metaRow' }, el('dt', null, 'Last Successful Check'), el('dd', { className: 'mono' }, formatCheckTime(lastSuccessAt))),
            el('div', { className: 'bs-metaRow' }, el('dt', null, 'Database Probe (/health)'), el('dd', { className: 'mono' }, dbStateText)),
            el('div', { className: 'bs-metaRow' }, el('dt', null, 'Prediction Model'), el('dd', { className: 'mono' }, !health ? 'Unknown' : health.model_loaded ? 'Loaded' : 'Not Loaded'))
          ),
          healthError
            ? el('div', { className: 'bs-errorBox', role: 'alert' }, healthError.message || 'Unable to reach /health endpoint.')
            : null,
          authRequired
            ? el(
                'div',
                { className: 'bs-authBox', role: 'alert' },
                iconEl('shield-alert', { size: 14, style: { marginTop: '1px' } }),
                el(
                  'span',
                  null,
                  'A protected API request returned HTTP 401. Configure valid API credentials to load and save data.'
                )
              )
            : null,
          el(
            'p',
            { className: 'bs-scopeNote' },
            'The public ',
            el('code', null, '/health'),
            ' check confirms API server reachability. Data operations independently verify authentication and database queries.'
          ),
          el(
            'div',
            { className: 'bs-popoverActions' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                disabled: loading,
                onClick: () => checkHealth(true),
              },
              iconEl('refresh-cw', { size: 12, className: loading ? 'spin' : '' }),
              el('span', null, loading ? 'Checking...' : 'Retry Connection')
            ),
            el(
              'a',
              {
                href: hrefFor('/settings'),
                className: 'btn btn-ghost btn-sm',
                onClick: (e) => {
                  e.preventDefault();
                  detailsOpen = false;
                  render();
                  navigate('/settings');
                },
              },
              'Connection Settings'
            )
          )
        )
      );
    }
  };

  const unsubHealth = subscribeSystemHealth((event) => {
    if (event.data) {
      health = event.data;
      healthError = null;
    } else if (event.error) {
      health = null;
      healthError = event.error;
    }
    if (typeof event.authRequired === 'boolean') authRequired = event.authRequired;
    if (event.lastSuccessAt) lastSuccessAt = event.lastSuccessAt;
    render();
  });

  const onOutside = (e) => {
    if (detailsOpen && !wrap.contains(e.target)) {
      detailsOpen = false;
      render();
    }
  };
  const onEsc = (e) => {
    if (detailsOpen && e.key === 'Escape') {
      detailsOpen = false;
      render();
    }
  };
  window.addEventListener('mousedown', onOutside);
  window.addEventListener('keydown', onEsc);

  let timer = null;
  if (pollIntervalMs > 0) {
    timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!inflight) checkHealth(true);
    }, pollIntervalMs);
  }

  render();
  checkHealth(false);

  return {
    element: wrap,
    destroy: () => {
      unsubHealth();
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
      if (timer) window.clearInterval(timer);
    },
  };
}
