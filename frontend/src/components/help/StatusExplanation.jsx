import styles from './HelpComponents.module.css';

/**
 * Translates operational or data-quality statuses into plain-English meaning and next action.
 */
export function StatusExplanation({ title, meaning, nextStep }) {
  if (!title && !meaning && !nextStep) return null;

  return (
    <div className={styles.statusExplain}>
      {title ? <div className={styles.statusExplainTitle}>{title}</div> : null}
      {meaning ? <div>{meaning}</div> : null}
      {nextStep ? (
        <div>
          <strong>Next step:</strong> {nextStep}
        </div>
      ) : null}
    </div>
  );
}
