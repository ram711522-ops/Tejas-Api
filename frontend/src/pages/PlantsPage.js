
import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { listPlants, deletePlant } from '../api/plantsApi.js';
import { addToast } from '../state/store.js';
import { navigate } from '../state/router.js';
import { DataTable } from '../components/data-display/DataTable.js';
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState
} from '../components/feedback/Feedback.js';
import { mountPlantFormModal } from '../components/forms/PlantFormModal.js';
import { PageHeader } from '../components/layout/PageHeader.js';

export function mountPlantsPage(container) {
  let plants = [];
  let loading = true;
  let error = null;
  let deletingPlant = null;
  let deleteLoading = false;
  let formCleanup = null;
  let destroyed = false;

  const page = el('div', { className: 'app-page-stack' });
  const formHost = el('div');
  const dialogHost = el('div');

  container.append(page, formHost, dialogHost);

  // Close the registration form.
  const closeForm = () => {
    formCleanup?.();
    formCleanup = null;
    clearEl(formHost);
  };

  // Open Add or Edit Plant form.
  const openForm = (plant = null) => {
    closeForm();

    formCleanup = mountPlantFormModal(formHost, {
      open: true,
      initialPlant: plant,

      onClose: closeForm,

      onSaved: (saved, action) => {
        closeForm();

        addToast({
          tone: 'success',
          title: action === 'updated' ? 'Plant Updated' : 'Plant Registered',
          message: `${saved.plant_name} (${saved.plant_id}) saved successfully.`
        });

        loadPlants(true);
      }
    });
  };

  // Show delete confirmation.
  const showDeleteDialog = () => {
    clearEl(dialogHost);

    if (!deletingPlant) return;

    dialogHost.appendChild(ConfirmDialog({
      open: true,
      title: `Delete ${deletingPlant.plant_name}?`,
      description: 'This will permanently delete this plant and its linked records.',
      confirmLabel: 'Delete Plant',
      loading: deleteLoading,

      onCancel: () => {
        deletingPlant = null;
        showDeleteDialog();
      },

      onConfirm: async () => {
        const plantId = deletingPlant.plant_id;
        deleteLoading = true;
        showDeleteDialog();

        try {
          await deletePlant(plantId);

          addToast({
            tone: 'success',
            title: 'Plant Deleted',
            message: 'Plant deleted successfully.'
          });

          deletingPlant = null;
          deleteLoading = false;
          showDeleteDialog();

          loadPlants(true);

        } catch (err) {
          deleteLoading = false;

          addToast({
            tone: 'error',
            title: 'Delete Failed',
            message: err?.message || 'Unable to delete plant.'
          });

          showDeleteDialog();
        }
      }
    }));
  };

  // Display plant information.
  const render = () => {
    clearEl(page);

    page.appendChild(PageHeader({
      breadcrumb: 'SOLAR PLANTS',
      title: 'Registered Solar Plants',
      subtitle: `${plants.length} registered plants`,

      actions: el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          onClick: () => openForm()
        },
        iconEl('plus', { size: 15 }),
        el('span', null, 'Add Plant')
      )
    }));

    if (loading && plants.length === 0) {
      page.appendChild(LoadingState({
        message: 'Loading plants...'
      }));
      return;
    }

    if (error && plants.length === 0) {
      page.appendChild(ErrorState({
        title: 'Could not load plants',
        error,
        onRetry: () => loadPlants(true)
      }));
      return;
    }

    if (plants.length === 0) {
      page.appendChild(EmptyState({
        icon: 'cpu',
        title: 'No plants registered',
        description: 'Add your first solar plant to get started.',
        action: el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onClick: () => openForm()
          },
          iconEl('plus', { size: 15 }),
          el('span', null, 'Add Plant')
        )
      }));
      return;
    }

    const columns = [
      {
        key: 'plant_id',
        label: 'Plant ID',
        mono: true,
        render: (plant) => el(
          'button',
          {
            type: 'button',
            className: 'plp-selectBtn',
            onClick: () => navigate(
              `/plants/${encodeURIComponent(plant.plant_id)}`
            )
          },
          plant.plant_id
        )
      },

      {
        key: 'plant_name',
        label: 'Plant Name'
      },

      {
        key: 'installed_capacity_mw',
        label: 'Capacity (MW)',
        align: 'right',
        numeric: true,
        render: (plant) =>
          Number(plant.installed_capacity_mw).toFixed(2)
      },

      {
        key: 'location',
        label: 'Coordinates',
        mono: true,
        render: (plant) => {
          const lat = Number(plant.latitude);
          const lon = Number(plant.longitude);

          return Number.isFinite(lat) && Number.isFinite(lon)
            ? `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`
            : '—';
        }
      },

      {
        key: 'actions',
        label: 'Actions',
        align: 'right',
        render: (plant) => el(
          'div',
          { className: 'plp-rowActions' },

          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              title: 'Edit plant',
              onClick: () => openForm(plant)
            },
            iconEl('pencil', { size: 13 })
          ),

          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              title: 'Delete plant',
              style: { color: 'var(--color-danger)' },
              onClick: () => {
                deletingPlant = plant;
                showDeleteDialog();
              }
            },
            iconEl('trash', { size: 13 })
          )
        )
      }
    ];

    page.appendChild(DataTable({
      columns,
      rows: plants,
      loading
    }));
  };

  // Fetch plants from the backend.
  async function loadPlants(force = false) {
    loading = true;
    error = null;
    render();

    try {
      plants = await listPlants(undefined, { force });
    } catch (err) {
      error = err;
    } finally {
      loading = false;

      if (!destroyed) render();
    }
  }

  loadPlants();

  return {
    destroy: () => {
      destroyed = true;
      closeForm();
      clearEl(dialogHost);
    }
  };
}
