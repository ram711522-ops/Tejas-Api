import { el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { EmptyState, LoadingState } from '../feedback/Feedback.js';

export function DataTable({
  columns,
  rows,
  loading = false,
  rowKey = (row, idx) => row.id ?? row.plant_id ?? idx,
  rowClassName,
  emptyTitle = 'No records found',
  emptyDescription,
  pagination = null,
}) {
  if (loading) {
    return LoadingState({ variant: 'skeleton', rows: 5 });
  }

  if (!rows || rows.length === 0) {
    return EmptyState({ title: emptyTitle, description: emptyDescription });
  }

  return el(
    'div',
    { className: 'surface-card dt-wrapper' },
    el(
      'div',
      { className: 'dt-scrollArea' },
      el(
        'table',
        { className: 'dt-table' },
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            ...columns.map((col) =>
              el('th', { className: col.align === 'right' ? 'dt-alignRight' : undefined }, col.label)
            )
          )
        ),
        el(
          'tbody',
          null,
          ...rows.map((row, rowIndex) =>
            el(
              'tr',
              {
                dataset: { rowKey: String(rowKey(row, rowIndex)) },
                className: rowClassName ? rowClassName(row, rowIndex) : undefined,
              },
              ...columns.map((col) => {
                const alignCls = col.align === 'right' ? 'dt-alignRight' : '';
                const typeCls = col.mono ? 'mono' : col.numeric ? 'tabular-nums' : '';
                const rendered = col.render ? col.render(row) : row[col.key] ?? '—';
                return el('td', { className: `${alignCls} ${typeCls}`.trim() }, rendered);
              })
            )
          )
        )
      )
    ),
    pagination
      ? el(
          'div',
          { className: 'dt-pagination' },
          el('span', { className: 'tabular-nums' }, `Showing ${pagination.skip + 1}–${pagination.skip + rows.length}`),
          el(
            'div',
            { className: 'dt-pageButtons' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                disabled: pagination.skip === 0,
                onClick: pagination.onPrev,
              },
              iconEl('chevron-left', { size: 14 }),
              el('span', null, 'Prev')
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                disabled: !pagination.hasMore,
                onClick: pagination.onNext,
              },
              el('span', null, 'Next'),
              iconEl('chevron-right', { size: 14 })
            )
          )
        )
      : null
  );
}
