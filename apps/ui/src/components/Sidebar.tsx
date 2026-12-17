// The main menu: Project, Routines, Test plans, History, Accessibility, Android.
import { Accessibility, BriefcaseBusiness, Smartphone, History, ListChecks, ListOrdered, PanelLeftClose, PanelLeftOpen, Play, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink } from 'react-router';
import { loadPref, savePref } from '../lib/prefs.ts';
import { useWorkspace } from '../lib/queries.ts';
import { Badge } from './ui.tsx';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

/** The project (sites, accounts), the routines, the test plans. */
const PAGES: NavItem[] = [
  { to: '/project', label: 'Project', icon: BriefcaseBusiness },
  { to: '/routines', label: 'Routines', icon: ListChecks },
  { to: '/plans', label: 'Test plans', icon: ListOrdered },
  { to: '/history', label: 'History', icon: History },
  { to: '/accessibility', label: 'Accessibility', icon: Accessibility },
  { to: '/android', label: 'Android', icon: Smartphone },
];

const SIDEBAR_KEY = 'pwt.sidebar';
const NARROW = '(max-width: 1200px)';
type SidebarMode = 'collapsed' | 'expanded';

/**
 * Collapsed (icons only) or expanded: the user's choice, remembered; until they
 * choose, icons only when the window is 1200px wide or less. Applied as
 * data-sidebar on <html> (index.html sets it before the first paint).
 */
function useSidebarMode(): [SidebarMode, () => void] {
  const [choice, setChoice] = useState<SidebarMode | null>(() => {
    const saved = loadPref(SIDEBAR_KEY);
    return saved === 'collapsed' || saved === 'expanded' ? saved : null;
  });
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const mode: SidebarMode = choice ?? (narrow ? 'collapsed' : 'expanded');
  useEffect(() => {
    document.documentElement.dataset.sidebar = mode;
  }, [mode]);
  const toggle = () => {
    const next = mode === 'collapsed' ? 'expanded' : 'collapsed';
    setChoice(next);
    savePref(SIDEBAR_KEY, next);
  };
  return [mode, toggle];
}

export function Sidebar() {
  const { data: ws } = useWorkspace();
  // Problems in the workspace's files show on the Project page.
  const issues = ws?.issues.length ?? 0;
  const [mode, toggle] = useSidebarMode();
  const collapsed = mode === 'collapsed';

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand__mark">
          <Play size={12} fill="currentColor" />
        </span>
        <span className="brand__name">
          Playwrite<span>Tester</span>
        </span>
      </div>
      <nav className="nav">
        {PAGES.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className="nav__link" title={label}>
            <Icon size={16} />
            {label}
            {to === '/project' && issues > 0 && <Badge tone="warn">{issues}</Badge>}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar__foot">
        <button
          type="button"
          className="nav__link sidebar__toggle"
          onClick={toggle}
          title={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar to icons'}
          aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
          aria-expanded={!collapsed}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          Collapse
        </button>
      </div>
    </aside>
  );
}
