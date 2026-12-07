import { el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { hrefFor, navigate } from '../state/router.js';

const FEATURES = [
  {
    code: 'A',
    title: 'Plant Management',
    icon: 'map-pin',
    route: '/plants',
    actionLabel: 'Open Plant Registration',
    description:
      'Register and manage solar plants with geographical coordinates, installed capacity and technical specifications. Each plant receives a unique automatically generated Plant ID.',
  },
  {
    code: 'B',
    title: 'Future Power Prediction',
    icon: 'zap',
    route: '/forecasts',
    actionLabel: 'Open Future Prediction',
    description:
      'Use weather forecasts from Open-Meteo and a trained Support Vector Regression (SVR) model to estimate future solar power generation. View hourly predictions, a 24-hour generation curve and peak generation time.',
  },
  {
    code: 'C',
    title: 'Solar Site Recommendation',
    icon: 'compass',
    route: '/site-suitability',
    actionLabel: 'Open Site Recommendation',
    description:
      "Evaluate candidate solar development locations across Telangana using the platform's existing site-suitability calculations. Explore ranked recommendations on an interactive map.",
    note: 'Preliminary screening evaluations only — not guaranteed land, grid, or legal suitability.',
  },
];

const WORKFLOW_STEPS = [
  {
    step: 'STEP 1 — REGISTER',
    icon: 'map-pin',
    route: '/plants',
    description:
      'The user registers a solar plant, enters its technical details and selects its geographical location. TEJAS automatically generates a unique Plant ID.',
  },
  {
    step: 'STEP 2 — PREDICT',
    icon: 'trending-up',
    route: '/forecasts',
    description:
      'TEJAS retrieves weather forecasts for the plant location from Open-Meteo. The backend prepares the six required ML features and passes them to the existing trained SVR model. The platform displays future power predictions and a 24-hour generation curve.',
  },
  {
    step: 'STEP 3 — RECOMMEND',
    icon: 'compass',
    route: '/site-suitability',
    description:
      'The user selects a Telangana district and desired capacity. TEJAS evaluates candidate locations using its existing suitability calculations and displays ranked recommendations on the map.',
  },
];

const TECH_STACK = [
  { label: 'Frontend', value: 'HTML, CSS and JavaScript', icon: 'layers' },
  { label: 'Backend', value: 'Python and FastAPI', icon: 'server' },
  { label: 'Machine Learning', value: 'Scikit-learn SVR', icon: 'cpu' },
  { label: 'Weather', value: 'Open-Meteo API', icon: 'sun' },
  { label: 'Database', value: 'MySQL', icon: 'database' },
  { label: 'Visualisation', value: 'Interactive charts and maps', icon: 'bar-chart-3' },
];

export function mountOverviewPage(container) {
  const page = el('div', { className: 'ovh-root' });

  // 1. What is TEJAS?
  page.appendChild(
    el(
      'section',
      { className: 'surface-card ovh-hero' },
      el(
        'div',
        { className: 'ovh-heroTop' },
        el(
          'div',
          { className: 'ovh-heroBadge' },
          iconEl('sun', { size: 15 }),
          el('span', null, 'SOLAR INTELLIGENCE PLATFORM')
        ),
        el('h1', { className: 'ovh-heroTitle' }, 'What is TEJAS?'),
        el(
          'p',
          { className: 'ovh-heroDesc' },
          'TEJAS is a solar intelligence platform designed to simplify solar plant management, forecast future power generation and identify promising locations for solar development.'
        ),
        el(
          'div',
          { className: 'ovh-heroActions' },
          el(
            'a',
            {
              href: hrefFor('/plants'),
              className: 'btn btn-primary',
              onClick: (e) => { e.preventDefault(); navigate('/plants'); },
            },
            iconEl('map-pin', { size: 15 }),
            el('span', null, 'Register a Plant')
          ),
          el(
            'a',
            {
              href: hrefFor('/forecasts'),
              className: 'btn btn-secondary',
              onClick: (e) => { e.preventDefault(); navigate('/forecasts'); },
            },
            iconEl('zap', { size: 15 }),
            el('span', null, 'Predict Power')
          ),
          el(
            'a',
            {
              href: hrefFor('/site-suitability'),
              className: 'btn btn-secondary',
              onClick: (e) => { e.preventDefault(); navigate('/site-suitability'); },
            },
            iconEl('compass', { size: 15 }),
            el('span', null, 'Explore Telangana Sites')
          )
        )
      )
    )
  );

  // 2. What Does TEJAS Do?
  page.appendChild(
    el(
      'section',
      { className: 'ovh-section' },
      el(
        'div',
        { className: 'ovh-sectionHeader' },
        el('span', { className: 'eyebrow' }, 'CORE CAPABILITIES'),
        el('h2', { className: 'ovh-sectionTitle' }, 'What Does TEJAS Do?')
      ),
      el(
        'div',
        { className: 'ovh-featureGrid' },
        ...FEATURES.map((f) =>
          el(
            'article',
            { className: 'surface-card ovh-featureCard' },
            el(
              'div',
              { className: 'ovh-cardHead' },
              el('div', { className: 'ovh-iconBadge' }, iconEl(f.icon, { size: 18 })),
              el('span', { className: 'ovh-codeTag' }, `FEATURE ${f.code}`)
            ),
            el('h3', { className: 'ovh-cardTitle' }, `${f.code}. ${f.title}`),
            el('p', { className: 'ovh-cardDesc' }, f.description),
            f.note
              ? el(
                  'div',
                  { className: 'ovh-noteBanner', role: 'note' },
                  iconEl('info', { size: 14 }),
                  el('span', null, f.note)
                )
              : null,
            el(
              'a',
              {
                href: hrefFor(f.route),
                className: 'ovh-cardLink',
                onClick: (e) => { e.preventDefault(); navigate(f.route); },
              },
              el('span', null, f.actionLabel),
              iconEl('arrow-right', { size: 14 })
            )
          )
        )
      )
    )
  );

  // 3. How Does TEJAS Work?
  const workflowNodes = [];
  WORKFLOW_STEPS.forEach((item, index) => {
    workflowNodes.push(
      el(
        'article',
        { className: 'surface-card ovh-stepCard' },
        el(
          'div',
          { className: 'ovh-stepHead' },
          el('div', { className: 'ovh-iconBadge' }, iconEl(item.icon, { size: 18 })),
          el('span', { className: 'ovh-stepBadge' }, item.step)
        ),
        el('p', { className: 'ovh-cardDesc' }, item.description)
      )
    );
    if (index < WORKFLOW_STEPS.length - 1) {
      workflowNodes.push(
        el(
          'div',
          { className: 'ovh-stepConnector', 'aria-hidden': 'true' },
          iconEl('arrow-right', { size: 18 })
        )
      );
    }
  });

  page.appendChild(
    el(
      'section',
      { className: 'ovh-section' },
      el(
        'div',
        { className: 'ovh-sectionHeader' },
        el('span', { className: 'eyebrow' }, 'PLATFORM WORKFLOW'),
        el('h2', { className: 'ovh-sectionTitle' }, 'How Does TEJAS Work?')
      ),
      el('div', { className: 'ovh-workflowRow' }, ...workflowNodes),
      el(
        'div',
        { className: 'ovh-disclaimerBar', role: 'note' },
        iconEl('info', { size: 15 }),
        el(
          'span',
          null,
          'Preliminary Evaluation Notice: Site suitability scores and candidate zone rankings across Telangana are preliminary screening evaluations derived from solar resource, terrain, and infrastructure indicators, not guaranteed land or grid-connection suitability.'
        )
      )
    )
  );

  // 4. Technology Behind TEJAS
  page.appendChild(
    el(
      'section',
      { className: 'surface-card ovh-techSection' },
      el(
        'div',
        { className: 'ovh-sectionHeader' },
        el('span', { className: 'eyebrow' }, 'ARCHITECTURE'),
        el('h2', { className: 'ovh-sectionTitle' }, 'Technology Behind TEJAS')
      ),
      el(
        'div',
        { className: 'ovh-techGrid' },
        ...TECH_STACK.map((tech) =>
          el(
            'div',
            { className: 'ovh-techItem' },
            el('div', { className: 'ovh-techIcon' }, iconEl(tech.icon, { size: 16 })),
            el(
              'div',
              null,
              el('div', { className: 'ovh-techLabel' }, tech.label),
              el('div', { className: 'ovh-techValue' }, tech.value)
            )
          )
        )
      )
    )
  );

  container.appendChild(page);
  return { destroy: () => {} };
}
