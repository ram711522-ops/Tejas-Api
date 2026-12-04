import styles from './PageHeader.module.css';

export function PageHeader({ title, subtitle, breadcrumb, eyebrow, actions }) {
  const metaLabel = breadcrumb || eyebrow;
  return (
    <div className={styles.header}>
      <div>
        {metaLabel ? <div className={styles.meta}>{metaLabel}</div> : null}
        <h1 className={styles.title}>{title}</h1>
        {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </div>
  );
}
