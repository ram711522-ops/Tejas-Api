import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Info, RefreshCw, Zap } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { listPlants } from '../api/plantsApi';
import { ErrorState } from '../components/feedback/ErrorState';
import { FuturePredictionPanel } from '../components/forecasts/FuturePredictionPanel';
import { PageHeader } from '../components/layout/PageHeader';
import styles from './FuturePredictionPage.module.css';

const WORKFLOW_STEPS = [
  '01 Select Solar Plant',
  '02 Choose Target Date & Hour',
  '03 Fetch Plant-Coordinate Weather',
  '04 Inspect ML Prediction & Reasoning',
];

export function FuturePredictionPage() {
  const [searchParams] = useSearchParams();
  const initialPlantId = searchParams.get('plant_id') || '';

  const [plants, setPlants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadPlants = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const list = await listPlants(undefined, { force });
      setPlants(list);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlants(false);
  }, [loadPlants]);

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="SECTOR 04 · WEATHER-DRIVEN SVR FORECASTING"
        title="Future Power Prediction"
        subtitle="Select a registered solar plant, target date, and local hour to fetch Open-Meteo hourly weather at the plant's stored coordinates and preview expected electricity generation."
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => loadPlants(true)}
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              <span>Refresh Plants</span>
            </button>
            <Link to="/forecasts" className="btn btn-secondary btn-sm">
              <Zap size={14} />
              <span>View Saved Forecasts</span>
              <ArrowRight size={13} />
            </Link>
          </div>
        }
      />

      <div className={styles.stepsStrip} aria-label="Future prediction workflow steps">
        {WORKFLOW_STEPS.map((label) => (
          <div key={label} className={styles.stepChip}>
            {label}
          </div>
        ))}
      </div>

      <div className={styles.noticeBanner} role="note">
        <Info size={15} style={{ color: 'var(--color-info)', flexShrink: 0, marginTop: 1 }} />
        <span>
          <strong>Preview-Only Operation:</strong> Generating a future prediction does not write to
          saved forecast history. To save live predictions to the database, use{' '}
          <Link to="/forecasts" className={styles.inlineLink}>
            Forecasts → Automatic Prediction Workflow
          </Link>
          .
        </span>
      </div>

      {error && plants.length === 0 ? (
        <ErrorState
          title="Failed to load solar plants for future prediction"
          error={error}
          onRetry={() => loadPlants(true)}
        />
      ) : (
        <FuturePredictionPanel
          plants={plants}
          plantsLoading={loading}
          initialPlantId={initialPlantId}
        />
      )}
    </div>
  );
}
