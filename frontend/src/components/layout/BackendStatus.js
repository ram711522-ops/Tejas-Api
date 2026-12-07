import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { clearApiCache } from '../../api/cache.js';
import { getConnectionSnapshot, getSystemHealth, subscribeSystemHealth } from '../../api/systemApi.js';
import { getSettings } from '../../state/store.js';
import { getLocation, navigate } from '../../state/router.js';
import { clearStoredAuthCredentials, getAuthConfigSummary, setStoredAuthCredentials } from '../../utils/auth.js';
import { StatusIndicator } from '../data-display/StatusIndicator.js';

export function createBackendStatus({ pollIntervalMs = 30000 } = {}) {
  const wrap = el('div', { className: 'bs-wrap' });
  const snap = getConnectionSnapshot();

  let health = snap.health;
  let healthError = snap.healthError;
  let authRequired = snap.authRequired;
  let detailsOpen = false;
  let inflight = false;
  let username = '';
  let password = '';
  let authError = '';

  const checkHealth = async (force = false) => {
    if (inflight && force) return;
    inflight = true;
    render();
    try {
      health = await getSystemHealth(undefined, { force });
      healthError = null;
    } catch (err) {
      if (!err?.isCanceled) {
        health = null;
        healthError = err;
      }
    } finally {
      inflight = false;
      render();
    }
  };

  const render = () => {
    clearEl(wrap);
    const settings = getSettings();
    const authSummary = getAuthConfigSummary();
    const isPrivateServer = health?.public_demo_mode === false;

    let tone = 'neutral';
    let label = 'Connecting...';
    if (!inflight || health || healthError) {
      if (healthError || !health) {
        tone = 'danger';
        label = 'Backend Offline';
      } else if (authRequired) {
        tone = 'warning';
        label = 'Sign In Required';
      } else if (health.public_demo_mode) {
        tone = 'success';
        label = 'Public Demo';
      } else {
        tone = 'success';
        label = authSummary.configured || !isPrivateServer ? 'Connected' : 'API Ready';
      }
    }

    wrap.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'bs-statusBtn',
          'aria-expanded': String(detailsOpen),
          onClick: () => { detailsOpen = !detailsOpen; render(); },
        },
        StatusIndicator({ tone, label })
      )
    );

    if (!detailsOpen) return;

    const showAuthForm = authRequired || isPrivateServer;
    const authForm = showAuthForm
      ? el(
          'form',
          {
            style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' },
            onSubmit: (e) => {
              e.preventDefault();
              authError = '';
              if (!username.trim() || !password) {
                authError = 'Enter both API username and password.';
                render();
                return;
              }
              setStoredAuthCredentials(username.trim(), password);
              username = '';
              password = '';
              clearApiCache();
              detailsOpen = false;
              checkHealth(true);
              const loc = getLocation();
              navigate(`${loc.pathname}${loc.search}`);
            },
          },
          el('div', { style: { fontSize: '12px', fontWeight: 600 } }, authSummary.configured ? `Signed in as ${authSummary.username || 'API user'}` : 'API Basic Auth Sign In'),
          el('input', { type: 'text', className: 'input-field', placeholder: 'API Username', value: username, onInput: (e) => { username = e.target.value; } }),
          el('input', { type: 'password', className: 'input-field', placeholder: 'API Password', value: password, onInput: (e) => { password = e.target.value; } }),
          authError ? el('div', { style: { color: 'var(--color-danger)', fontSize: '12px' } }, authError) : null,
          el(
            'div',
            { className: 'bs-popoverActions' },
            el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Save Credentials'),
            authSummary.configured
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  onClick: () => { clearStoredAuthCredentials(); clearApiCache(); render(); },
                }, 'Sign Out')
              : null
          )
        )
      : el(
          'div',
          { style: { fontSize: '11.5px', color: 'var(--text-secondary)' } },
          'Public Demo Mode active — no login required.'
        );

    wrap.appendChild(
      el(
        'div',
        { className: 'bs-popover', role: 'dialog', 'aria-label': 'Backend status' },
        el('div', { className: 'bs-popoverHeader' }, el('span', { className: 'bs-popoverTitle' }, 'Backend Status'), StatusIndicator({ tone, label })),
        el(
          'dl',
          { className: 'bs-metaList' },
          el('div', { className: 'bs-metaRow' }, el('dt', null, 'API URL'), el('dd', { className: 'mono' }, settings.apiBaseUrl)),
          el('div', { className: 'bs-metaRow' }, el('dt', null, 'MySQL'), el('dd', { className: 'mono' }, health?.database?.connected ? 'Connected' : 'Unverified')),
          el('div', { className: 'bs-metaRow' }, el('dt', null, 'ML Model'), el('dd', { className: 'mono' }, health?.model_loaded ? 'Loaded' : 'Unknown'))
        ),
        authRequired
          ? el('div', { className: 'bs-authBox', role: 'alert' }, iconEl('shield-alert', { size: 14 }), el('span', null, 'HTTP 401: Server requires Basic Auth credentials.'))
          : null,
        healthError ? el('div', { className: 'bs-errorBox', role: 'alert' }, healthError.message || 'Backend unreachable.') : null,
        authForm
      )
    );
  };

  const unsub = subscribeSystemHealth((ev) => {
    if (ev.data) { health = ev.data; healthError = null; }
    else if (ev.error) { health = null; healthError = ev.error; }
    if (typeof ev.authRequired === 'boolean') authRequired = ev.authRequired;
    render();
  });

  const timer = pollIntervalMs > 0
    ? window.setInterval(() => { if (document.visibilityState !== 'hidden' && !inflight) checkHealth(true); }, pollIntervalMs)
    : null;

  render();
  checkHealth(false);

  return {
    element: wrap,
    destroy: () => {
      unsub();
      if (timer) window.clearInterval(timer);
    },
  };
}
