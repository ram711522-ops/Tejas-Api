import { clearEl, el, svgEl } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { hrefFor, navigate } from '../../state/router.js';
import { getSettings, toggleTheme } from '../../state/store.js';
import { createBackendStatus } from './BackendStatus.js';

const NAV_ITEMS = [
  { code: '00', to: '/', label: 'Overview', icon: 'sun' },
  { code: '01', to: '/plants', label: 'Plant Registration', icon: 'cpu' },
  { code: '02', to: '/forecasts', label: 'Future Prediction', icon: 'calendar-clock' },
  { code: '03', to: '/site-suitability', label: 'Site Recommendation', icon: 'compass' },
];

function isModuleActive(item, pathname) {
  if (item.to === '/') return pathname === '/';
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

function buildSolarEmblem() {
  const svg = svgEl('svg', { width: 32, height: 32, viewBox: '0 0 32 32' });
  svg.appendChild(svgEl('circle', { cx: 16, cy: 16, r: 13, fill: 'none', stroke: 'rgba(245, 158, 11, 0.35)', 'stroke-width': 1, 'stroke-dasharray': '3 3', class: 'cn-emblemRing' }));
  svg.appendChild(svgEl('circle', { cx: 16, cy: 16, r: 6, fill: '#f59e0b' }));
  svg.appendChild(svgEl('circle', { cx: 16, cy: 16, r: 9.5, fill: 'none', stroke: '#f59e0b', 'stroke-opacity': '0.4' }));
  return el('div', { className: 'cn-solarEmblem', 'aria-hidden': 'true' }, svg);
}

export function createCommandNav() {
  const container = el('div');
  const backendStatus = createBackendStatus();
  let currentPath = '/';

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
            onClick: (e) => { e.preventDefault(); navigate('/'); },
          },
          buildSolarEmblem(),
          el('div', null, el('span', { className: 'cn-brandName' }, 'TEJAS'), el('span', { className: 'cn-brandTag' }, 'SOLAR INTELLIGENCE'))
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
              onClick: (e) => { e.preventDefault(); navigate(item.to); },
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
        backendStatus.element,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            'aria-label': 'Toggle color theme',
            title: settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
            onClick: () => { toggleTheme(); render(); },
          },
          iconEl(settings.theme === 'dark' ? 'sun' : 'moon', { size: 15 })
        )
      )
    );

    const dock = el(
      'nav',
      { className: 'cn-mobileDock', 'aria-label': 'Mobile navigation' },
      ...NAV_ITEMS.map((item) => {
        const active = isModuleActive(item, currentPath);
        return el(
          'a',
          {
            href: hrefFor(item.to),
            className: `cn-dockLink ${active ? 'cn-dockLinkActive' : ''}`,
            onClick: (e) => { e.preventDefault(); navigate(item.to); },
          },
          iconEl(item.icon, { size: 18 }),
          el('span', null, item.label)
        );
      })
    );

    container.append(header, dock);
  };

  return {
    element: container,
    setPath: (pathname) => {
      currentPath = pathname;
      render();
    },
    destroy: () => backendStatus.destroy(),
  };
}
