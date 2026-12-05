import { el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { formatRelativeTime, formatTimestamp } from '../../utils/date.js';

const EVENT_CONFIG = {
  plant: { icon: 'cpu', cls: 'af-iconReading' },
  alert: { icon: 'alert-triangle', cls: 'af-iconAlert' },
  resolved: { icon: 'check-circle', cls: 'af-iconResolved' },
  forecast: { icon: 'zap', cls: 'af-iconForecast' },
  reading: { icon: 'activity', cls: 'af-iconReading' },
};

export function ActivityFeed({ events = [] }) {
  return el(
    'section',
    { className: 'surface-card af-panel', 'aria-label': 'Recent Activity' },
    el(
      'div',
      { className: 'af-header' },
      el('h2', { className: 'af-title' }, 'Recent Activity'),
      el('span', { style: { fontSize: '11px', color: 'var(--text-muted)' } }, 'Latest recorded system events')
    ),
    events.length === 0
      ? el(
          'p',
          { style: { fontSize: '13px', color: 'var(--text-muted)' } },
          'No recorded readings, forecasts, or alert events yet.'
        )
      : el(
          'div',
          { className: 'af-list' },
          ...events.map((event) => {
            const cfg = EVENT_CONFIG[event.type] || EVENT_CONFIG.reading;
            return el(
              'div',
              { className: 'af-item' },
              el('div', { className: `af-iconWrap ${cfg.cls}` }, iconEl(cfg.icon, { size: 14 })),
              el(
                'div',
                { className: 'af-content' },
                el('div', { className: 'af-itemTitle' }, event.title),
                el('div', { className: 'af-itemDetail' }, event.detail)
              ),
              el(
                'span',
                { className: 'af-time', title: formatTimestamp(event.timestamp) },
                formatRelativeTime(event.timestamp)
              )
            );
          })
        )
  );
}
