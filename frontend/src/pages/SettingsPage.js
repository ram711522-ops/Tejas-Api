import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { clearApiCache } from '../api/cache.js';
import { DEFAULT_API_BASE_URL } from '../api/client.js';
import { API_CONFIG } from '../api/config.js';
import { getApiRoot, getSystemHealth } from '../api/systemApi.js';
import {
  clearStoredAuthCredentials,
  getAuthConfigSummary,
  setStoredAuthCredentials,
} from '../utils/auth.js';
import { addToast, getSettings, resetSettings, updateSettings } from '../state/store.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ErrorState } from '../components/feedback/Feedback.js';
import { PageHeader } from '../components/layout/PageHeader.js';

const SECTIONS = [
  { id: 'all', label: 'All Sections', icon: 'layers' },
  { id: 'system', label: 'System Status & Info', icon: 'activity' },
  { id: 'backend', label: 'Backend Connection', icon: 'server' },
  { id: 'appearance', label: 'Appearance', icon: 'sun' },
  { id: 'preferences', label: 'Preferences', icon: 'sliders' },
  { id: 'profile', label: 'Profile & Access', icon: 'shield-check' },
];

function validateHttpUrl(value) {
  const cleaned = String(value || '').trim().replace(/\/+$/, '');
  if (!cleaned) return { valid: false, error: 'Backend API Base URL is required.' };
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, error: 'Base URL must use http:// or https://.' };
    }
    return { valid: true, value: cleaned };
  } catch {
    return { valid: false, error: 'Enter a valid URL (e.g. http://localhost:8000).' };
  }
}

