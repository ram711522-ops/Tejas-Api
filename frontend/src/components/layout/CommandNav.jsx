import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CalendarDays,
  Compass,
  Cpu,
  GitCompareArrows,
  LayoutDashboard,
  Menu,
  Moon,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/SettingsContext';
import { BackendStatus } from './BackendStatus';
import styles from './CommandNav.module.css';
import { CommandPalette } from './CommandPalette';

const NAV_ITEMS = [
  { code: '01', to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  {
    code: '02',
    to: '/plants',
    label: 'Solar Plants',
    icon: Cpu,
    matchPrefixes: ['/plants'],
  },
  {
    code: '03',
    to: '/historical',
    label: 'Generation',
    icon: CalendarDays,
    matchPrefixes: ['/historical', '/readings', '/generation'],
  },
  {
    code: '04',
    to: '/forecasts',
    label: 'Forecasts',
    icon: CalendarClock,
    matchPrefixes: ['/forecasts', '/future-prediction'],
  },
  {
    code: '05',
    to: '/site-suitability',
    label: 'Site Suitability',
    icon: Compass,
    matchPrefixes: ['/site-suitability'],
  },
  {
    code: '06',
    to: '/alerts',
    label: 'Monitoring & Analytics',
    icon: BarChart3,
    matchPrefixes: ['/alerts', '/comparison', '/analytics', '/monitoring'],
  },
];

const MOBILE_PRIMARY = NAV_ITEMS.slice(0, 4);

const MOBILE_MORE_ITEMS = [
  { to: '/site-suitability', label: 'Site Suitability', icon: Compass },
  { to: '/historical', label: 'Historical Generation', icon: CalendarDays },
  { to: '/readings', label: 'Actual Readings', icon: Activity },
  { to: '/comparison', label: 'Comparison', icon: GitCompareArrows },
  { to: '/alerts', label: 'Alerts', icon: AlertTriangle },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
];

function isModuleActive(item, pathname) {
  if (item.end) return pathname === '/';
  const prefixes = item.matchPrefixes || [item.to];
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function CommandNav() {
  const { settings, toggleTheme } = useSettings();
  const { pathname } = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    const handleKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  return (
    <>
      <header className={styles.ribbon}>
        <div className={styles.brandCluster}>
          <NavLink to="/" className={styles.brandLink}>
            <div className={styles.solarEmblem} aria-hidden="true">
              <svg width="32" height="32" viewBox="0 0 32 32">
                <circle
                  cx="16"
                  cy="16"
                  r="13"
                  fill="none"
                  stroke="rgba(245, 158, 11, 0.35)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  className={styles.emblemRing}
                />
                <circle cx="16" cy="16" r="6" fill="#f59e0b" />
                <circle cx="16" cy="16" r="9.5" fill="none" stroke="#f59e0b" strokeOpacity="0.4" />
              </svg>
            </div>
            <div>
              <span className={styles.brandName}>TEJAS</span>
              <span className={styles.brandTag}>SOLAR INTELLIGENCE</span>
            </div>
          </NavLink>
        </div>

        <nav className={styles.navRail} aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isModuleActive(item, pathname);
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={`${styles.navItem} ${active ? styles.navItemActive : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                <span className={styles.navCode}>{item.code}</span>
                <Icon size={14} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className={styles.rightCluster}>
          <button
            type="button"
            className={styles.cmdBtn}
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command search"
            title="Search pages and solar plants (Ctrl+K)"
          >
            <Search size={13} />
            <span className={styles.cmdLabel}>Search</span>
            <span className={styles.kbd}>Ctrl K</span>
          </button>

          <BackendStatus />

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            title={settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {settings.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      {/* Mobile Bottom Dock */}
      <nav className={styles.mobileDock} aria-label="Mobile navigation">
        {MOBILE_PRIMARY.map((item) => {
          const Icon = item.icon;
          const active = isModuleActive(item, pathname);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={`${styles.dockLink} ${active ? styles.dockLinkActive : ''}`}
            >
              <Icon size={18} />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          className={`${styles.dockLink} ${moreOpen ? styles.dockLinkActive : ''}`}
          onClick={() => setMoreOpen((v) => !v)}
          aria-label="More navigation routes"
        >
          {moreOpen ? <X size={18} /> : <Menu size={18} />}
          <span>More</span>
        </button>
      </nav>

      {moreOpen ? (
        <div
          className={styles.moreSheetBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) setMoreOpen(false);
          }}
        >
          <div className={styles.moreSheet} role="dialog" aria-label="Additional views">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="eyebrow">TEJAS Modules</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setMoreOpen(false)}
                aria-label="Close navigation menu"
              >
                <X size={15} />
              </button>
            </div>
            {MOBILE_MORE_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className="btn btn-secondary"
                  style={{ justifyContent: 'flex-start' }}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </div>
        </div>
      ) : null}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
