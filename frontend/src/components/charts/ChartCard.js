import { el } from '../../utils/dom.js';
import { EmptyState, ErrorState, LoadingState } from '../feedback/Feedback.js';

export function ChartCard({
  title,
  subtitle,
  actions = null,
  loading = false,
  error = null,
  isEmpty = false,
  emptyTitle = 'No chart data available',
  emptyDescription = 'Adjust filters or wait for telemetry records.',
  onRetry,
  height = 290,
  children = null,
}) {
  let bodyContent;
  if (loading) {
    bodyContent = LoadingState({ variant: 'chart', message: 'Rendering telemetry series...' });
  } else if (error) {
    bodyContent = ErrorState({ title: 'Unable to render chart', error, onRetry });
  } else if (isEmpty) {
    bodyContent = EmptyState({ title: emptyTitle, description: emptyDescription });
  } else {
    bodyContent = children;
  }

  return el(
    'section',
    { className: 'surface-card cc-card' },
    el(
      'div',
      { className: 'cc-header' },
      el(
        'div',
        null,
        el('h2', { className: 'cc-title' }, title),
        subtitle ? el('p', { className: 'cc-subtitle' }, subtitle) : null
      ),
      actions ? el('div', null, actions) : null
    ),
    el('div', { className: 'cc-body', style: { minHeight: `${height}px` } }, bodyContent)
  );
}
