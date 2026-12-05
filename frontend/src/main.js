import { clearEl, el } from './utils/dom.js';
import { initRouter, subscribeRoute } from './state/router.js';
import { createCommandNav } from './components/layout/CommandNav.js';
import { mountToastContainer } from './components/feedback/Feedback.js';

import { mountOverviewDashboardPage } from './pages/OverviewDashboardPage.js';
import { mountPlantsPage } from './pages/PlantsPage.js';
import { mountPlantDetailsPage } from './pages/PlantDetailsPage.js';
import { mountHistoricalGenerationPage } from './pages/HistoricalGenerationPage.js';
import { mountActualReadingsPage } from './pages/ActualReadingsPage.js';
import { mountForecastsPage } from './pages/ForecastsPage.js';
import { mountComparisonPage } from './pages/ComparisonPage.js';
import { mountAnalyticsPage } from './pages/AnalyticsPage.js';
import { mountAlertsPage } from './pages/AlertsPage.js';
import { mountSiteSuitabilityPage } from './pages/SiteSuitabilityPage.js';
import { mountSettingsPage } from './pages/SettingsPage.js';

const PAGE_MOUNTERS = {
  overview: mountOverviewDashboardPage,
  plants: mountPlantsPage,
  'plant-details': mountPlantDetailsPage,
  historical: mountHistoricalGenerationPage,
  readings: mountActualReadingsPage,
  forecasts: mountForecastsPage,
  comparison: mountComparisonPage,
  analytics: mountAnalyticsPage,
  alerts: mountAlertsPage,
  'site-suitability': mountSiteSuitabilityPage,
  settings: mountSettingsPage,
};

function bootstrap() {
  const root = document.getElementById('root');
  if (!root) return;
  clearEl(root);

  const shell = el('div', { className: 'app-shell' });
  const navCtrl = createCommandNav();
  const mainColumn = el('div', { className: 'app-main-column' });
  const mainEl = el('main', { className: 'app-content' });
  const pageContainer = el('div', { className: 'app-page-stack page-enter' });

  mainEl.appendChild(pageContainer);
  mainColumn.appendChild(mainEl);
  shell.appendChild(navCtrl.element);
  shell.appendChild(mainColumn);
  root.appendChild(shell);

  mountToastContainer(root);

  let currentPageCtrl = null;
  let lastRouteKey = '';

  subscribeRoute((loc) => {
    navCtrl.setPath(loc.pathname);

    if (currentPageCtrl && typeof currentPageCtrl.destroy === 'function') {
      currentPageCtrl.destroy();
      currentPageCtrl = null;
    }

    clearEl(pageContainer);
    // Retrigger subtle page transition on route change
    if (lastRouteKey !== `${loc.routeKey}:${loc.pathname}`) {
      pageContainer.classList.remove('page-enter');
      void pageContainer.offsetWidth;
      pageContainer.classList.add('page-enter');
      lastRouteKey = `${loc.routeKey}:${loc.pathname}`;
    }

    const mountFn = PAGE_MOUNTERS[loc.routeKey] || mountOverviewDashboardPage;
    currentPageCtrl = mountFn(pageContainer, {
      pathname: loc.pathname,
      searchParams: loc.params,
      routeParams: loc.routeParams,
      onShellRefresh: () => navCtrl.setPath(loc.pathname),
    });

    window.scrollTo(0, 0);
  });

  initRouter();
}

bootstrap();
