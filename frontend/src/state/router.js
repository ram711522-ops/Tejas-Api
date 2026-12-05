/**
 * Lightweight client-side hash router supporting all TEJAS routes and redirects.
 */

const routeListeners = new Set();

function parseHash() {
  const rawHash = window.location.hash || '#/';
  const cleaned = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  const [pathPart, searchPart = ''] = normalized.split('?');
  const pathname = pathPart === '/' ? '/' : pathPart.replace(/\/+$/, '') || '/';
  return {
    pathname,
    search: searchPart ? `?${searchPart}` : '',
    params: new URLSearchParams(searchPart),
  };
}

function resolveRedirects(loc) {
  const { pathname, search } = loc;
  if (pathname === '/signin') return `/`;
  if (pathname === '/generation') return `/historical${search}`;
  if (pathname === '/monitoring') return `/alerts${search}`;
  if (pathname === '/future-prediction') return `/forecasts${search}`;
  return null;
}

export function getLocation() {
  return parseHash();
}

export function hrefFor(to) {
  const clean = to.startsWith('/') ? to : `/${to}`;
  return `#${clean}`;
}

export function navigate(to, { replace = false } = {}) {
  const target = hrefFor(to);
  if (replace) {
    window.history.replaceState(null, '', target);
    notifyRoute();
  } else if (window.location.hash !== target) {
    window.location.hash = target;
  } else {
    notifyRoute();
  }
}

export function matchRoute(pathname) {
  if (pathname === '/') return { key: 'overview', params: {} };
  if (pathname === '/plants') return { key: 'plants', params: {} };
  if (pathname.startsWith('/plants/')) {
    const rest = pathname.slice('/plants/'.length);
    if (rest && !rest.includes('/')) {
      return { key: 'plant-details', params: { plantId: decodeURIComponent(rest) } };
    }
  }
  if (pathname === '/historical') return { key: 'historical', params: {} };
  if (pathname === '/readings') return { key: 'readings', params: {} };
  if (pathname === '/forecasts') return { key: 'forecasts', params: {} };
  if (pathname === '/site-suitability') return { key: 'site-suitability', params: {} };
  if (pathname === '/alerts') return { key: 'alerts', params: {} };
  if (pathname === '/comparison') return { key: 'comparison', params: {} };
  if (pathname === '/analytics') return { key: 'analytics', params: {} };
  if (pathname === '/settings') return { key: 'settings', params: {} };
  return null;
}

function notifyRoute() {
  const loc = parseHash();
  const redirectTarget = resolveRedirects(loc);
  if (redirectTarget) {
    navigate(redirectTarget, { replace: true });
    return;
  }
  const matched = matchRoute(loc.pathname);
  if (!matched) {
    navigate('/', { replace: true });
    return;
  }
  const fullLoc = { ...loc, routeKey: matched.key, routeParams: matched.params };
  for (const fn of routeListeners) {
    fn(fullLoc);
  }
}

export function subscribeRoute(fn) {
  routeListeners.add(fn);
  return () => routeListeners.delete(fn);
}

window.addEventListener('hashchange', notifyRoute);

export function initRouter() {
  if (!window.location.hash) {
    const p = window.location.pathname;
    if (p && p !== '/' && !p.endsWith('index.html')) {
      window.history.replaceState(null, '', `#${p}${window.location.search || ''}`);
    } else {
      window.history.replaceState(null, '', '#/');
    }
  }
  notifyRoute();
}
