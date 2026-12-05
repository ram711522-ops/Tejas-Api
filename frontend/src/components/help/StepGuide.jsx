import styles from './HelpComponents.module.css';

/**
 * Numbered step guide showing sequential actions or progress cleanly on desktop and mobile.
 */
export function StepGuide({ steps = [], currentStep = null, label = 'Workflow steps' }) {
  if (!Array.isArray(steps) || steps.length === 0) return null;

  return (
    <ol className={styles.stepList} aria-label={label}>
      {steps.map((step, index) => {
        const stepNum = index + 1;
        const isDone =
          step.status === 'done' || (currentStep !== null && stepNum < currentStep);
        const isActive =
          step.status === 'active' || (currentStep !== null && stepNum === currentStep);

        return (
          <li
            key={step.id || step.title || stepNum}
            className={`${styles.stepItem} ${
              isActive ? styles.stepItemActive : isDone ? styles.stepItemDone : ''
            }`}
          >
            <span className={styles.stepNumber} aria-hidden="true">
              {isDone ? '✓' : stepNum}
            </span>
            <div className={styles.stepText}>
              <span className={styles.stepTitle}>{step.title}</span>
              {step.description ? (
                <span className={styles.stepDesc}>{step.description}</span>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
