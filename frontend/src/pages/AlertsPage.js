import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { deleteAlert, listAlerts, updateAlert } from '../api/alertsApi.js';
import { getForecast } from '../api/forecastsApi.js';
import { listPlants } from '../api/plantsApi.js';
import { getReading } from '../api/readingsApi.js';
import { formatRelativeTime, formatTimestamp } from '../utils/date.js';
import { formatModelDisplayLabel } from '../utils/modelDisplay.js';
import { addToast } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { MONITORING_TABS } from '../components/layout/moduleTabs.js';
import { ModuleSubNav } from '../components/layout/ModuleSubNav.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { StatCard } from '../components/data-display/StatCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';
import { mountAlertFormModal } from '../components/forms/AlertFormModal.js';

const SEV_TONE = { high: 'high', medium: 'warning', low: 'neutral' };
const STATUS_TONE = { open: 'danger', acknowledged: 'warning', resolved: 'success' };
const SEV_BORDER = { high: 'alp-sevHigh', medium: 'alp-sevMedium', low: 'alp-sevLow' };
const LIFECYCLE_STAGES = ['open', 'acknowledged', 'resolved'];

function formatLinkedRefs(alert) {
  const parts = [];
  if (alert.forecast_id) parts.push(`F#${alert.forecast_id}`);
  if (alert.reading_id) parts.push(`R#${alert.reading_id}`);
  return parts.length > 0 ? parts.join(' / ') : 'Unlinked';
}

