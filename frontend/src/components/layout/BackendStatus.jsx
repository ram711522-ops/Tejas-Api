import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Server, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  getConnectionSnapshot,
  getSystemHealth,
  subscribeSystemHealth,
} from '../../api/systemApi';
import { useSettings } from '../../context/SettingsContext';
import { StatusIndicator } from '../data-display/StatusIndicator';
import styles from './BackendStatus.module.css';

const DEFAULT_POLL_MS = 30000;

function formatCheckTime(isoString) {
  if (!isoString) return 'Not yet checked';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return 'Not yet checked';
  return dt.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function BackendStatus({ pollIntervalMs = DEFAULT_POLL_MS }) {
  const { settings } = useSettings();
  const initialSnapshot = getConnectionSnapshot();

  const [health, setHealth] = useState(initialSnapshot.health);
  const [healthError, setHealthError] = useState(initialSnapshot.healthError);
  const [authRequired, setAuthRequired] = useState(initialSnapshot.authRequired);
  const [lastSuccessAt, setLastSuccessAt] = useState(initialSnapshot.lastSuccessAt);
  const [loading, setLoading] = useState(!initialSnapshot.health && !initialSnapshot.healthError);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const inflightRef = useRef(false);
  const containerRef = useRef(null);

  const checkHealth = useCallback(async (force = false) => {
    if (inflightRef.current && force) return;
    inflightRef.current = true;
    setLoading(true);
    try {
      const data = await getSystemHealth(undefined, { force });
      setHealth(data);
      setHealthError(null);
      const snap = getConnectionSnapshot();
      setLastSuccessAt(snap.lastSuccessAt || new Date().toISOString());
    } catch (err) {
      if (!err?.isCanceled) {
        setHealth(null);
        setHealthError(err);
      }
    } finally {
      inflightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkHealth(false);
  }, [checkHealth, settings.apiBaseUrl]);

  useEffect(() => {
    return subscribeSystemHealth((event) => {
      if (event.data) {
        setHealth(event.data);
        setHealthError(null);
      } else if (event.error) {
        setHealth(null);
        setHealthError(event.error);
      }
      if (typeof event.authRequired === 'boolean') {
        setAuthRequired(event.authRequired);
      }
      if (event.lastSuccessAt) {
        setLastSuccessAt(event.lastSuccessAt);
      }
    });
  }, []);

  useEffect(() => {
    if (!pollIntervalMs || pollIntervalMs <= 0) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (!inflightRef.current) {
        checkHealth(true);
      }
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [pollIntervalMs, checkHealth]);

  useEffect(() => {
    if (!detailsOpen) return undefined;
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setDetailsOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setDetailsOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [detailsOpen]);

  let tone = 'neutral';
  let label = 'Connecting...';
  if (!loading || health || healthError) {
    if (healthError || !health) {
      tone = 'danger';
      label = 'Backend Disconnected';
    } else if (authRequired) {
      tone = 'warning';
      label = 'Authentication Required';
    } else {
      tone = 'success';
      label = 'Backend Connected';
    }
  }

  const timeLabel = lastSuccessAt ? formatCheckTime(lastSuccessAt) : 'Pending';
  const showRetryText = tone === 'danger' || tone === 'warning';
  const dbStateText = !health
    ? 'Unverified (Backend unreachable)'
    : health.database?.connected
      ? 'Database Connected'
      : 'Database Disconnected';

  return (
    <div className={styles.wrap} ref={containerRef}>
      <button
        type="button"
        className={styles.statusBtn}
        onClick={() => setDetailsOpen((v) => !v)}
        aria-expanded={detailsOpen}
        aria-label={`Backend status: ${label}. Click for details.`}
        title={
          lastSuccessAt
            ? `${label} • Last check: ${timeLabel}`
            : `${label} • Checking ${settings.apiBaseUrl}/health`
        }
      >
        <StatusIndicator tone={tone} label={label} />
        <span className={styles.checkedTime}>
          {lastSuccessAt ? timeLabel : '—'}
        </span>
      </button>

      <button
        type="button"
        className={`${styles.retryBtn} ${showRetryText ? styles.retryBtnLabeled : ''}`}
        onClick={() => checkHealth(true)}
        disabled={loading}
        aria-label="Retry backend connection"
        title="Check backend connection now"
      >
        <RefreshCw size={12} className={loading ? 'spin' : ''} />
        {showRetryText ? <span>Retry</span> : null}
      </button>

      {detailsOpen ? (
        <div
          className={styles.popover}
          role="dialog"
          aria-label="Backend connection status details"
        >
          <div className={styles.popoverHeader}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Server size={14} style={{ color: 'var(--color-accent)' }} />
              <span className={styles.popoverTitle}>Backend Connection</span>
            </div>
            <StatusIndicator tone={tone} label={label} />
          </div>

          <dl className={styles.metaList}>
            <div className={styles.metaRow}>
              <dt>API Target</dt>
              <dd className="mono">{settings.apiBaseUrl}</dd>
            </div>
            <div className={styles.metaRow}>
              <dt>Last Successful Check</dt>
              <dd className="mono">{formatCheckTime(lastSuccessAt)}</dd>
            </div>
            <div className={styles.metaRow}>
              <dt>Database Probe (/health)</dt>
              <dd className="mono">{dbStateText}</dd>
            </div>
            <div className={styles.metaRow}>
              <dt>Prediction Model</dt>
              <dd className="mono">
                {!health ? 'Unknown' : health.model_loaded ? 'Loaded' : 'Not Loaded'}
              </dd>
            </div>
          </dl>

          {healthError ? (
            <div className={styles.errorBox} role="alert">
              {healthError.message || 'Unable to reach /health endpoint.'}
            </div>
          ) : null}

          {authRequired ? (
            <div className={styles.authBox} role="alert">
              <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                A protected API request returned HTTP 401. Configure valid API credentials to load
                and save data.
              </span>
            </div>
          ) : null}

          <p className={styles.scopeNote}>
            The public <code>/health</code> check confirms API server reachability. Data operations
            independently verify authentication and database queries.
          </p>

          <div className={styles.popoverActions}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => checkHealth(true)}
              disabled={loading}
            >
              <RefreshCw size={12} className={loading ? 'spin' : ''} />
              <span>{loading ? 'Checking...' : 'Retry Connection'}</span>
            </button>
            <Link
              to="/settings"
              className="btn btn-ghost btn-sm"
              onClick={() => setDetailsOpen(false)}
            >
              Connection Settings
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
