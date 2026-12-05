import { clearEl, el, svgEl } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { hrefFor, navigate } from '../../state/router.js';
import { getSettings, toggleTheme } from '../../state/store.js';
import { createBackendStatus } from './BackendStatus.js';
import { createCommandPalette } from './CommandPalette.js';

const NAV_ITEMS = [
  { code: '01', to: '/', label: 'Overview', icon: 'layout-dashboard', end: true },
  { code: '02', to: '/plants', label: 'Solar Plants', icon: 'cpu', matchPrefixes: ['/plants'] },
  { code: '03', to: '/historical', label: 'Generation', icon: 'calendar-days', matchPrefixes: ['/historical', '/readings', '/generation'] },
  { code: '04', to: '/forecasts', label: 'Forecasts', icon: 'calendar-clock', matchPrefixes: ['/forecasts', '/future-prediction'] },
  { code: '05', to: '/site-suitability', label: 'Site Suitability', icon: 'compass', matchPrefixes: ['/site-suitability'] },
  { code: '06', to: '/alerts', label: 'Monitoring & Analytics', icon: 'bar-chart-3', matchPrefixes: ['/alerts', '/comparison', '/analytics', '/monitoring'] },
];

const MOBILE_PRIMARY = NAV_ITEMS.slice(0, 4);

const MOBILE_MORE_ITEMS = [
  { to: '/site-suitability', label: 'Site Suitability', icon: 'compass' },
  { to: '/historical', label: 'Historical Generation', icon: 'calendar-days' },
  { to: '/readings', label: 'Actual Readings', icon: 'activity' },
  { to: '/comparison', label: 'Comparison', icon: 'git-compare' },
  { to: '/alerts', label: 'Alerts', icon: 'alert-triangle' },
  { to: '/analytics', label: 'Analytics', icon: 'bar-chart-3' },
  { to: '/settings', label: 'Settings', icon: 'sliders' },
];

