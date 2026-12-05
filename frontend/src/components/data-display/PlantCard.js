import { el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { formatTimestamp } from '../../utils/date.js';
import { PLANT_STATUS, PLANT_STATUS_TONE } from '../../utils/dashboardSelectors.js';
import { hrefFor, navigate } from '../../state/router.js';
import { SolarOrientationDial } from './SolarOrientationDial.js';
import { StatusIndicator } from './StatusIndicator.js';

const STRIPE_CLASS = {
  [PLANT_STATUS.DATA_AVAILABLE]: 'pc-stripeProducing',
  [PLANT_STATUS.STALE_DATA]: 'pc-stripeWarning',
  [PLANT_STATUS.CONNECTION_OFFLINE]: 'pc-stripeOffline',
};

export function PlantCard({
  plant,
  currentPowerKw,
  latestReadingTimestamp = null,
  status = PLANT_STATUS.AWAITING_DATA,
  statusReason,
  activeAlertCount = 0,
  compact = false,
  onEdit,
  onDelete,
}) {
  const capacityMw = Number(plant.installed_capacity_mw) || 0;
  const capacityKw = Math.round(capacityMw * 1000);
  const formattedType = String(plant.plant_type || 'solar').replace(/_/g, ' ');
  const hasPower = currentPowerKw !== null && currentPowerKw !== undefined;
  const utilizationPct =
    hasPower && capacityKw > 0
      ? Math.min(100, Math.max(0, (Number(currentPowerKw) / capacityKw) * 100))
      : null;

  const hasOrientation =
    (plant.tilt !== null && plant.tilt !== undefined) ||
    (plant.azimuth !== null && plant.azimuth !== undefined);

  const detailPath = `/plants/${encodeURIComponent(plant.plant_id)}`;

  return el(
    'article',
    { className: 'pc-card' },
    el('div', { className: `pc-topStripe ${STRIPE_CLASS[status] || ''}`, 'aria-hidden': 'true' }),
    el(
      'div',
      { className: 'pc-header' },
      el(
        'div',
        { style: { minWidth: 0 } },
        el(
          'a',
          {
            href: hrefFor(detailPath),
            className: 'pc-titleLink',
            onClick: (e) => {
              e.preventDefault();
              navigate(detailPath);
            },
          },
          plant.plant_name
        ),
        el(
          'div',
          { className: 'pc-metaRow' },
          el('code', { className: 'mono pc-plantId' }, plant.plant_id),
          el('span', { className: 'pc-typeText' }, formattedType),
          activeAlertCount > 0
            ? el('span', { className: 'pc-alertCount' }, `• ${activeAlertCount} active alert${activeAlertCount === 1 ? '' : 's'}`)
            : null
        )
      ),
      StatusIndicator({
        tone: PLANT_STATUS_TONE[status] || 'neutral',
        label: status,
        title: statusReason,
      })
    ),
    el(
      'div',
      { className: 'pc-metricsGrid' },
      el(
        'div',
        null,
        el('div', { className: 'pc-metricLabel' }, 'Latest Gen'),
        el(
          'div',
          { className: 'tabular-nums pc-metricValue' },
          hasPower
            ? [
                Number(currentPowerKw).toLocaleString(undefined, { maximumFractionDigits: 1 }),
                el('span', { className: 'pc-metricUnit' }, 'kW'),
              ]
            : 'No reading'
        ),
        el(
          'div',
          { className: 'mono pc-metricSubtext' },
          latestReadingTimestamp ? formatTimestamp(latestReadingTimestamp) : 'No readings recorded'
        )
      ),
      el(
        'div',
        null,
        el('div', { className: 'pc-metricLabel' }, 'Installed Cap'),
        el(
          'div',
          { className: 'tabular-nums pc-metricValue' },
          capacityMw.toLocaleString(undefined, { maximumFractionDigits: 2 }),
          el('span', { className: 'pc-metricUnit' }, 'MW')
        )
      )
    ),
    utilizationPct !== null
      ? el(
          'div',
          { className: 'pc-utilBlock' },
          el(
            'div',
            { className: 'pc-utilLabelRow' },
            el('span', null, 'Capacity Load'),
            el('span', { className: 'mono' }, `${utilizationPct.toFixed(1)}%`)
          ),
          el(
            'div',
            { className: 'pc-utilTrack' },
            el('div', { className: 'pc-utilFill', style: { width: `${utilizationPct}%` } })
          )
        )
      : null,
    el(
      'div',
      { className: 'pc-orientationBand' },
      el(
        'div',
        { className: 'pc-specsRow' },
        el(
          'span',
          { className: 'mono pc-specChip' },
          iconEl('map-pin', { size: 12, style: { color: 'var(--color-accent)' } }),
          el('span', null, `${Number(plant.latitude).toFixed(3)}°, ${Number(plant.longitude).toFixed(3)}°`)
        ),
        hasOrientation
          ? el(
              'span',
              { className: 'mono pc-specChip' },
              iconEl('compass', { size: 12, style: { color: 'var(--color-predicted)' } }),
              el('span', null, `Tilt ${plant.tilt ?? '—'}° / Az ${plant.azimuth ?? '—'}°`)
            )
          : el('span', { className: 'mono pc-specChip' }, 'Orientation unset')
      ),
      hasOrientation ? SolarOrientationDial({ tilt: plant.tilt, azimuth: plant.azimuth, size: 42 }) : null
    ),
    !compact
      ? el(
          'div',
          { className: 'pc-footer' },
          el(
            'div',
            { className: 'pc-actionGroup' },
            onEdit
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    onClick: () => onEdit(plant),
                    'aria-label': `Edit ${plant.plant_id}`,
                    title: 'Edit plant',
                  },
                  iconEl('pencil', { size: 13 }),
                  el('span', null, 'Edit')
                )
              : null,
            onDelete
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    onClick: () => onDelete(plant),
                    'aria-label': `Delete ${plant.plant_id}`,
                    title: 'Delete plant',
                    style: { color: 'var(--color-danger)' },
                  },
                  iconEl('trash', { size: 13 }),
                  el('span', null, 'Delete')
                )
              : null
          ),
          el(
            'a',
            {
              href: hrefFor(detailPath),
              className: 'pc-inspectLink',
              onClick: (e) => {
                e.preventDefault();
                navigate(detailPath);
              },
            },
            el('span', null, 'View Details'),
            iconEl('arrow-right', { size: 13 })
          )
        )
      : null
  );
}
