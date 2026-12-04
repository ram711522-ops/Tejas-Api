import { Activity, AlertTriangle, CheckCircle2, Cpu, Zap } from 'lucide-react';
import { formatRelativeTime, formatTimestamp } from '../../utils/date';
import styles from './ActivityFeed.module.css';

const EVENT_CONFIG = {
  plant: { icon: Cpu, cls: styles.iconReading },
  alert: { icon: AlertTriangle, cls: styles.iconAlert },
  resolved: { icon: CheckCircle2, cls: styles.iconResolved },
  forecast: { icon: Zap, cls: styles.iconForecast },
  reading: { icon: Activity, cls: styles.iconReading },
};

export function ActivityFeed({ events = [] }) {
  return (
    <section className={`surface-card ${styles.panel}`} aria-label="Recent Activity">
      <div className={styles.header}>
        <h2 className={styles.title}>Recent Activity</h2>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Latest recorded system events
        </span>
      </div>

      {events.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          No recorded readings, forecasts, or alert events yet.
        </p>
      ) : (
        <div className={styles.list}>
          {events.map((event) => {
            const cfg = EVENT_CONFIG[event.type] || EVENT_CONFIG.reading;
            const Icon = cfg.icon;
            return (
              <div key={event.id} className={styles.item}>
                <div className={`${styles.iconWrap} ${cfg.cls}`}>
                  <Icon size={14} />
                </div>
                <div className={styles.content}>
                  <div className={styles.itemTitle}>{event.title}</div>
                  <div className={styles.itemDetail}>{event.detail}</div>
                </div>
                <span className={styles.time} title={formatTimestamp(event.timestamp)}>
                  {formatRelativeTime(event.timestamp)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
