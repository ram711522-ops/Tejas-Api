import { InfoTooltip } from './InfoTooltip';
import styles from './HelpComponents.module.css';

/**
 * Concise plain-English explanation below a KPI or score, with optional expandable details.
 */
export function MetricExplanation({ summary, detailTitle, detail }) {
  if (!summary && !detail) return null;

  return (
    <div className={styles.metricExplain}>
      {summary ? <span>{summary}</span> : null}
      {detail ? (
        <InfoTooltip label="What does this mean?" title={detailTitle} summary={detail} />
      ) : null}
    </div>
  );
}