export function mountSettingsPage(container, { onShellRefresh }) {
  let destroyed = false;
  let activeSection = 'all';

  const initial = getSettings();
  let operatorInput = initial.operatorName || 'Shift Operator';
  let profileError = '';
  let authSummary = getAuthConfigSummary();
  let authUsername = '';
  let authPassword = '';
  let authError = '';

  let apiUrlInput = initial.apiBaseUrl;
  let apiUrlError = '';
  let savedTag = '';

  let diagLoading = false;
  let diagError = null;
  let health = null;
  let rootInfo = null;

  const page = el('div', { className: 'stp-root' });
  container.appendChild(page);

  const runDiagnostics = async (force = false) => {
    diagLoading = true;
    diagError = null;
    render();
    try {
      const [h, r] = await Promise.all([
        getSystemHealth(undefined, { force }),
        getApiRoot().catch(() => null),
      ]);
      if (destroyed) return;
      health = h;
      rootInfo = r;
    } catch (err) {
      if (destroyed) return;
      health = null;
      rootInfo = null;
      diagError = err;
    } finally {
      if (!destroyed) {
        diagLoading = false;
        render();
      }
    }
  };

  const render = () => {
    clearEl(page);
    const settings = getSettings();
    const showSection = (id) => activeSection === 'all' || activeSection === id;
    const isHealthOk = ['ok', 'healthy'].includes(String(health?.status || '').toLowerCase());
    const clientTz = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

    page.appendChild(
      PageHeader({
        eyebrow: 'SECTOR 07 · SYSTEM CALIBRATION & PREFERENCES',
        title: 'Settings & Diagnostics',
        subtitle: 'Configure dashboard appearance, application preferences, backend connection target, operator session access, and inspect live API, AI Prediction Engine, and database health.',
        actions: el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          savedTag ? el('span', { className: 'stp-inlineSaved', role: 'status' }, iconEl('check-circle', { size: 13 }), el('span', null, savedTag)) : null,
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: diagLoading, onClick: () => runDiagnostics(true) }, iconEl('refresh-cw', { size: 14, className: diagLoading ? 'spin' : '' }), el('span', null, 'Test Connection'))
        ),
      })
    );

    const nav = el(
      'nav',
      { className: 'stp-sectionNav', 'aria-label': 'Settings sections' },
      el('span', { className: 'stp-navHeading' }, 'Configuration'),
      ...SECTIONS.map((s) =>
        el(
          'button',
          {
            type: 'button',
            className: `stp-navBtn ${activeSection === s.id ? 'stp-navBtnActive' : ''}`,
            onClick: () => { activeSection = s.id; render(); },
          },
          iconEl(s.icon, { size: 14 }),
          el('span', null, s.label)
        )
      )
    );

    const content = el('div', { className: 'stp-contentCol' });

    if (showSection('system')) {
      content.appendChild(
        el(
          'section',
          { className: 'surface-card stp-panel', 'aria-label': 'System status and backend info' },
          el(
            'div',
            { className: 'stp-panelHeader' },
            el('div', null, el('h2', { className: 'stp-panelTitle' }, 'System Status & Diagnostics'), el('p', { className: 'stp-panelSub' }, 'Live telemetry from public /health and / endpoints')),
            StatusIndicator({ tone: diagError ? 'danger' : isHealthOk ? 'success' : 'neutral', label: diagError ? 'Unreachable' : isHealthOk ? 'Healthy' : 'Checking' })
          ),
          diagError
            ? ErrorState({ title: 'Diagnostics failed', error: diagError, onRetry: () => runDiagnostics(true) })
            : el(
                'div',
                { className: 'stp-diagGrid' },
                el('div', { className: 'stp-diagCell' }, el('span', { className: 'stp-label' }, 'API Health'), el('strong', { className: 'mono' }, health?.status || '—')),
                el('div', { className: 'stp-diagCell' }, el('span', { className: 'stp-label' }, 'MySQL Database'), el('strong', { className: 'mono' }, health?.database?.connected ? 'Connected' : 'Disconnected')),
                el('div', { className: 'stp-diagCell' }, el('span', { className: 'stp-label' }, 'ML Model Loaded'), el('strong', { className: 'mono' }, health?.model_loaded ? 'Yes' : 'No')),
                el('div', { className: 'stp-diagCell' }, el('span', { className: 'stp-label' }, 'Service / Timezone'), el('strong', { className: 'mono' }, `${rootInfo?.service || 'TEJAS'} · ${clientTz}`))
              ),
          Array.isArray(rootInfo?.features)
            ? el('div', { className: 'stp-featureChips' }, ...rootInfo.features.map((f) => el('span', { className: 'stp-chip' }, f)))
            : null
        )
      );
    }

    if (showSection('backend')) {
      content.appendChild(
        el(
          'section',
          { className: 'surface-card stp-panel', 'aria-label': 'Backend connection' },
          el(
            'div',
            { className: 'stp-panelHeader' },
            el('div', null, el('h2', { className: 'stp-panelTitle' }, 'Backend API Connection'), el('p', { className: 'stp-panelSub' }, `Active endpoint: ${settings.apiBaseUrl} · Request timeout: ${API_CONFIG.timeoutMs / 1000}s`))
          ),
          el(
            'form',
            {
              className: 'stp-field',
              noValidate: true,
              onSubmit: (e) => {
                e.preventDefault();
                apiUrlError = '';
                const chk = validateHttpUrl(apiUrlInput);
                if (!chk.valid) { apiUrlError = chk.error; render(); return; }
                updateSettings({ apiBaseUrl: chk.value });
                clearApiCache();
                savedTag = 'Backend URL saved';
                addToast({ tone: 'info', title: 'Endpoint Updated', message: `API requests now target ${chk.value}.` });
                runDiagnostics(true);
              },
            },
            el('label', { for: 'stp-api-url', className: 'stp-label' }, 'FastAPI Base URL'),
            el(
              'div',
              { className: 'stp-inputRow' },
              el('input', { id: 'stp-api-url', type: 'url', className: 'input-field mono', value: apiUrlInput, onInput: (e) => { apiUrlInput = e.target.value; } }),
              el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Apply URL'),
              el('button', { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => { apiUrlInput = DEFAULT_API_BASE_URL; updateSettings({ apiBaseUrl: DEFAULT_API_BASE_URL }); clearApiCache(); savedTag = 'Default URL restored'; runDiagnostics(true); } }, 'Default')
            ),
            apiUrlError ? el('span', { className: 'stp-inlineError' }, apiUrlError) : null
          ),
          el(
            'div',
            { className: 'stp-actionsRow' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: () => {
                  clearApiCache();
                  savedTag = 'API cache cleared';
                  addToast({ tone: 'info', title: 'Cache Cleared', message: 'In-memory API response cache purged.' });
                  render();
                },
              },
              iconEl('trash', { size: 13 }),
              el('span', null, 'Purge API Cache')
            )
          )
        )
      );
    }

    if (showSection('appearance')) {
      content.appendChild(
        el(
          'section',
          { className: 'surface-card stp-panel', 'aria-label': 'Appearance settings' },
          el('div', { className: 'stp-panelHeader' }, el('div', null, el('h2', { className: 'stp-panelTitle' }, 'Observatory Appearance'), el('p', { className: 'stp-panelSub' }, 'Switch between Twilight Observatory (Dark) and High-Contrast Daylight (Light)'))),
          el(
            'div',
            { className: 'stp-themeGrid' },
            el(
              'button',
              {
                type: 'button',
                className: `stp-themeOption ${settings.theme === 'dark' ? 'stp-themeOptionActive' : ''}`,
                onClick: () => { updateSettings({ theme: 'dark' }); savedTag = 'Dark theme applied'; onShellRefresh?.(); render(); },
              },
              el('div', { className: 'stp-themeTop' }, iconEl('moon', { size: 15, style: { color: 'var(--color-accent)' } }), el('strong', null, 'Twilight Slate (Dark)')),
              el('p', { className: 'stp-themeDesc' }, 'Low-glare navy slate calibrated for telemetry control rooms.')
            ),
            el(
              'button',
              {
                type: 'button',
                className: `stp-themeOption ${settings.theme === 'light' ? 'stp-themeOptionActive' : ''}`,
                onClick: () => { updateSettings({ theme: 'light' }); savedTag = 'Light theme applied'; onShellRefresh?.(); render(); },
              },
              el('div', { className: 'stp-themeTop' }, iconEl('sun', { size: 15, style: { color: 'var(--color-accent)' } }), el('strong', null, 'Heliostat Daylight (Light)')),
              el('p', { className: 'stp-themeDesc' }, 'Crisp white surface palette for sunlit field inspections.')
            )
          )
        )
      );
    }

    if (showSection('preferences')) {
      const pollSel = el(
        'select',
        {
          id: 'stp-poll',
          className: 'select-field',
          value: String(settings.pollingIntervalMs || 0),
          onChange: (e) => { updateSettings({ pollingIntervalMs: Number(e.target.value) }); savedTag = 'Polling preference saved'; render(); },
        },
        el('option', { value: '0' }, 'Manual Refresh Only (Off)'),
        el('option', { value: '30000' }, 'Every 30 seconds'),
        el('option', { value: '60000' }, 'Every 1 minute'),
        el('option', { value: '300000' }, 'Every 5 minutes')
      );
      pollSel.value = String(settings.pollingIntervalMs || 0);

      content.appendChild(
        el(
          'section',
          { className: 'surface-card stp-panel', 'aria-label': 'Telemetry preferences' },
          el('div', { className: 'stp-panelHeader' }, el('div', null, el('h2', { className: 'stp-panelTitle' }, 'Telemetry & Freshness Preferences'), el('p', { className: 'stp-panelSub' }, 'Configure staleness detection threshold and background polling'))),
          el(
            'div',
            { className: 'stp-row2' },
            el('div', { className: 'stp-field' }, el('label', { for: 'stp-poll', className: 'stp-label' }, 'Auto-Refresh Interval'), pollSel),
            el(
              'div',
              { className: 'stp-field' },
              el('label', { for: 'stp-fresh', className: 'stp-label' }, 'Reading Freshness Threshold (Hours)'),
              el('input', {
                id: 'stp-fresh',
                type: 'number',
                min: '1',
                max: '720',
                className: 'input-field mono',
                value: String(settings.readingFreshnessHours),
                onChange: (e) => {
                  const val = Math.max(1, Math.min(720, Number(e.target.value) || 24));
                  updateSettings({ readingFreshnessHours: val });
                  savedTag = 'Freshness threshold updated';
                  render();
                },
              })
            )
          ),
          el(
            'div',
            { className: 'stp-actionsRow' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: () => {
                  resetSettings();
                  apiUrlInput = getSettings().apiBaseUrl;
                  operatorInput = getSettings().operatorName;
                  savedTag = 'Default settings restored';
                  onShellRefresh?.();
                  addToast({ tone: 'info', title: 'Settings Reset', message: 'Restored default observatory preferences.' });
                  render();
                },
              },
              iconEl('refresh-cw', { size: 13 }),
              el('span', null, 'Reset All Defaults')
            )
          )
        )
      );
    }

    if (showSection('profile')) {
      content.appendChild(
        el(
          'section',
          { className: 'surface-card stp-panel', 'aria-label': 'Operator profile and HTTP Basic auth' },
          el('div', { className: 'stp-panelHeader' }, el('div', null, el('h2', { className: 'stp-panelTitle' }, 'Operator Profile & HTTP Basic Auth'), el('p', { className: 'stp-panelSub' }, 'Optional credentials stored in sessionStorage for protected FastAPI routes'))),
          el(
            'form',
            {
              className: 'stp-subBox',
              noValidate: true,
              onSubmit: (e) => {
                e.preventDefault();
                profileError = '';
                const tr = operatorInput.trim();
                if (!tr || tr.length > 60) { profileError = 'Operator display name must be 1–60 characters.'; render(); return; }
                updateSettings({ operatorName: tr });
                savedTag = 'Profile saved';
                addToast({ tone: 'success', title: 'Profile Updated', message: `Observatory operator set to ${tr}.` });
                render();
              },
            },
            el('label', { for: 'stp-op', className: 'stp-label' }, 'Operator Display Name'),
            el(
              'div',
              { className: 'stp-inputRow' },
              el('input', { id: 'stp-op', type: 'text', className: 'input-field', value: operatorInput, onInput: (e) => { operatorInput = e.target.value; } }),
              el('button', { type: 'submit', className: 'btn btn-secondary btn-sm' }, 'Save Name')
            ),
            profileError ? el('span', { className: 'stp-inlineError' }, profileError) : null
          ),
          el(
            'form',
            {
              className: 'stp-subBox',
              noValidate: true,
              onSubmit: (e) => {
                e.preventDefault();
                authError = '';
                const u = authUsername.trim();
                if (!u || !authPassword) { authError = 'Both username and password are required for HTTP Basic authentication.'; render(); return; }
                setStoredAuthCredentials(u, authPassword);
                authUsername = '';
                authPassword = '';
                authSummary = getAuthConfigSummary();
                clearApiCache();
                savedTag = 'Session credentials updated';
                addToast({ tone: 'success', title: 'HTTP Basic Auth Updated', message: `Credentials stored in sessionStorage for ${u}.` });
                render();
              },
            },
            el(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' } },
              el('span', { className: 'stp-label' }, 'Protected API Basic Authentication'),
              StatusIndicator({ tone: authSummary.configured ? 'success' : 'neutral', label: authSummary.configured ? `Configured (${authSummary.username || authSummary.source})` : 'Not Configured' })
            ),
            el(
              'div',
              { className: 'stp-row2' },
              el('input', { type: 'text', className: 'input-field', placeholder: 'API Username', value: authUsername, onInput: (e) => { authUsername = e.target.value; } }),
              el('input', { type: 'password', className: 'input-field', placeholder: 'API Password', value: authPassword, onInput: (e) => { authPassword = e.target.value; } })
            ),
            authError ? el('span', { className: 'stp-inlineError' }, authError) : null,
            el(
              'div',
              { className: 'stp-actionsRow' },
              el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Save Credentials'),
              authSummary.configured
                ? el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => { clearStoredAuthCredentials(); authSummary = getAuthConfigSummary(); clearApiCache(); savedTag = 'Session credentials cleared'; render(); } }, 'Clear Session Credentials')
                : null
            )
          )
        )
      );
    }

    page.appendChild(el('div', { className: 'stp-workspace' }, nav, content));
  };

  runDiagnostics(false);

  return {
    destroy: () => {
      destroyed = true;
    },
  };
}
