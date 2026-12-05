import styles from './HelpComponents.module.css';

/**
 * Organizes complex forms into logical, plain-English sections or numbered steps.
 */
export function FormSection({ step, title, ariaLabel, description, children }) {
  return (
    <section className={styles.formSection} aria-label={ariaLabel || title}>
      <div className={styles.formSectionHeader}>
        {step ? <span className={styles.formSectionStep}>{step}</span> : null}
        {title ? <h3 className={styles.formSectionTitle}>{title}</h3> : null}
        {description ? <p className={styles.formSectionDesc}>{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
