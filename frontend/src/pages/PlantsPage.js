import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { listAlerts } from '../api/alertsApi.js';
import { deletePlant, listPlants } from '../api/plantsApi.js';
import { runAutomaticPrediction } from '../api/predictionsApi.js';
import { listReadings } from '../api/readingsApi.js';
import { sumFleetCapacityMw } from '../utils/analytics.js';
import { derivePlantStatus, PLANT_STATUS, PLANT_STATUS_TONE } from '../utils/dashboardSelectors.js';
import { formatTimestamp } from '../utils/date.js';
import { addToast, getSettings } from '../state/store.js';
import { hrefFor, navigate } from '../state/router.js';
import { DataTable } from '../components/data-display/DataTable.js';
import { PlantCard } from '../components/data-display/PlantCard.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';
import { mountPlantFormModal } from '../components/forms/PlantFormModal.js';
import { PageHeader } from '../components/layout/PageHeader.js';

export function mountPlantsPage(container) {
  let destroyed = false;
  let loading = true;
  let error = null;
  let plants = [];
  let readings = [];
  let alerts = [];
  let newPlantPrediction = null;
  let newPlantPredictionError = null;
  let predictingNewPlant = false;
  let newlyRegisteredPlant = null;
  let search = '';
  let typeFilter = 'all';
  let viewMode = 'grid';
  let formModalOpen = false;
  let editingPlant = null;
  let deletingPlant = null;
  let deleteLoading = false;

  const page = el('div', { className: 'app-page-stack' });
  const modalHost = el('div');
  const confirmHost = el('div');
  container.appendChild(page);
  container.appendChild(modalHost);
  container.appendChild(confirmHost);

  let cleanupFormModal = null;

  const fetchAll = async (force = false) => {
    loading = true;
    error = null;
    render();
    try {
      const pList = await listPlants(undefined, { force });
      if (destroyed) return;
      const [rRes, aRes] = await Promise.allSettled([
        listReadings({ limit: 200 }, undefined, { force }),
        listAlerts({ limit: 200 }, undefined, { force }),
      ]);
      if (destroyed) return;
      plants = pList;
      readings = rRes.status === 'fulfilled' ? rRes.value : [];
      alerts = aRes.status === 'fulfilled' ? aRes.value : [];
      loading = false;
    } catch (err) {
      if (destroyed) return;
      error = err;
      loading = false;
    }
    render();
  };

  const computePlantRows = () => {
    const settings = getSettings();
    const latestMap = new Map();
    for (const r of readings) {
      const ex = latestMap.get(r.plant_id);
      if (!ex || new Date(r.timestamp) > new Date(ex.timestamp)) latestMap.set(r.plant_id, r);
    }
    return plants.map((p) => {
      const lr = latestMap.get(p.plant_id) || null;
      const pAlerts = alerts.filter((a) => a.plant_id === p.plant_id);
      const derived = derivePlantStatus(p, lr, pAlerts, { freshnessThresholdHours: settings.readingFreshnessHours });
      return { ...p, latestReading: lr, ...derived };
    });
  };

  const renderModals = () => {
    if (cleanupFormModal) {
      cleanupFormModal();
      cleanupFormModal = null;
    }
    if (formModalOpen) {
      cleanupFormModal = mountPlantFormModal(modalHost, {
        open: true,
        initialPlant: editingPlant,
        onClose: () => {
          formModalOpen = false;
          editingPlant = null;
          renderModals();
        },
        onSaved: async (saved, action) => {
          formModalOpen = false;
          editingPlant = null;
          renderModals();

          addToast({
            tone: 'success',
            title: action === 'updated' ? 'Plant Updated' : 'Plant Registered',
            message: `${saved.plant_name} (${saved.plant_id}) saved successfully.`,
          });

          fetchAll(true);

          if (action === 'created') {
            newlyRegisteredPlant = saved;
            newPlantPrediction = null;
            newPlantPredictionError = null;
            predictingNewPlant = true;
            render();

            try {
              newPlantPrediction = await runAutomaticPrediction(saved.plant_id);
            } catch (err) {
              newPlantPredictionError = err?.message || 'Automatic prediction failed.';
            } finally {
              predictingNewPlant = false;
              if (!destroyed) render();
            }
          }
        },
      });
    }

    clearEl(confirmHost);
    if (deletingPlant) {
      confirmHost.appendChild(
        ConfirmDialog({
          open: true,
          title: `Delete ${deletingPlant.plant_name}?`,
          description: `This permanently deletes plant "${deletingPlant.plant_id}" and removes its linked forecasts, readings, and alerts from MySQL.`,
          confirmLabel: 'Delete Plant',
          loading: deleteLoading,
          onCancel: () => {
            deletingPlant = null;
            renderModals();
          },
          onConfirm: async () => {
            deleteLoading = true;
            renderModals();
            try {
              await deletePlant(deletingPlant.plant_id);
              addToast({
                tone: 'success',
                title: 'Plant Deleted',
                message: `Plant "${deletingPlant.plant_name}" (${deletingPlant.plant_id}) removed.`,
              });
              deletingPlant = null;
              deleteLoading = false;
              renderModals();
              fetchAll(true);
            } catch (err) {
              deleteLoading = false;
              addToast({
                tone: 'error',
                title: 'Delete Failed',
                message: err?.message || 'Unable to delete plant.',
              });
              renderModals();
            }
          },
        })
      );
    }
  };

  const render = () => {
    clearEl(page);
    const enriched = computePlantRows();
    const plantTypes = [...new Set(plants.map((p) => p.plant_type).filter(Boolean))];
    const q = search.trim().toLowerCase();
    const filtered = enriched.filter((p) => {
      if (typeFilter !== 'all' && p.plant_type !== typeFilter) return false;
      if (!q) return true;
      return (
        p.plant_id.toLowerCase().includes(q) ||
        p.plant_name.toLowerCase().includes(q) ||
        String(p.plant_type || '').toLowerCase().includes(q)
      );
    });
    const totalCapacityMw = sumFleetCapacityMw(filtered);

    page.appendChild(
      PageHeader({
        breadcrumb: 'SOLAR PLANTS',
        title: 'Registered Solar Plants',
        subtitle: `${filtered.length} plant${filtered.length === 1 ? '' : 's'} shown · ${totalCapacityMw.toFixed(2)} MW combined capacity`,
        actions: el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el(
            'button',
            { type: 'button', className: 'btn btn-secondary btn-sm', disabled: loading, onClick: () => fetchAll(true) },
            iconEl('refresh-cw', { size: 14, className: loading ? 'spin' : '' }),
            el('span', null, 'Refresh')
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => {
                editingPlant = null;
                formModalOpen = true;
                renderModals();
              },
            },
            iconEl('plus', { size: 15 }),
            el('span', null, 'Add Plant')
          )
        ),
      })
    );
    // Newly registered plant prediction result
    if (newlyRegisteredPlant) {
      const predictionCard = el(
        'section',
        { className: 'surface-card pdp-card' },

        el('h2', { className: 'pdp-cardTitle' }, 'Plant Registration & Generation Prediction'),

        el(
          'p',
          { className: 'pdp-cardSubtitle' },
          `${newlyRegisteredPlant.plant_name} · ${newlyRegisteredPlant.plant_id}`
        )
      );

      if (predictingNewPlant) {
        predictionCard.appendChild(
          LoadingState({ message: 'Generating automatic solar power prediction...' })
        );
      } else if (newPlantPredictionError) {
        predictionCard.appendChild(
          el(
            'div',
            { className: 'pfm-formErrorBanner', role: 'alert' },
            `Plant registered successfully, but prediction failed: ${newPlantPredictionError}`
          )
        );
      } else if (newPlantPrediction) {
        const explanation = newPlantPrediction.explanation;

        predictionCard.appendChild(
          el(
            'div',
            { className: 'pdp-predictionBox' },

            el(
              'div',
              { className: 'pdp-predValueRow' },
              el(
                'div',
                null,
                el('div', { className: 'eyebrow' }, 'EXPECTED GENERATION'),
                el(
                  'div',
                  { className: 'pdp-predPower' },
                  `${Number(newPlantPrediction.predicted_power_kw).toLocaleString()} kW`
                )
              ),
              StatusIndicator({
                tone: 'info',
                label: `Capacity Factor ${(Number(newPlantPrediction.capacity_factor) * 100).toFixed(1)}%`
              })
            ),

            StatusIndicator({
              tone: newPlantPrediction.forecast_saved ? 'success' : 'warning',
              label: newPlantPrediction.forecast_saved
                ? `Forecast Saved #${newPlantPrediction.forecast_id}`
                : 'Forecast Not Saved'
            }),

            el('p', null, newPlantPrediction.scaling_note),

            explanation
              ? el(
                'div',
                null,
                el('h3', null, explanation.title),
                el('p', null, explanation.summary),
                ...explanation.factors.map((factor) =>
                  el(
                    'div',
                    { className: 'pdp-inputRow' },
                    el('strong', null, factor.label),
                    el('span', null, factor.detail)
                  )
                )
              )
              : null
          )
        );

        if (newPlantPrediction.warning) {
          predictionCard.appendChild(
            el('p', { role: 'status' }, newPlantPrediction.warning)
          );
        }
      }

      page.appendChild(predictionCard);
    }
    const typeSelect = el(
      'select',
      {
        className: 'select-field plp-filterSelect',
        'aria-label': 'Filter by plant type',
        value: typeFilter,
        onChange: (e) => {
          typeFilter = e.target.value;
          render();
        },
      },
      el('option', { value: 'all' }, 'All Types'),
      ...plantTypes.map((t) => el('option', { value: t }, t.replace(/_/g, ' ')))
    );
    typeSelect.value = typeFilter;

    page.appendChild(
      el(
        'section',
        { className: 'plp-toolbar', 'aria-label': 'Filter plants' },
        el(
          'div',
          { className: 'plp-filtersLeft' },
          el(
            'div',
            { className: 'plp-searchWrap' },
            iconEl('search', { size: 14, className: 'plp-searchIcon' }),
            el('input', {
              type: 'search',
              className: 'input-field plp-searchInput',
              placeholder: 'Search plant ID, name, or type...',
              'aria-label': 'Search plants',
              value: search,
              onInput: (e) => {
                search = e.target.value;
                render();
              },
            })
          ),
          typeSelect
        ),
        el(
          'div',
          { className: 'plp-viewToggle', role: 'group', 'aria-label': 'View mode' },
          el(
            'button',
            {
              type: 'button',
              className: `plp-toggleBtn ${viewMode === 'grid' ? 'plp-toggleBtnActive' : ''}`,
              'aria-pressed': String(viewMode === 'grid'),
              onClick: () => { viewMode = 'grid'; render(); },
            },
            iconEl('layout-dashboard', { size: 13 }),
            el('span', null, 'Grid')
          ),
          el(
            'button',
            {
              type: 'button',
              className: `plp-toggleBtn ${viewMode === 'table' ? 'plp-toggleBtnActive' : ''}`,
              'aria-pressed': String(viewMode === 'table'),
              onClick: () => { viewMode = 'table'; render(); },
            },
            iconEl('menu', { size: 13 }),
            el('span', null, 'Table')
          )
        )
      )
    );

    if (loading && plants.length === 0) {
      page.appendChild(LoadingState({ variant: 'cards', cards: 4, message: 'Loading registered solar plants...' }));
      return;
    }

    if (error && plants.length === 0) {
      page.appendChild(ErrorState({ title: 'Failed to load solar plants', error, onRetry: () => fetchAll(true) }));
      return;
    }

    if (filtered.length === 0) {
      page.appendChild(
        EmptyState({
          icon: 'cpu',
          title: plants.length === 0 ? 'No plants registered' : 'No plants match your filters',
          description: plants.length === 0
            ? 'Register your first solar plant in MySQL to begin weather tracking, forecasting, and monitoring.'
            : 'Try clearing your search term or selecting a different plant type.',
          action: plants.length === 0
            ? el(
              'button',
              { type: 'button', className: 'btn btn-primary', onClick: () => { editingPlant = null; formModalOpen = true; renderModals(); } },
              iconEl('plus', { size: 15 }),
              el('span', null, 'Register Plant')
            )
            : null,
        })
      );
      return;
    }

    if (viewMode === 'grid') {
      page.appendChild(
        el(
          'div',
          { className: 'plp-grid' },
          ...filtered.map((p) =>
            PlantCard({
              plant: p,
              currentPowerKw: p.currentPowerKw,
              latestReadingTimestamp: p.latestReadingTimestamp,
              status: p.status,
              statusReason: p.reason,
              activeAlertCount: p.activeAlertCount,
              onEdit: (target) => {
                editingPlant = target;
                formModalOpen = true;
                renderModals();
              },
              onDelete: (target) => {
                deletingPlant = target;
                renderModals();
              },
            })
          )
        )
      );
    } else {
      const columns = [
        {
          key: 'plant_id',
          label: 'Plant ID',
          mono: true,
          render: (r) =>
            el(
              'a',
              {
                href: hrefFor(`/plants/${encodeURIComponent(r.plant_id)}`),
                style: { color: 'var(--color-accent)', fontWeight: 700 },
                onClick: (e) => { e.preventDefault(); navigate(`/plants/${encodeURIComponent(r.plant_id)}`); },
              },
              r.plant_id
            ),
        },
        { key: 'plant_name', label: 'Plant Name' },
        { key: 'plant_type', label: 'Type', mono: true },
        { key: 'installed_capacity_mw', label: 'Capacity (MW)', align: 'right', numeric: true, render: (r) => Number(r.installed_capacity_mw).toFixed(2) },
        {
          key: 'currentPowerKw',
          label: 'Latest Gen (kW)',
          align: 'right',
          numeric: true,
          render: (r) => (r.currentPowerKw !== null ? Number(r.currentPowerKw).toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—'),
        },
        {
          key: 'coordinates',
          label: 'Coordinates',
          mono: true,
          render: (r) => `${Number(r.latitude).toFixed(3)}°, ${Number(r.longitude).toFixed(3)}°`,
        },
        {
          key: 'tilt_azimuth',
          label: 'Tilt / Az',
          mono: true,
          render: (r) => (r.tilt !== null || r.azimuth !== null ? `${r.tilt ?? '—'}° / ${r.azimuth ?? '—'}°` : '—'),
        },
        {
          key: 'status',
          label: 'Status',
          render: (r) => StatusIndicator({ tone: PLANT_STATUS_TONE[r.status] || 'neutral', label: r.status || PLANT_STATUS.AWAITING_DATA, title: r.reason }),
        },
        { key: 'created_at', label: 'Registered', render: (r) => formatTimestamp(r.created_at) },
        {
          key: 'actions',
          label: 'Actions',
          align: 'right',
          render: (r) =>
            el(
              'div',
              { className: 'plp-rowActions' },
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => navigate(`/plants/${encodeURIComponent(r.plant_id)}`) }, iconEl('arrow-right', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => { editingPlant = r; formModalOpen = true; renderModals(); } }, iconEl('pencil', { size: 13 })),
              el('button', { type: 'button', className: 'btn btn-ghost btn-sm', style: { color: 'var(--color-danger)' }, onClick: () => { deletingPlant = r; renderModals(); } }, iconEl('trash', { size: 13 }))
            ),
        },
      ];
      page.appendChild(DataTable({ columns, rows: filtered }));
    }
  };

  fetchAll(false);

  return {
    destroy: () => {
      destroyed = true;
      if (cleanupFormModal) cleanupFormModal();
    },
  };
}
