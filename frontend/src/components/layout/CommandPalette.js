import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { listPlants } from '../../api/plantsApi.js';
import { navigate } from '../../state/router.js';

const STATIC_COMMANDS = [
  { id: 'overview', label: 'Overview', sub: 'Overall fleet solar summary & live status', to: '/', icon: 'layout-dashboard' },
  { id: 'plants', label: 'Solar Plants', sub: 'Add, edit, delete and inspect registered plants', to: '/plants', icon: 'cpu' },
  { id: 'historical', label: 'Historical Generation', sub: 'Select a plant and date to view hourly generation', to: '/historical', icon: 'calendar-days' },
  { id: 'readings', label: 'Actual Readings', sub: 'Record, filter and manage measured plant readings', to: '/readings', icon: 'activity' },
  { id: 'forecasts', label: 'Forecasts', sub: 'Generate future solar predictions and manage saved forecasts', to: '/forecasts', icon: 'calendar-clock' },
  { id: 'site-suitability', label: 'Solar Site Suitability & Recommendations', sub: 'Screen Indian states and districts for potential solar plant locations', to: '/site-suitability', icon: 'compass' },
  { id: 'alerts', label: 'Monitoring Alerts', sub: 'Review, acknowledge and resolve operational deviation alerts', to: '/alerts', icon: 'alert-triangle' },
  { id: 'comparison', label: 'Prediction vs Actual Comparison', sub: 'Compare saved forecasts against actual plant readings', to: '/comparison', icon: 'git-compare' },
  { id: 'analytics', label: 'Analytics', sub: 'View fleet performance, forecast accuracy and weather correlation', to: '/analytics', icon: 'bar-chart-3' },
  { id: 'settings', label: 'Settings & Connection', sub: 'Configure backend API URL, credentials, theme and telemetry freshness', to: '/settings', icon: 'sliders' },
];

export function createCommandPalette() {
  let open = false;
  let query = '';
  let plants = [];

  const root = el('div');

  const renderList = (listContainer) => {
    clearEl(listContainer);
    const q = query.trim().toLowerCase();
    const routes = STATIC_COMMANDS.filter(
      (cmd) => !q || cmd.label.toLowerCase().includes(q) || cmd.sub.toLowerCase().includes(q)
    );
    const plantItems = plants
      .filter(
        (p) => !q || p.plant_id.toLowerCase().includes(q) || p.plant_name.toLowerCase().includes(q)
      )
      .slice(0, 6)
      .map((p) => ({
        id: `plant-${p.plant_id}`,
        label: p.plant_name,
        sub: `${p.plant_id} • ${p.installed_capacity_mw} MW`,
        to: `/plants/${encodeURIComponent(p.plant_id)}`,
        icon: 'cpu',
      }));

    const go = (to) => {
      close();
      navigate(to);
    };

    if (routes.length > 0) {
      listContainer.appendChild(el('div', { className: 'cp-groupLabel' }, 'Platform Views'));
      for (const cmd of routes) {
        listContainer.appendChild(
          el(
            'button',
            { type: 'button', className: 'cp-item', onClick: () => go(cmd.to) },
            el(
              'div',
              { className: 'cp-itemLeft' },
              iconEl(cmd.icon, { size: 15, className: 'cp-itemIcon' }),
              el(
                'div',
                null,
                el('div', { style: { fontSize: '13px', fontWeight: 600 } }, cmd.label),
                el('div', { className: 'cp-itemSub' }, cmd.sub)
              )
            ),
            iconEl('arrow-right', { size: 13, style: { color: 'var(--text-muted)' } })
          )
        );
      }
    }

    if (plantItems.length > 0) {
      listContainer.appendChild(el('div', { className: 'cp-groupLabel' }, 'Registered Plants'));
      for (const item of plantItems) {
        listContainer.appendChild(
          el(
            'button',
            { type: 'button', className: 'cp-item', onClick: () => go(item.to) },
            el(
              'div',
              { className: 'cp-itemLeft' },
              iconEl(item.icon, { size: 15, className: 'cp-itemIcon' }),
              el(
                'div',
                null,
                el('div', { style: { fontSize: '13px', fontWeight: 600 } }, item.label),
                el('div', { className: 'mono cp-itemSub' }, item.sub)
              )
            ),
            iconEl('arrow-right', { size: 13, style: { color: 'var(--text-muted)' } })
          )
        );
      }
    }

    if (routes.length === 0 && plantItems.length === 0) {
      listContainer.appendChild(el('div', { className: 'cp-empty' }, 'No matching views or plants found.'));
    }
  };

  const render = () => {
    clearEl(root);
    if (!open) return;

    const listContainer = el('div', { className: 'cp-list' });
    const input = el('input', {
      type: 'text',
      className: 'cp-input',
      placeholder: 'Search page or solar plant...',
      value: query,
      onInput: (e) => {
        query = e.target.value;
        renderList(listContainer);
      },
    });

    const backdrop = el(
      'div',
      {
        className: 'cp-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Command palette',
        onClick: (e) => {
          if (e.target === backdrop) close();
        },
      },
      el(
        'div',
        { className: 'cp-palette' },
        el(
          'div',
          { className: 'cp-inputRow' },
          iconEl('search', { size: 16, style: { color: 'var(--color-accent)' } }),
          input,
          el('span', { className: 'cp-escTag' }, 'ESC')
        ),
        listContainer
      )
    );

    renderList(listContainer);
    root.appendChild(backdrop);
    queueMicrotask(() => input.focus());
  };

  const openPalette = () => {
    open = true;
    query = '';
    render();
    listPlants()
      .then((list) => {
        plants = Array.isArray(list) ? list : [];
        if (open) {
          const listEl = root.querySelector('.cp-list');
          if (listEl) renderList(listEl);
        }
      })
      .catch(() => {
        plants = [];
      });
  };

  const close = () => {
    if (!open) return;
    open = false;
    render();
  };

  const toggle = () => (open ? close() : openPalette());

  return {
    element: root,
    open: openPalette,
    close,
    toggle,
  };
}
