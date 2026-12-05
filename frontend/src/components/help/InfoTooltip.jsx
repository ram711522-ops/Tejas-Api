import { useId, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import styles from './HelpComponents.module.css';

/**
 * Touch-friendly info disclosure trigger ("What does this mean?").
 * Opens/closes cleanly on click/tap rather than depending on hover tooltips.
 */
export function InfoTooltip({
  label = 'What does this mean?',
  title,
  summary,
  children,
  defaultOpen = false,
}) {
  const [open, setOpen] = useState(defaultOpen);
  const drawerId = useId();

  if (!summary && !children) return null;

  return (
    <div className={styles.infoWrap}>
      <button
        type="button"
        className={styles.infoBtn}
        aria-expanded={open}
        aria-controls={drawerId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <HelpCircle size={12} aria-hidden="true" />
        <span>{label}</span>
      </button>

      {open ? (
        <div id={drawerId} className={styles.infoDrawer} role="note">
          {title ? <div className={styles.infoDrawerTitle}>{title}</div> : null}
          {summary ? <div>{summary}</div> : null}
          {children}
        </div>
      ) : null}
    </div>
  );
}
