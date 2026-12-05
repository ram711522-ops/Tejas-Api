import { useState } from 'react';
import { HelpCircle, Lightbulb, X } from 'lucide-react';
import styles from './HelpComponents.module.css';

function readDismissed(storageKey) {
  if (!storageKey) return false;
  try {
    return globalThis?.localStorage?.getItem(storageKey) === 'dismissed';
  } catch {
    return false;
  }
}

function writeDismissed(storageKey, dismissed) {
  if (!storageKey) return;
  try {
    if (dismissed) {
      globalThis?.localStorage?.setItem(storageKey, 'dismissed');
    } else {
      globalThis?.localStorage?.removeItem(storageKey);
    }
  } catch {
    // Ignore storage unavailability
  }
}

/**
 * Concise, dismissible, re-openable introductory guide for first-time users.
 */
export function HelpPanel({
  storageKey,
  title,
  summary,
  needs,
  firstAction,
  outcome,
  defaultDismissed = false,
}) {
  const [dismissed, setDismissed] = useState(() =>
    storageKey ? readDismissed(storageKey) : defaultDismissed
  );

  const handleDismiss = () => {
    setDismissed(true);
    writeDismissed(storageKey, true);
  };

  const handleOpen = () => {
    setDismissed(false);
    writeDismissed(storageKey, false);
  };

  if (dismissed) {
    return (
      <div className={styles.helpReopenBar}>
        <button type="button" className={styles.helpReopenBtn} onClick={handleOpen}>
          <HelpCircle size={13} aria-hidden="true" />
          <span>How this page works</span>
        </button>
      </div>
    );
  }

  return (
    <section className={styles.helpPanel} aria-label={`${title || 'Page'} guide`}>
      <div className={styles.helpPanelTop}>
        <div>
          <h2 className={styles.helpPanelHeading}>
            <Lightbulb size={16} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />
            <span>{title}</span>
          </h2>
          {summary ? <p className={styles.helpPanelSummary}>{summary}</p> : null}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleDismiss}
          aria-label={`Hide ${title || 'guide'}`}
          title="Hide quick guide (you can reopen it anytime)"
        >
          <X size={14} />
          <span>Hide Guide</span>
        </button>
      </div>

      {(needs || firstAction || outcome) ? (
        <div className={styles.helpFactsGrid}>
          {needs ? (
            <div className={styles.helpFactBox}>
              <span className={styles.helpFactLabel}>What You Need</span>
              <span>{needs}</span>
            </div>
          ) : null}
          {firstAction ? (
            <div className={styles.helpFactBox}>
              <span className={styles.helpFactLabel}>First Step</span>
              <span>{firstAction}</span>
            </div>
          ) : null}
          {outcome ? (
            <div className={styles.helpFactBox}>
              <span className={styles.helpFactLabel}>What You Will See</span>
              <span>{outcome}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
