import { InfoTooltip } from './InfoTooltip';
import styles from './HelpComponents.module.css';

/**
 * Plain-English field guidance rendered directly beneath form controls.
 * Clearly shows required/optional state, expected units, examples, and tap-to-expand context.
 */
export function FieldHelp({
  description,
  example,
  unit,
  required = false,
  optional = false,
  moreInfoTitle,
  moreInfo,
}) {
  if (!description && !example && !unit && !required && !optional && !moreInfo) {
    return null;
  }

  return (
    <div className={styles.fieldHelp}>
      {(required || optional || unit) ? (
        <div className={styles.fieldHelpMeta}>
          {required ? <span className={styles.reqTag}>Required</span> : null}
          {optional ? <span className={styles.optTag}>Optional</span> : null}
          {unit ? <span className={styles.unitTag}>Unit: {unit}</span> : null}
        </div>
      ) : null}
      {description ? <span>{description}</span> : null}
      {example ? <span className={styles.fieldExample}>Example: {example}</span> : null}
      {moreInfo ? (
        <InfoTooltip label="More info" title={moreInfoTitle} summary={moreInfo} />
      ) : null}
    </div>
  );
}
