import { Activity, AlertTriangle, BarChart3, CalendarDays, GitCompareArrows } from 'lucide-react';

export const GENERATION_TABS = [
  { to: '/historical', label: 'Historical Generation', icon: CalendarDays },
  { to: '/readings', label: 'Actual Readings', icon: Activity },
];

export const MONITORING_TABS = [
  { to: '/alerts', label: 'Alerts', icon: AlertTriangle },
  { to: '/comparison', label: 'Comparison', icon: GitCompareArrows },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
];
