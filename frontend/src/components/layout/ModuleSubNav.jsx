import { NavLink } from 'react-router-dom';
import styles from './ModuleSubNav.module.css';

export function ModuleSubNav({ label = 'Section views', items = [] }) {
  if (!items || items.length === 0) return null;

  return (
    <nav className={styles.subNav} aria-label={label}>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              `${styles.tab} ${isActive ? styles.tabActive : ''}`
            }
          >
            {Icon ? <Icon size={14} /> : null}
            <span>{item.label}</span>
          </NavLink>
        );
      })}
    </nav>
  );
}
