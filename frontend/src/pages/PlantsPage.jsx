import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Compass,
  Cpu,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { deletePlant } from '../api/plantsApi';
import { DataTable } from '../components/data-display/DataTable';
import { PlantCard } from '../components/data-display/PlantCard';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { LoadingState } from '../components/feedback/LoadingState';
import { PlantFormModal } from '../components/forms/PlantFormModal';
import { HelpPanel } from '../components/help';
import { PageHeader } from '../components/layout/PageHeader';
import { useSettings } from '../context/SettingsContext';
import { useToast } from '../context/ToastContext';
import { usePlantsData } from '../hooks/usePlantsData';
import { sumFleetCapacityMw } from '../utils/analytics';
import {
  derivePlantStatus,
  PLANT_STATUS,
  PLANT_STATUS_TONE,
} from '../utils/dashboardSelectors';
import { formatTimestamp } from '../utils/date';
import styles from './PlantsPage.module.css';

export function PlantsPage() {
  const { settings } = useSettings();
  const { plants, readings, alerts, loading, error, refresh } = usePlantsData();
  const { addToast } = useToast();

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid');

  const [formOpen, setFormOpen] = useState(false);
  const [editingPlant, setEditingPlant] = useState(null);
  const [deletingPlant, setDeletingPlant] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const enrichedPlants = useMemo(() => {
    const latestReadingMap = new Map();
    for (const r of readings) {
      const prev = latestReadingMap.get(r.plant_id);
      if (!prev || new Date(r.timestamp) > new Date(prev.timestamp)) {
        latestReadingMap.set(r.plant_id, r);
      }
    }

    return plants.map((plant) => {
      const latestReading = latestReadingMap.get(plant.plant_id) || null;
      const plantAlerts = alerts.filter((a) => a.plant_id === plant.plant_id);
      const derived = derivePlantStatus(plant, latestReading, plantAlerts, {
        freshnessThresholdHours: settings.readingFreshnessHours,
      });
      return {
        plant,
        latestReading,
        ...derived,
      };
    });
  }, [plants, readings, alerts, settings.readingFreshnessHours]);

  const plantTypes = useMemo(() => {
    const unique = new Set(plants.map((p) => p.plant_type).filter(Boolean));
    return [...unique].sort();
  }, [plants]);

  const filteredPlants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedPlants.filter((item) => {
      if (q) {
        const matchesId = item.plant.plant_id.toLowerCase().includes(q);
        const matchesName = item.plant.plant_name.toLowerCase().includes(q);
        if (!matchesId && !matchesName) return false;
      }
      if (typeFilter !== 'all' && item.plant.plant_type !== typeFilter) {
        return false;
      }
      if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [enrichedPlants, search, typeFilter, statusFilter]);

  const totalCapacityMw = useMemo(() => sumFleetCapacityMw(plants), [plants]);

  const handleOpenAdd = () => {
    setEditingPlant(null);
    setFormOpen(true);
  };

  const handleOpenEdit = (plant) => {
    setEditingPlant(plant);
    setFormOpen(true);
  };

  const handlePlantSaved = (saved, action) => {
    setFormOpen(false);
    setEditingPlant(null);
    addToast({
      tone: 'success',
      title: action === 'created' ? 'Plant Registered' : 'Plant Updated',
      message: `${saved.plant_name} (${saved.plant_id}) was ${action} successfully.`,
    });
    refresh();
  };

  const handleConfirmDelete = async () => {
    if (!deletingPlant) return;
    setDeleteLoading(true);
    try {
      await deletePlant(deletingPlant.plant_id);
      addToast({
        tone: 'success',
        title: 'Plant Deleted',
        message: `${deletingPlant.plant_name} (${deletingPlant.plant_id}) and linked records were deleted.`,
      });
      setDeletingPlant(null);
      refresh();
    } catch (err) {
      addToast({
        tone: 'error',
        title: 'Delete Failed',
        message: err?.message || 'Could not delete plant.',
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const resetFilters = () => {
    setSearch('');
    setTypeFilter('all');
    setStatusFilter('all');
  };

  const tableColumns = [
    {
      key: 'plant_id',
      label: 'Plant ID',
      mono: true,
      render: (row) => (
        <Link
          to={`/plants/${encodeURIComponent(row.plant.plant_id)}`}
          style={{ color: 'var(--color-accent)', fontWeight: 700 }}
        >
          {row.plant.plant_id}
        </Link>
      ),
    },
    {
      key: 'plant_name',
      label: 'Plant Name',
      render: (row) => <strong>{row.plant.plant_name}</strong>,
    },
    {
      key: 'plant_type',
      label: 'Type',
      render: (row) => (
        <span style={{ textTransform: 'capitalize' }}>
          {String(row.plant.plant_type).replace(/_/g, ' ')}
        </span>
      ),
    },
    {
      key: 'location',
      label: 'Coordinates',
      mono: true,
      render: (row) =>
        `${Number(row.plant.latitude).toFixed(3)}°, ${Number(row.plant.longitude).toFixed(3)}°`,
    },
    {
      key: 'capacity',
      label: 'Capacity (MW)',
      align: 'right',
      numeric: true,
      render: (row) => Number(row.plant.installed_capacity_mw).toFixed(2),
    },
    {
      key: 'generation',
      label: 'Latest Gen (kW)',
      align: 'right',
      numeric: true,
      render: (row) => (
        <div>
          <div>
            {row.currentPowerKw !== null && row.currentPowerKw !== undefined
              ? Number(row.currentPowerKw).toLocaleString(undefined, { maximumFractionDigits: 1 })
              : 'No reading'}
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {row.latestReadingTimestamp ? formatTimestamp(row.latestReadingTimestamp) : 'No readings recorded'}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => (
        <StatusIndicator
          tone={PLANT_STATUS_TONE[row.status] || 'neutral'}
          label={row.status}
          title={row.reason}
        />
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      render: (row) => (
        <div className={styles.rowActions}>
          <Link
            to={`/plants/${encodeURIComponent(row.plant.plant_id)}`}
            className="btn btn-ghost btn-sm"
            title="View plant details"
            aria-label={`View details for ${row.plant.plant_id}`}
          >
            <ArrowRight size={14} />
          </Link>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => handleOpenEdit(row.plant)}
            aria-label={`Edit ${row.plant.plant_id}`}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ color: 'var(--color-danger)' }}
            onClick={() => setDeletingPlant(row.plant)}
            aria-label={`Delete ${row.plant.plant_id}`}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <PageHeader
        breadcrumb="SOLAR PLANTS"
        title="Solar Plants"
        subtitle="Add your solar power sites, update their size and location, or open a plant to inspect its readings and forecasts."
        actions={
          <div className={styles.headerActions}>
            <span className={`tabular-nums ${styles.countPill}`}>
              {plants.length} plant{plants.length === 1 ? '' : 's'} • {totalCapacityMw.toFixed(2)} MW
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={refresh}
              disabled={loading}
              title="Reload the list of solar plants from the server"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
            <Link
              to="/site-suitability"
              className="btn btn-secondary btn-sm"
              title="Screen districts for promising places to build a new solar plant"
            >
              <Compass size={14} />
              <span>Site Recommendations</span>
            </Link>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleOpenAdd}
              title="Open the form to register a new solar power plant"
            >
              <Plus size={15} />
              <span>Add Plant</span>
            </button>
          </div>
        }
      />

      <HelpPanel
        storageKey="tejas.help.plants"
        title="Managing Your Solar Plants"
        summary="Each card below represents a real solar site. Registering a plant saves its size and location so TEJAS can look up weather, estimate generation, and monitor alerts."
        needs="Your plant's name, capacity (MW), and location (via map pin, search, or coordinates)."
        firstAction="Use the button in the top-right bar to register a new site, or select an existing card to open its full summary."
        outcome="Once saved, the plant appears across Overview, Generation, Forecasts, and Monitoring."
      />

      <section className={`surface-card ${styles.toolbar}`} aria-label="Plant filters">
        <div className={styles.filtersLeft}>
          <div className={styles.searchWrap}>
            <Search size={15} className={styles.searchIcon} />
            <input
              type="search"
              className={`input-field ${styles.searchInput}`}
              placeholder="Search by plant name or ID..."
              aria-label="Search plants"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            className={`select-field ${styles.filterSelect}`}
            aria-label="Filter by plant type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="all">All Types</option>
            {plantTypes.map((type) => (
              <option key={type} value={type}>
                {type.replace(/_/g, ' ')}
              </option>
            ))}
          </select>

          <select
            className={`select-field ${styles.filterSelect}`}
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value={PLANT_STATUS.DATA_AVAILABLE}>{PLANT_STATUS.DATA_AVAILABLE}</option>
            <option value={PLANT_STATUS.STALE_DATA}>{PLANT_STATUS.STALE_DATA}</option>
            <option value={PLANT_STATUS.AWAITING_DATA}>{PLANT_STATUS.AWAITING_DATA}</option>
            <option value={PLANT_STATUS.CONNECTION_OFFLINE}>{PLANT_STATUS.CONNECTION_OFFLINE}</option>
          </select>
        </div>

        <div className={styles.viewToggle} role="group" aria-label="View mode">
          <button
            type="button"
            className={`${styles.toggleBtn} ${viewMode === 'grid' ? styles.toggleBtnActive : ''}`}
            onClick={() => setViewMode('grid')}
            aria-pressed={viewMode === 'grid'}
          >
            <LayoutGrid size={14} />
            <span>Grid</span>
          </button>
          <button
            type="button"
            className={`${styles.toggleBtn} ${viewMode === 'list' ? styles.toggleBtnActive : ''}`}
            onClick={() => setViewMode('list')}
            aria-pressed={viewMode === 'list'}
          >
            <List size={14} />
            <span>List</span>
          </button>
        </div>
      </section>

      {loading ? (
        <LoadingState variant="cards" cards={4} message="Loading solar plants..." />
      ) : error ? (
        <ErrorState
          title="Failed to load solar plants"
          message="We couldn't load your registered solar plants. Check your connection and try again."
          error={error}
          onRetry={refresh}
        />
      ) : plants.length === 0 ? (
        <EmptyState
          icon={Cpu}
          title="No solar plants registered"
          description="You haven't added any solar sites yet."
          whyItMatters="TEJAS needs each plant's capacity and coordinates before generating forecasts or tracking readings."
          nextStep="Click Add Plant above to register your first solar facility."
          action={
            <button type="button" className="btn btn-primary" onClick={handleOpenAdd}>
              <Plus size={15} />
              <span>Add Plant</span>
            </button>
          }
        />
      ) : filteredPlants.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No plants match your filters"
          description="Adjust the search query, plant type, or status filter."
          action={
            <button type="button" className="btn btn-secondary" onClick={resetFilters}>
              Clear Filters
            </button>
          }
        />
      ) : viewMode === 'grid' ? (
        <div className={styles.grid}>
          {filteredPlants.map((item) => (
            <PlantCard
              key={item.plant.plant_id}
              plant={item.plant}
              currentPowerKw={item.currentPowerKw}
              latestReadingTimestamp={item.latestReadingTimestamp}
              status={item.status}
              statusReason={item.reason}
              activeAlertCount={item.activeAlertCount}
              onEdit={handleOpenEdit}
              onDelete={setDeletingPlant}
            />
          ))}
        </div>
      ) : (
        <DataTable
          columns={tableColumns}
          rows={filteredPlants}
          rowKey={(row) => row.plant.plant_id}
        />
      )}

      <PlantFormModal
        open={formOpen}
        initialPlant={editingPlant}
        onClose={() => {
          setFormOpen(false);
          setEditingPlant(null);
        }}
        onSaved={handlePlantSaved}
      />

      <ConfirmDialog
        open={Boolean(deletingPlant)}
        title={`Delete ${deletingPlant?.plant_name || deletingPlant?.plant_id}?`}
        description={`Deleting "${deletingPlant?.plant_id}" will permanently remove the plant and cascade-delete all associated forecasts, actual readings, and alerts in MySQL.`}
        confirmLabel="Delete Plant"
        tone="danger"
        loading={deleteLoading}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingPlant(null)}
      />
    </div>
  );
}