export function mountAlertsPage(container, { searchParams }) {
  let destroyed = false;
  const requestedPlantId = searchParams?.get('plant_id') || '';

  let plants = [];
  let alerts = [];
  let loading = true;
  let error = null;

  let searchQuery = '';
  let plantFilter = requestedPlantId || 'all';
  let statusFilter = 'all';
  let severityFilter = 'all';
  let viewMode = 'queue';
  let selectedId = null;

  let linkedLoading = false;
  let linkedForecast = null;
  let linkedReading = null;
  let lastLinkedAlertKey = '';

  let updatingId = null;
  let resolvingAlert = null;
  let modalOpen = false;
  let modalMode = 'create';
  let editingAlert = null;
  let deletingAlert = null;
  let deleteLoading = false;

  const page = el('div', { className: 'alp-root' });
  const modalHost = el('div');
  const confirmHost = el('div');
  container.appendChild(page);
  container.appendChild(modalHost);
  container.appendChild(confirmHost);

  let cleanupForm = null;

  const loadLinks = async (alert) => {
    if (!alert || (!alert.forecast_id && !alert.reading_id)) {
      linkedForecast = null;
      linkedReading = null;
      linkedLoading = false;
      return;
    }
    const key = `${alert.id}-${alert.forecast_id}-${alert.reading_id}`;
    if (key === lastLinkedAlertKey) return;
    lastLinkedAlertKey = key;
    linkedForecast = null;
    linkedReading = null;
    linkedLoading = true;
    render();
    const [fc, rd] = await Promise.allSettled([
      alert.forecast_id ? getForecast(alert.forecast_id) : Promise.resolve(null),
      alert.reading_id ? getReading(alert.reading_id) : Promise.resolve(null),
    ]);
    if (destroyed) return;
    if (fc.status === 'fulfilled') linkedForecast = fc.value;
    if (rd.status === 'fulfilled') linkedReading = rd.value;
    linkedLoading = false;
    render();
  };

  const loadData = async (force = false) => {
    loading = true;
    error = null;
    render();
    try {
      const [plantList, alertList] = await Promise.all([
        listPlants(undefined, { force }),
        listAlerts({ plant_id: plantFilter === 'all' ? undefined : plantFilter, limit: 500 }, undefined, { force }),
      ]);
      if (destroyed) return;
      plants = plantList;
      alerts = alertList;
      loading = false;
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
    }
    render();
  };

  const handleTransitionStatus = async (alert, nextStatus) => {
    updatingId = alert.id;
    render();
    renderOverlays();
    try {
      const updated = await updateAlert(alert.id, { status: nextStatus });
      alerts = alerts.map((a) => (a.id === updated.id ? updated : a));
      addToast({
        tone: 'success',
        title: nextStatus === 'resolved' ? 'Alert Resolved' : 'Alert Acknowledged',
        message: `Alert #${alert.id} moved from ${alert.status} → ${updated.status}.`,
      });
      resolvingAlert = null;
      await loadData(true);
    } catch (err) {
      addToast({ tone: 'error', title: 'Status Update Failed', message: err?.message || 'Unable to update alert status.' });
    } finally {
      updatingId = null;
      resolvingAlert = null;
      render();
      renderOverlays();
    }
  };

  const renderOverlays = () => {
    if (cleanupForm) {
      cleanupForm();
      cleanupForm = null;
    }
    if (modalOpen) {
      cleanupForm = mountAlertFormModal(modalHost, {
        open: true,
        mode: modalMode,
        initialAlert: editingAlert,
        plants,
        defaultPlantId: plantFilter !== 'all' ? plantFilter : plants[0]?.plant_id || '',
        onClose: () => { modalOpen = false; renderOverlays(); },
        onSuccess: async (saved, m) => {
          addToast({
            tone: 'success',
            title: m === 'edit' ? 'Alert Updated' : 'Alert Created',
            message: `Alert #${saved.id} (${saved.plant_id}) saved.`,
          });
          await loadData(true);
        },
      });
    }

    clearEl(confirmHost);
    if (resolvingAlert) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          tone: 'primary',
          title: `Resolve alert #${resolvingAlert.id}?`,
          description: `Mark alert on ${resolvingAlert.plant_id} as resolved? The backend automatically sets resolved_at timestamp.`,
          confirmLabel: 'Confirm Resolve',
          loading: updatingId === resolvingAlert.id,
          onCancel: () => { resolvingAlert = null; renderOverlays(); },
          onConfirm: () => handleTransitionStatus(resolvingAlert, 'resolved'),
        })
      );
    } else if (deletingAlert) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          title: `Delete alert #${deletingAlert.id}?`,
          description: 'This permanently deletes the alert record from MySQL.',
          confirmLabel: 'Delete Alert',
          loading: deleteLoading,
          onCancel: () => { deletingAlert = null; renderOverlays(); },
          onConfirm: async () => {
            deleteLoading = true;
            renderOverlays();
            try {
              await deleteAlert(deletingAlert.id);
              addToast({ tone: 'success', title: 'Alert Deleted', message: `Removed alert #${deletingAlert.id}.` });
              deletingAlert = null;
              deleteLoading = false;
              renderOverlays();
              loadData(true);
            } catch (err) {
              deleteLoading = false;
              addToast({ tone: 'error', title: 'Delete Failed', message: err?.message || 'Unable to delete alert.' });
              renderOverlays();
            }
          },
        })
      );
    }
  };

  const render = () => {
    clearEl(page);

    const plantMap = new Map(plants.map((p) => [p.plant_id, p]));
    const counts = {
      total: alerts.length,
      open: alerts.filter((a) => a.status === 'open').length,
      ack: alerts.filter((a) => a.status === 'acknowledged').length,
      resolved: alerts.filter((a) => a.status === 'resolved').length,
      highActive: alerts.filter((a) => a.severity === 'high' && a.status !== 'resolved').length,
    };

    const q = searchQuery.trim().toLowerCase();
    const filteredAlerts = alerts.filter((al) => {
      if (statusFilter !== 'all' && al.status !== statusFilter) return false;
      if (severityFilter !== 'all' && al.severity !== severityFilter) return false;
      if (!q) return true;
      const pName = plantMap.get(al.plant_id)?.plant_name || '';
      const hay = [
        `#${al.id}`,
        String(al.id),
        al.plant_id,
        pName,
        al.severity,
        al.status,
        al.message,
        al.forecast_id ? `f#${al.forecast_id}` : '',
        al.reading_id ? `r#${al.reading_id}` : '',
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    const selectedAlert = filteredAlerts.length === 0 ? null : filteredAlerts.find((a) => a.id === selectedId) || filteredAlerts[0];
    if (selectedAlert) loadLinks(selectedAlert);

    page.appendChild(
      PageHeader({
        breadcrumb: 'MONITORING & ANALYTICS · ALERTS',
        title: 'Deviation Alerts & Incidents',
        subtitle: 'Review operational deviation alerts, acknowledge issues, and resolve incidents across solar plants.',
        actions: el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('a', { href: hrefFor('/comparison'), className: 'btn btn-secondary btn-sm', onClick: (e) => { e.preventDefault(); navigate('/comparison'); } }, iconEl('git-compare', { size: 14 }), el('span', null, 'Run Comparison')),
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => loadData(true) }, iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }), el('span', null, 'Refresh')),
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: plants.length === 0, onClick: () => { modalMode = 'create'; editingAlert = null; modalOpen = true; renderOverlays(); } }, iconEl('plus', { size: 15 }), el('span', null, 'Create Alert'))
        ),
      })
    );

    page.appendChild(ModuleSubNav({ items: MONITORING_TABS, currentPath: '/alerts' }));

    page.appendChild(
      el(
        'section',
        { className: 'grid-kpis', 'aria-label': 'Alert summary counts' },
        StatCard({ label: 'Total Alerts', value: counts.total, subtext: `${counts.highActive} active high severity`, tone: counts.highActive > 0 ? 'warning' : 'neutral', icon: 'info', loading }),
        StatCard({ label: 'Open Alerts', value: counts.open, subtext: 'Awaiting operator triage', tone: counts.open > 0 ? 'danger' : 'success', icon: 'shield-alert', highlight: counts.open > 0, loading }),
        StatCard({ label: 'Acknowledged', value: counts.ack, subtext: 'Under active investigation', tone: 'warning', icon: 'alert-triangle', loading }),
        StatCard({ label: 'Resolved', value: counts.resolved, subtext: 'Closed with timestamp', tone: 'success', icon: 'check-circle', loading })
      )
    );

    // Filter Toolbar
    const pSel = el(
      'select',
      { className: 'select-field alp-filterSelect', 'aria-label': 'Filter by plant', value: plantFilter, onChange: (e) => { plantFilter = e.target.value; loadData(false); } },
      el('option', { value: 'all' }, 'All Plants'),
      ...plants.map((p) => el('option', { value: p.plant_id }, p.plant_id))
    );
    pSel.value = plantFilter;

    const stSel = el(
      'select',
      { className: 'select-field alp-filterSelect', 'aria-label': 'Filter by status', value: statusFilter, onChange: (e) => { statusFilter = e.target.value; render(); } },
      el('option', { value: 'all' }, 'All Statuses'),
      el('option', { value: 'open' }, 'open'),
      el('option', { value: 'acknowledged' }, 'acknowledged'),
      el('option', { value: 'resolved' }, 'resolved')
    );
    stSel.value = statusFilter;

    const svSel = el(
      'select',
      { className: 'select-field alp-filterSelect', 'aria-label': 'Filter by severity', value: severityFilter, onChange: (e) => { severityFilter = e.target.value; render(); } },
      el('option', { value: 'all' }, 'All Severities'),
      el('option', { value: 'high' }, 'high'),
      el('option', { value: 'medium' }, 'medium'),
      el('option', { value: 'low' }, 'low')
    );
    svSel.value = severityFilter;

    const hasFilters = Boolean(searchQuery.trim()) || plantFilter !== 'all' || statusFilter !== 'all' || severityFilter !== 'all';

    page.appendChild(
      el(
        'section',
        { className: 'alp-toolbar', 'aria-label': 'Alert filters' },
        el(
          'div',
          { className: 'alp-toolbarTop' },
          el(
            'div',
            { className: 'alp-searchWrap' },
            iconEl('search', { size: 14, className: 'alp-searchIcon' }),
            el('input', {
              type: 'search',
              className: 'input-field alp-searchInput',
              'aria-label': 'Search alerts',
              placeholder: 'Search ID, plant, description, forecast or reading ID...',
              value: searchQuery,
              onInput: (e) => { searchQuery = e.target.value; render(); },
            }),
            searchQuery ? el('button', { type: 'button', className: 'alp-searchClear', 'aria-label': 'Clear alert search', onClick: () => { searchQuery = ''; render(); } }, iconEl('x', { size: 13 })) : null
          ),
          el(
            'div',
            { className: 'alp-toolbarRight' },
            el('span', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${filteredAlerts.length} of ${alerts.length} alerts`),
            el(
              'div',
              { className: 'alp-viewToggle', role: 'group', 'aria-label': 'Alert layout view' },
              el('button', { type: 'button', className: `alp-viewBtn ${viewMode === 'queue' ? 'alp-viewBtnActive' : ''}`, onClick: () => { viewMode = 'queue'; render(); } }, iconEl('menu', { size: 13 }), el('span', null, 'Triage Split')),
              el('button', { type: 'button', className: `alp-viewBtn ${viewMode === 'table' ? 'alp-viewBtnActive' : ''}`, onClick: () => { viewMode = 'table'; render(); } }, iconEl('sliders', { size: 13 }), el('span', null, 'Full Table'))
            )
          )
        ),
        el(
          'div',
          { className: 'alp-filtersRow' },
          el('div', { className: 'alp-filtersLeft' }, pSel, stSel, svSel),
          hasFilters
            ? el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => { searchQuery = ''; plantFilter = 'all'; statusFilter = 'all'; severityFilter = 'all'; loadData(false); } }, 'Clear Filters')
            : null
        )
      )
    );

    if (loading && alerts.length === 0) {
      page.appendChild(LoadingState({ variant: 'cards', cards: 4, message: 'Loading alerts...' }));
      return;
    }

    if (error && alerts.length === 0) {
      page.appendChild(ErrorState({ title: 'Failed to load alerts', error, onRetry: () => loadData(true) }));
      return;
    }

    if (filteredAlerts.length === 0) {
      page.appendChild(
        EmptyState({
          icon: 'check-circle',
          title: alerts.length === 0 ? 'No alerts recorded' : 'No alerts match your filters',
          description: alerts.length === 0 ? 'Run a forecast vs actual comparison or create an alert manually.' : 'Try resetting your search or severity/status filter.',
        })
      );
      return;
    }

    const renderDossier = (al) => {
      if (!al) return null;
      const selPlant = plantMap.get(al.plant_id);
      const stageIdx = LIFECYCLE_STAGES.indexOf(al.status);

      return el(
        'aside',
        { className: 'surface-card alp-dossier', 'aria-label': 'Selected alert dossier' },
        el(
          'div',
          { className: 'alp-dossierHeader' },
          el(
            'div',
            null,
            el('div', { className: 'alp-dossierBadges' }, StatusIndicator({ tone: SEV_TONE[al.severity] || 'warning', label: String(al.severity || 'medium').toUpperCase() }), StatusIndicator({ tone: STATUS_TONE[al.status] || 'neutral', label: al.status })),
            el('h2', { className: 'alp-dossierTitle', style: { marginTop: '8px' } }, `Alert #${al.id} · ${selPlant?.plant_name || al.plant_id}`),
            el('div', { className: 'alp-plantSub' }, `${al.plant_id} • Triggered ${formatTimestamp(al.triggered_at)} (${formatRelativeTime(al.triggered_at)})`)
          )
        ),
        el('p', { style: { fontSize: '13.5px', lineHeight: 1.5, color: 'var(--text-primary)' } }, al.message),
        el(
          'div',
          { className: 'alp-lifecycleTrack', 'aria-label': 'Alert lifecycle progress' },
          ...LIFECYCLE_STAGES.map((stage, idx) => {
            const cls = idx < stageIdx ? 'alp-lifecycleDone' : idx === stageIdx ? 'alp-lifecycleCurrent' : '';
            return el('span', { className: `alp-lifecycleStep ${cls}` }, `${idx + 1}. ${stage.toUpperCase()}`);
          })
        ),
        el(
          'div',
          { className: 'alp-metricsGrid' },
          el('div', { className: 'alp-metricCell' }, el('span', { className: 'alp-metricLabel' }, 'Predicted'), el('strong', { className: 'alp-metricVal', style: { color: 'var(--color-predicted)' } }, `${Number(al.predicted_power_kw).toLocaleString()} kW`)),
          el('div', { className: 'alp-metricCell' }, el('span', { className: 'alp-metricLabel' }, 'Actual'), el('strong', { className: 'alp-metricVal', style: { color: 'var(--color-accent)' } }, `${Number(al.actual_power_kw).toLocaleString()} kW`)),
          el('div', { className: 'alp-metricCell' }, el('span', { className: 'alp-metricLabel' }, 'Residual / Dev'), el('strong', { className: 'alp-metricVal' }, `${al.residual_kw ?? '—'} kW (${al.deviation_percent ?? '—'}%)`))
        ),
        el(
          'div',
          { className: 'alp-metaRows' },
          el('div', { className: 'alp-metaItem' }, el('span', { className: 'alp-metaKey' }, 'Acknowledged At'), el('span', { className: 'alp-metaVal' }, al.acknowledged_at ? formatTimestamp(al.acknowledged_at) : 'Not acknowledged')),
          el('div', { className: 'alp-metaItem' }, el('span', { className: 'alp-metaKey' }, 'Resolved At'), el('span', { className: 'alp-metaVal' }, al.resolved_at ? formatTimestamp(al.resolved_at) : 'Unresolved'))
        ),
        (al.forecast_id || al.reading_id)
          ? el(
              'div',
              { className: 'alp-linkedBox' },
              el('span', { className: 'alp-metaKey' }, `Linked Telemetry (${formatLinkedRefs(al)})`),
              linkedLoading
                ? el('span', { style: { fontSize: '11.5px', color: 'var(--text-muted)' } }, 'Loading linked records...')
                : [
                    linkedForecast ? el('div', { className: 'alp-linkedItem' }, `Forecast #${linkedForecast.id}: ${Number(linkedForecast.predicted_power_kw).toLocaleString()} kW (${formatModelDisplayLabel(linkedForecast.model_version)}) @ ${formatTimestamp(linkedForecast.forecast_timestamp)}`) : null,
                    linkedReading ? el('div', { className: 'alp-linkedItem' }, `Reading #${linkedReading.id}: ${Number(linkedReading.actual_power_kw).toLocaleString()} kW (${linkedReading.irradiation} kW/m²) @ ${formatTimestamp(linkedReading.timestamp)}`) : null,
                  ]
            )
          : null,
        el(
          'div',
          { className: 'alp-actionsBar' },
          al.status === 'open'
            ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', disabled: updatingId === al.id, onClick: () => handleTransitionStatus(al, 'acknowledged') }, iconEl('alert-triangle', { size: 13 }), el('span', null, 'Acknowledge'))
            : null,
          al.status !== 'resolved'
            ? el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: updatingId === al.id, onClick: () => { resolvingAlert = al; renderOverlays(); } }, iconEl('check-circle', { size: 13 }), el('span', null, 'Resolve'))
            : null,
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', onClick: () => { modalMode = 'edit'; editingAlert = al; modalOpen = true; renderOverlays(); } }, iconEl('pencil', { size: 13 }), el('span', null, 'Edit')),
          el('button', { type: 'button', className: 'btn btn-danger btn-sm', onClick: () => { deletingAlert = al; renderOverlays(); } }, iconEl('trash', { size: 13 }), el('span', null, 'Delete'))
        )
      );
    };

    if (viewMode === 'queue') {
      const queueList = el(
        'div',
        { className: 'alp-queue' },
        ...filteredAlerts.map((al) => {
          const isSel = al.id === selectedAlert?.id;
          return el(
            'button',
            {
              type: 'button',
              className: `alp-queueCard ${SEV_BORDER[al.severity] || 'alp-sevLow'} ${isSel ? 'alp-queueCardSelected' : ''}`,
              onClick: () => { selectedId = al.id; render(); },
            },
            el(
              'div',
              { className: 'alp-cardTop' },
              el('div', { className: 'alp-cardBadges' }, el('span', { className: 'alp-alertIdTag' }, `#${al.id}`), StatusIndicator({ tone: SEV_TONE[al.severity] || 'warning', label: String(al.severity || 'medium').toUpperCase() }), el('code', { className: 'mono', style: { fontSize: '11px' } }, al.plant_id)),
              StatusIndicator({ tone: STATUS_TONE[al.status] || 'neutral', label: al.status })
            ),
            el('div', { className: 'alp-cardMessage' }, al.message),
            el('div', { className: 'alp-cardMeta' }, el('span', null, `${Number(al.predicted_power_kw).toFixed(0)} vs ${Number(al.actual_power_kw).toFixed(0)} kW`), el('span', null, formatRelativeTime(al.triggered_at)))
          );
        })
      );

      page.appendChild(el('div', { className: 'alp-split' }, queueList, renderDossier(selectedAlert)));
    } else {
      const table = el(
        'div',
        { className: 'alp-tableWrap' },
        el(
          'div',
          { className: 'alp-tableScroll' },
          el(
            'table',
            { className: 'alp-table' },
            el('thead', null, el('tr', null, el('th', null, 'ID'), el('th', null, 'Plant'), el('th', null, 'Severity'), el('th', null, 'Status'), el('th', null, 'Message'), el('th', null, 'Pred / Act (kW)'), el('th', null, 'Triggered'), el('th', null, 'Actions'))),
            el(
              'tbody',
              null,
              ...filteredAlerts.map((al) => {
                const isSel = al.id === selectedAlert?.id;
                return el(
                  'tr',
                  { className: `alp-tableRow ${isSel ? 'alp-tableRowSelected' : ''}`, onClick: () => { selectedId = al.id; render(); } },
                  el('td', { className: 'mono' }, `#${al.id}`),
                  el('td', { className: 'mono' }, al.plant_id),
                  el('td', null, StatusIndicator({ tone: SEV_TONE[al.severity] || 'warning', label: String(al.severity).toUpperCase() })),
                  el('td', null, StatusIndicator({ tone: STATUS_TONE[al.status] || 'neutral', label: al.status })),
                  el('td', { className: 'alp-tableDesc' }, al.message),
                  el('td', { className: 'mono' }, `${Number(al.predicted_power_kw).toFixed(0)} / ${Number(al.actual_power_kw).toFixed(0)}`),
                  el('td', { className: 'mono' }, formatTimestamp(al.triggered_at)),
                  el(
                    'td',
                    null,
                    el(
                      'div',
                      { style: { display: 'inline-flex', gap: '4px' } },
                      al.status === 'open' ? el('button', { type: 'button', className: 'btn btn-secondary btn-sm', onClick: (e) => { e.stopPropagation(); handleTransitionStatus(al, 'acknowledged'); } }, 'Ack') : null,
                      al.status !== 'resolved' ? el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: (e) => { e.stopPropagation(); resolvingAlert = al; renderOverlays(); } }, 'Resolve') : null,
                      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: (e) => { e.stopPropagation(); modalMode = 'edit'; editingAlert = al; modalOpen = true; renderOverlays(); } }, iconEl('pencil', { size: 13 })),
                      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', style: { color: 'var(--color-danger)' }, onClick: (e) => { e.stopPropagation(); deletingAlert = al; renderOverlays(); } }, iconEl('trash', { size: 13 }))
                    )
                  )
                );
              })
            )
          )
        )
      );
      page.appendChild(el('div', { className: 'alp-split' }, table, renderDossier(selectedAlert)));
    }
  };

  loadData(false);

  return {
    destroy: () => {
      destroyed = true;
      if (cleanupForm) cleanupForm();
    },
  };
}
