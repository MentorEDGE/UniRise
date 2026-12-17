import { useEffect, useRef, useState } from 'react';
import { NotificationBell } from './Notifications';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { adminApi, logout, useStore } from '../lib/store';
import { Logo } from './Logo';
import { ThemeToggle } from './ThemeToggle';
import type { EntityKind, Role, Settings } from '../lib/types';
import { kindOn } from '../lib/types';

type MenuEntry = { label: string; to: string; /** hidden when the institution does not use this record type */ kind?: EntityKind } | { label: string; action: 'logout' } | 'sep';
interface MenuDef { label: string; to?: string; items?: MenuEntry[]; icon?: keyof typeof NAV_ICONS; /** hidden when the institution does not use this record type (G28) */ kind?: EntityKind }

const nic = (d: ReactNode) => <svg className="nav-ic" viewBox="0 0 24 24" aria-hidden>{d}</svg>;
const NAV_ICONS = {
  faculty: nic(<><circle cx="9" cy="8" r="3.2" /><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5" /><circle cx="17" cy="9" r="2.4" /><path d="M16 14.6c2.6-.2 4.6 1.4 5 4.4" /></>),
  publications: nic(<><path d="M4 5.5c2.7-1 5.3-1 8 .7v13.3c-2.7-1.7-5.3-1.7-8-.7Z" /><path d="M20 5.5c-2.7-1-5.3-1-8 .7v13.3c2.7-1.7 5.3-1.7 8-.7Z" /></>),
  grants: nic(<><circle cx="12" cy="12" r="8" /><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.2 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.2 0-2.2-.4-2.8-1.2M12 6.5V8M12 16v1.5" /></>),
  fdp: nic(<><path d="m12 4 9 4.5-9 4.5-9-4.5Z" /><path d="M7 10.8v4.4c1.4 1.3 3.1 1.9 5 1.9s3.6-.6 5-1.9v-4.4M21 8.5v5" /></>),
  conferences: nic(<><rect x="3.5" y="4" width="17" height="11" rx="1.8" /><path d="M12 15v3.5M8 20.5h8M7.5 8.5h9M7.5 11.5h5" /></>),
  ipr: nic(<><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.8.6 1.1 1.4 1.1 2.2h5c0-.8.3-1.6 1.1-2.2A6 6 0 0 0 12 3Z" /></>),
  awards: nic(<><path d="M7.5 4h9v5a4.5 4.5 0 0 1-9 0Z" /><path d="M7.5 6H4.5a3 3 0 0 0 3 3.5M16.5 6h3a3 3 0 0 1-3 3.5M12 13.5V17M8.5 20h7" /></>),
  reports: nic(<><path d="M4 20h16" /><rect x="5.5" y="12" width="3" height="5.5" rx="0.8" /><rect x="10.5" y="8" width="3" height="9.5" rx="0.8" /><rect x="15.5" y="4.5" width="3" height="13" rx="0.8" /></>),
  settings: nic(<><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6" /></>),
  home: nic(<><path d="m3.5 11 8.5-7 8.5 7" /><path d="M6 9.5V20h12V9.5M10 20v-5h4v5" /></>),
  profile: nic(<><circle cx="12" cy="8" r="3.6" /><path d="M5 20.5c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" /></>),
  network: nic(<><circle cx="12" cy="5.5" r="2.3" /><circle cx="5" cy="18" r="2.3" /><circle cx="19" cy="18" r="2.3" /><path d="m10.9 7.5-4.8 8.4M13.1 7.5l4.8 8.4M7.3 18h9.4" /></>),
  institution: nic(<><path d="M3 21h18" /><path d="M6 18v-7M10 18v-7M14 18v-7M18 18v-7" /><path d="m12 3 8 5H4Z" /></>),
  users: nic(<><circle cx="9" cy="8" r="3.2" /><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5" /><path d="M17 8v6M14 11h6" /></>),
  approvals: nic(<><path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6Z" /><path d="m8.8 12 2.2 2.2 4.2-4.4" /></>),
  students: nic(<><path d="m12 4 9 4.5-9 4.5-9-4.5Z" /><path d="M7 10.8v4.2c1.4 1.2 3.1 1.8 5 1.8" /><circle cx="17.5" cy="16.5" r="2.2" /><path d="M14 21c.4-1.6 1.8-2.6 3.5-2.6S20.6 19.4 21 21" /></>),
  industry: nic(<><path d="M3 20.5h18" /><path d="M4.5 20.5V10l5 3V10l5 3V6.5h5v14" /><path d="M16.5 9.5h1M16.5 13h1M16.5 16.5h1" /></>),
  seed: nic(<><path d="M12 21v-9" /><path d="M12 12c0-4 2.7-6.5 7-6.5 0 4.3-2.6 6.5-7 6.5Z" /><path d="M12 14.5c0-3.2-2.2-5.2-6-5.2 0 3.4 2.2 5.2 6 5.2Z" /><path d="M8 21h8" /></>),
};
const LOGOUT: MenuEntry = { label: 'Logout', action: 'logout' };

const SETTINGS: MenuDef = { label: 'Settings', icon: 'settings', items: [{ label: 'Change Password', to: '/account' }, 'sep', LOGOUT] };
/** Research record views shared by Top-Level Management and the Office of Research (read-only lists and reports). */
const RECORD_MENUS: MenuDef[] = [
  { label: 'Publications', icon: 'publications', kind: 'publications', items: [{ label: 'Publication View', to: '/publications' }, { label: 'Publication Reports', to: '/reports/publications' }] },
  { label: 'Grants and Fellowships', icon: 'grants', kind: 'grants', items: [{ label: 'Grant View', to: '/grants' }, { label: 'Grant Reports', to: '/reports/grants' }] },
  { label: 'Seed Money', icon: 'seed', kind: 'seedMoney', to: '/seed-money' },
  { label: 'Faculty Development Programmes', icon: 'fdp', kind: 'fdps', items: [{ label: 'FDP View', to: '/fdp' }, { label: 'FDP Reports', to: '/reports/fdps' }] },
  { label: 'Conferences', icon: 'conferences', kind: 'conferences', items: [{ label: 'Conference View', to: '/conferences' }, { label: 'Conference Reports', to: '/reports/conferences' }] },
  { label: 'Honours & Awards', icon: 'awards', kind: 'awards', items: [{ label: 'Honours & Awards View', to: '/awards' }, { label: 'Honours & Awards Reports', to: '/reports/awards' }] },
  { label: 'Intellectual Property', icon: 'ipr', kind: 'ipr', items: [{ label: 'Intellectual Property View', to: '/ipr' }, { label: 'Intellectual Property Reports', to: '/reports/ipr' }] },
  { label: 'Students', icon: 'students', kind: 'students', to: '/students' },
  { label: 'Industry', icon: 'industry', kind: 'industry', to: '/industry' },
];
const REPORTS: MenuDef = { label: 'Reports', icon: 'reports', items: [{ label: 'Annual Activity Report', to: '/reports/annual' }, 'sep', { label: 'Department Comparison', to: '/analytics/departments' }, { label: 'Participation & Compliance', to: '/analytics/participation' }] };

/** The menu bar for a role, without the record types the institution does not use (G28). */
export function menusFor(role: Role, pending: number, settings?: Settings): MenuDef[] {
  const used = (m: MenuDef) => !m.kind || !settings || kindOn(settings, m.kind);
  // The NAAC and NIRF reports appear only for institutions that switch them on (2026-12-01).
  const accreditation: MenuEntry[] = [...(settings?.reports?.naac ? [{ label: 'NAAC Criterion III: Research', to: '/reports/naac' }] : []), ...(settings?.reports?.nirf ? [{ label: 'NIRF: Research Data', to: '/reports/nirf' }] : [])];
  const withAccreditation = (m: MenuDef): MenuDef => (m === REPORTS && accreditation.length && m.items ? { ...m, items: [m.items[0], ...accreditation, ...m.items.slice(1)] } : m);
  const usedItems = (m: MenuDef): MenuDef => (m.items ? { ...m, items: m.items.filter((e) => typeof e === 'string' || !('kind' in e) || !e.kind || !settings || kindOn(settings, e.kind)) } : m);
  return roleMenus(role, pending).filter(used).map(usedItems).map(withAccreditation);
}

function roleMenus(role: Role, pending: number): MenuDef[] {
  if (role === 'faculty') {
    // Faculty work only with their own profile and records.
    return [
      { label: 'Profile', icon: 'profile', items: [{ label: 'My Research Profile', to: '/my-profile' }, { label: 'My Workspace', to: '/' }, { label: 'My Performance', to: '/performance' }, 'sep', { label: 'Print / Download CV', to: '/biodata' }] },
      { label: 'Publications', icon: 'publications', kind: 'publications', items: [{ label: 'My Publications', to: '/publications' }, { label: 'Add Publication', to: '/publications/entry' }] },
      { label: 'Grants', icon: 'grants', kind: 'grants', items: [{ label: 'My Grants and Fellowships', to: '/grants' }, { label: 'Add Grant / Fellowship', to: '/grants/entry' }] },
      { label: 'Seed Money', icon: 'seed', kind: 'seedMoney', items: [{ label: 'My Seed Money Projects', to: '/seed-money' }, { label: 'Apply for Seed Money', to: '/seed-money/entry' }] },
      { label: 'FDPs', icon: 'fdp', kind: 'fdps', items: [{ label: 'My FDPs', to: '/fdp' }, { label: 'Add FDP', to: '/fdp/entry' }] },
      { label: 'Conferences', icon: 'conferences', kind: 'conferences', items: [{ label: 'My Conferences', to: '/conferences' }, { label: 'Add Conference', to: '/conferences/entry' }, { label: 'Add Conference You Conducted', to: '/conferences/entry?conducted=1' }] },
      { label: 'Awards', icon: 'awards', kind: 'awards', items: [{ label: 'My Honours & Awards', to: '/awards' }, { label: 'Add Honour / Award', to: '/awards/entry' }] },
      { label: 'IP', icon: 'ipr', kind: 'ipr', items: [{ label: 'My Intellectual Property', to: '/ipr' }, { label: 'Add Patent / Copyright / Trademark', to: '/ipr/entry' }] },
      { label: 'Industry', icon: 'industry', kind: 'industry', items: [{ label: 'My Industry Projects', to: '/industry' }, { label: 'Add Industry Project', to: '/industry/entry' }] },
      // Student collaborations sit under Collaborations (2026-12-11); adding one is the button on that list and on My Workspace.
      { label: 'Collaborations', icon: 'network', items: [{ label: 'My Collaborations', to: '/collaborations' }, { label: 'Student Collaborations', to: '/students', kind: 'students' }] },
      { label: 'Submissions', icon: 'approvals', to: '/submissions' },
      SETTINGS,
    ];
  }
  if (role === 'office') {
    // The institution's administrator and verification authority.
    // Dashboard (home: the approval queue and the institution at a glance) and Approval come first: the daily work.
    return [
      { label: 'Dashboard', icon: 'home', to: '/' },
      { label: `Approval${pending ? ` (${pending})` : ''}`, icon: 'approvals', to: '/approvals' },
      { label: 'Faculty', icon: 'faculty', items: [{ label: 'Find Profiles', to: '/faculty' }, { label: 'Faculty Performance', to: '/analytics/faculty' }, { label: 'Research Networks', to: '/networks' }] },
      ...RECORD_MENUS,
      { label: 'Institution', icon: 'institution', items: [{ label: 'Institution & Departments', to: '/settings' }, { label: 'Custom Fields', to: '/settings/fields' }, { label: 'Option Lists', to: '/settings/lists' }, { label: 'Targets & Scoring', to: '/settings/targets' }, { label: 'Reports', to: '/settings/reports' }, { label: 'Integrations', to: '/settings/integrations' }, { label: 'Single Sign-On', to: '/settings/sso' }, { label: 'Notices', to: '/settings/notices' }] },
      { label: 'User Management', icon: 'users', items: [{ label: 'Users', to: '/office/users' }, { label: 'Audit Log', to: '/office/audit' }] },
      REPORTS,
      SETTINGS,
    ];
  }
  // Top-Level Management: read-only research intelligence for the institution.
  return [
    { label: 'Dashboard', icon: 'home', to: '/' },
    { label: 'Faculty', icon: 'faculty', items: [{ label: 'Find Profiles', to: '/faculty' }, { label: 'Faculty Performance', to: '/analytics/faculty' }, { label: 'Research Integrity', to: '/integrity' }] },
    ...RECORD_MENUS,
    { label: 'Research Networks', icon: 'network', to: '/networks' },
    REPORTS,
    SETTINGS,
  ];
}

/** Shorter labels for the single-row bar on mid-width screens; the full name stays in the tooltip and the accessible name. */
const SHORT: Record<string, string> = { 'Grants and Fellowships': 'Grants', 'Faculty Development Programmes': 'FDPs', 'Honours & Awards': 'Awards', 'Intellectual Property': 'IP', 'User Management': 'Users' };

function NavBar({ menus }: { menus: MenuDef[] }) {
  const [open, setOpenNow] = useState<string | null>(null);
  const [folded, setFolded] = useState(false); // narrow screens: the whole bar is a "Menu" button
  const nav = useNavigate();
  const loc = useLocation();
  const ref = useRef<HTMLElement>(null);
  // Hover opens a menu at once; leaving waits a moment, so the pointer can travel from the button
  // into the list (or slip off an edge briefly) without the list vanishing.
  const closeTimer = useRef<number | undefined>(undefined);
  const cancelClose = () => window.clearTimeout(closeTimer.current);
  const setOpen = (label: string | null) => { cancelClose(); setOpenNow(label); };
  const closeSoon = () => { cancelClose(); closeTimer.current = window.setTimeout(() => setOpenNow(null), 300); };
  useEffect(() => cancelClose, []);
  useEffect(() => { setOpen(null); setFolded(false); }, [loc.pathname]);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, []);
  const homeOwned = menus.some((m) => m.to === '/'); // e.g. Office: Approval is home, so '/' must not also light up Faculty
  const isActive = (m: MenuDef) => (m.to ? (m.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(m.to))
    : m.items?.some((i) => i !== 'sep' && 'to' in i && (loc.pathname === i.to || (i.to === '/faculty' && ((!homeOwned && loc.pathname === '/') || loc.pathname.startsWith('/faculty/'))))));

  const labelOf = (label: string) => SHORT[label]
    ? <><span className="nl-full">{label}</span><span className="nl-short" aria-hidden>{SHORT[label]}</span></>
    : label;

  return (
    <nav className={`nav no-print ${menus.length > 11 || menus.reduce((a, m) => a + m.label.length, 0) > 90 ? 'compact' : ''} ${menus.length >= 9 ? 'many' : ''} ${folded ? 'open' : ''}`} ref={ref} aria-label="Main menu">
      <div className="nav-m">
        <button type="button" className="nav-toggle" aria-expanded={folded} aria-controls="nav-list" onClick={() => setFolded(!folded)}>
          <svg viewBox="0 0 24 24" aria-hidden>{folded ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}</svg>
          Menu<small>{menus.find(isActive)?.label.replace(/ \(\d+\)$/, '')}</small>
        </button>
        <div className="nav-item nav-theme"><NotificationBell /><ThemeToggle /></div>
      </div>
      <div className="nav-list" id="nav-list">
      {menus.map((m) => (
        <div className="nav-item" key={m.label} onMouseEnter={() => (m.items ? setOpen(m.label) : open && closeSoon())} onMouseLeave={() => m.items && closeSoon()}>
          {m.to ? (
            <Link to={m.to} className={`nav-btn ${isActive(m) ? 'active' : ''}`} style={{ textDecoration: 'none' }}>{m.icon && NAV_ICONS[m.icon]}{labelOf(m.label)}</Link>
          ) : (
            <button className={`nav-btn ${isActive(m) ? 'active' : ''}`} aria-haspopup="true" aria-expanded={open === m.label} onClick={() => setOpen(open === m.label ? null : m.label)}>
              {m.icon && NAV_ICONS[m.icon]}{labelOf(m.label)}<span className="caret" aria-hidden>▾</span>
            </button>
          )}
          {m.items && open === m.label && (
            <div className="menu" role="menu">
              {m.items.map((i, idx) => i === 'sep' ? <div key={idx} className="menu-sep" />
                : 'to' in i ? <Link key={i.to + i.label} to={i.to} role="menuitem" onClick={() => setOpen(null)}>{i.label}</Link>
                : <button key={i.label} type="button" role="menuitem" onClick={async () => { setOpen(null); await logout(); nav('/'); }}>{i.label}</button>)}
            </div>
          )}
        </div>
      ))}
      <div className="nav-item nav-theme"><NotificationBell /><ThemeToggle /></div>
      </div>
    </nav>
  );
}

/** Entries waiting for the Office of Research, across institutions. Refreshed on navigation and after a review. */
function useOfficePending(enabled: boolean) {
  const loc = useLocation();
  const [n, setN] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => { const on = () => setTick((t) => t + 1); window.addEventListener('rdms:approvals', on); return () => window.removeEventListener('rdms:approvals', on); }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    adminApi<{ total: number }>('GET', '/office/approvals/count').then((r) => live && setN(r.total)).catch(() => {});
    return () => { live = false; };
  }, [enabled, loc.pathname, tick]);
  return n;
}

export function Layout() {
  const { user, institution, db } = useStore();
  const pending = useOfficePending(user?.role === 'office');
  if (!user) return null;
  return (
    <div className="app">
      <header className="hdr">
        <Link to="/" className="brand-home" style={{ display: 'flex', minWidth: 0, textDecoration: 'none', color: 'inherit' }} aria-label="UniRise by MentorEdge, home">
          <Logo />
        </Link>
        <div className="hdr-right">
          <span className="inst" title={institution?.name}>
            <span className="inst-name">{institution?.name ?? ''}</span>
          </span>
        </div>
      </header>
      <NavBar menus={menusFor(user.role, user.role === 'office' ? pending : 0, db.settings)} />
      <main><Outlet /></main>
    </div>
  );
}
