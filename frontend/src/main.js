import { clearEl, el } from './utils/dom.js';
import { iconEl } from './utils/icons.js';
import { initRouter, subscribeRoute } from './state/router.js';
import { subscribeSystemHealth } from './api/systemApi.js';
import { createCommandNav } from './components/layout/CommandNav.js';
import { mountToastContainer } from './components/feedback/Feedback.js';

import { mountOverviewPage } from './pages/OverviewPage.js';
import { mountPlantsPage } from './pages/PlantsPage.js';
import { mountForecastsPage } from './pages/ForecastsPage.js';
import { mountSiteSuitabilityPage } from './pages/SiteSuitabilityPage.js';

const PAGE_MOUNTERS = {
  overview: mountOverviewPage,
  plants: mountPlantsPage,
  forecasts: mountForecastsPage,
  suitability: mountSiteSuitabilityPage,
};

function bootstrap() {
  const root = document.getElementById('root');
  if (!root) return;
  clearEl(root);

  const shell = el('div', { className: 'app-shell' });
  const navCtrl = createCommandNav();
  const mainColumn = el('div', { className: 'app-main-column' });
  const mainEl = el('main', { className: 'app-content' });
  const demoNotice = el(
    'div',
    { className: 'demo-noticeBanner', role: 'note' },
    iconEl('info', { size: 14 }),
    el('span', null, 'Public Demo: Changes are visible to all visitors. Demo records may be modified or deleted by anyone.')
  );
  const pageContainer = el('div', { className: 'app-page-stack page-enter' });

  mainEl.append(demoNotice, pageContainer);
  mainColumn.appendChild(mainEl);
  shell.appendChild(navCtrl.element);
  shell.appendChild(mainColumn);
  root.appendChild(shell);

  subscribeSystemHealth((ev) => {
    if (ev?.data && ev.data.public_demo_mode === false) {
      demoNotice.style.display = 'none';
    } else if (ev?.data && ev.data.public_demo_mode === true) {
      demoNotice.style.display = '';
    }
  });

  mountToastContainer(root);

  let currentPageCtrl = null;

  subscribeRoute((loc) => {
    navCtrl.setPath(loc.pathname);

    if (currentPageCtrl && typeof currentPageCtrl.destroy === 'function') {
      currentPageCtrl.destroy();
      currentPageCtrl = null;
    }

    clearEl(pageContainer);
    const mountFn = PAGE_MOUNTERS[loc.routeKey] || mountOverviewPage;
    currentPageCtrl = mountFn(pageContainer, {
      pathname: loc.pathname,
      searchParams: loc.params,
      routeParams: loc.routeParams,
    });

    window.scrollTo(0, 0);
  });

  initRouter();
}

bootstrap();