function isModuleActive(item, pathname) {
  if (item.end) return pathname === '/';
  const prefixes = item.matchPrefixes || [item.to];
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function buildSolarEmblem() {
  const svg = svgEl('svg', { width: 32, height: 32, viewBox: '0 0 32 32' });
  svg.appendChild(
    svgEl('circle', {
      cx: 16,
      cy: 16,
      r: 13,
      fill: 'none',
      stroke: 'rgba(245, 158, 11, 0.35)',
      'stroke-width': 1,
      'stroke-dasharray': '3 3',
      class: 'cn-emblemRing',
    })
  );
  svg.appendChild(svgEl('circle', { cx: 16, cy: 16, r: 6, fill: '#f59e0b' }));
  svg.appendChild(svgEl('circle', { cx: 16, cy: 16, r: 9.5, fill: 'none', stroke: '#f59e0b', 'stroke-opacity': '0.4' }));
  return el('div', { className: 'cn-solarEmblem', 'aria-hidden': 'true' }, svg);
}

export function createCommandNav() {
  const container = el('div');
  const backendStatus = createBackendStatus();
  const palette = createCommandPalette();

  let currentPath = '/';
  let moreOpen = false;

  const render = () => {
    clearEl(container);
    const settings = getSettings();

    const header = el(
      'header',
      { className: 'cn-ribbon' },
      el(
        'div',
        { className: 'cn-brandCluster' },
        el(
          'a',
          {
            href: hrefFor('/'),
            className: 'cn-brandLink',
            onClick: (e) => {
              e.preventDefault();
              navigate('/');
            },
          },
          buildSolarEmblem(),
          el(
            'div',
            null,
            el('span', { className: 'cn-brandName' }, 'TEJAS'),
            el('span', { className: 'cn-brandTag' }, 'SOLAR INTELLIGENCE')
          )
        )
      ),
      el(
        'nav',
        { className: 'cn-navRail', 'aria-label': 'Primary navigation' },
        ...NAV_ITEMS.map((item) => {
          const active = isModuleActive(item, currentPath);
          return el(
            'a',
            {
              href: hrefFor(item.to),
              className: `cn-navItem ${active ? 'cn-navItemActive' : ''}`,
              'aria-current': active ? 'page' : undefined,
              onClick: (e) => {
                e.preventDefault();
                navigate(item.to);
              },
            },
            el('span', { className: 'cn-navCode' }, item.code),
            iconEl(item.icon, { size: 14 }),
            el('span', null, item.label)
          );
        })
      ),
      el(
        'div',
        { className: 'cn-rightCluster' },
        el(
          'button',
          {
            type: 'button',
            className: 'cn-cmdBtn',
            'aria-label': 'Open command search',
            title: 'Search pages and solar plants (Ctrl+K)',
            onClick: () => palette.open(),
          },
          iconEl('search', { size: 13 }),
          el('span', { className: 'cn-cmdLabel' }, 'Search'),
          el('span', { className: 'cn-kbd' }, 'Ctrl K')
        ),
        backendStatus.element,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            'aria-label': 'Toggle color theme',
            title: settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
            onClick: () => {
              toggleTheme();
              render();
            },
          },
          iconEl(settings.theme === 'dark' ? 'sun' : 'moon', { size: 15 })
        )
      )
    );

    const dock = el(
      'nav',
      { className: 'cn-mobileDock', 'aria-label': 'Mobile navigation' },
      ...MOBILE_PRIMARY.map((item) => {
        const active = isModuleActive(item, currentPath);
        return el(
          'a',
          {
            href: hrefFor(item.to),
            className: `cn-dockLink ${active ? 'cn-dockLinkActive' : ''}`,
            onClick: (e) => {
              e.preventDefault();
              moreOpen = false;
              navigate(item.to);
            },
          },
          iconEl(item.icon, { size: 18 }),
          el('span', null, item.label)
        );
      }),
      el(
        'button',
        {
          type: 'button',
          className: `cn-dockLink ${moreOpen ? 'cn-dockLinkActive' : ''}`,
          'aria-label': 'More navigation routes',
          onClick: () => {
            moreOpen = !moreOpen;
            render();
          },
        },
        iconEl(moreOpen ? 'x' : 'menu', { size: 18 }),
        el('span', null, 'More')
      )
    );

    container.appendChild(header);
    container.appendChild(dock);

    if (moreOpen) {
      const sheetBackdrop = el(
        'div',
        {
          className: 'cn-moreSheetBackdrop',
          onClick: (e) => {
            if (e.target === sheetBackdrop) {
              moreOpen = false;
              render();
            }
          },
        },
        el(
          'div',
          { className: 'cn-moreSheet', role: 'dialog', 'aria-label': 'Additional views' },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            el('span', { className: 'eyebrow' }, 'TEJAS Modules'),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                'aria-label': 'Close navigation menu',
                onClick: () => {
                  moreOpen = false;
                  render();
                },
              },
              iconEl('x', { size: 15 })
            )
          ),
          ...MOBILE_MORE_ITEMS.map((item) =>
            el(
              'a',
              {
                href: hrefFor(item.to),
                className: 'btn btn-secondary',
                style: { justifyContent: 'flex-start' },
                onClick: (e) => {
                  e.preventDefault();
                  moreOpen = false;
                  navigate(item.to);
                },
              },
              iconEl(item.icon, { size: 15 }),
              el('span', null, item.label)
            )
          )
        )
      );
      container.appendChild(sheetBackdrop);
    }

    container.appendChild(palette.element);
  };

  const handleKey = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.toggle();
    } else if (e.key === 'Escape') {
      palette.close();
      if (moreOpen) {
        moreOpen = false;
        render();
      }
    }
  };
  window.addEventListener('keydown', handleKey);

  return {
    element: container,
    setPath: (pathname) => {
      currentPath = pathname;
      moreOpen = false;
      render();
    },
    destroy: () => {
      window.removeEventListener('keydown', handleKey);
      backendStatus.destroy();
    },
  };
}
