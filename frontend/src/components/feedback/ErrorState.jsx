import { AlertTriangle, RefreshCw } from 'lucide-react';
import styles from './ErrorState.module.css';

export function ErrorState({
  title = 'Something went wrong while loading this section',
  error,
  message,
  guidance,
  onRetry,
  retryLabel = 'Retry',
}) {
  const displayMessage = error?.isAuthError
    ? `${message || error?.message || 'Unauthorized request.'} Verify HTTP Basic credentials in Settings → Profile & Access.`
    : message ||
      error?.message ||
      'We could not reach the TEJAS server. Check your connection and try again.';
  const statusTag = error?.status ? ` (HTTP ${error.status})` : '';
  const helpfulNext =
    guidance ||
    (error?.isAuthError
      ? 'Check your sign-in details in Connection Settings, then click Retry.'
      : 'Check the Backend Status indicator at the top and click Retry.');

  return (
    <div className={styles.card} role="alert">
      <div className={styles.body}>
        <AlertTriangle size={20} className={styles.icon} />
        <div>
          <div className={styles.title}>
            {title}
            {statusTag}
          </div>
          <p className={styles.message}>{displayMessage}</p>
          <p className={styles.message} style={{ opacity: 0.78 }}>
            <strong>What to do next:</strong> {helpfulNext}
          </p>
        </div>
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <RefreshCw size={14} />
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
