// Top-right menu button and the tab menu that drops down from it.
import { useCanPlayGames } from './Games';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { useMyFolders } from './hooks';
import { useUi, type Route } from './ui';

const NavCtx = createContext<{ open: boolean; setOpen(v: boolean): void } | null>(null);

export function NavProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ui = useUi();
  useEffect(() => setOpen(false), [ui.route]);
  return (
    <NavCtx.Provider value={{ open, setOpen }}>
      {children}
      <NavMenu />
    </NavCtx.Provider>
  );
}

/** Put this as the last item of every screen header. */
export function NavButton() {
  const nav = useContext(NavCtx)!;
  return (
    <button
      className={`icon-btn nav-btn${nav.open ? ' open' : ''}`}
      aria-label={nav.open ? 'Close menu' : 'Open menu'}
      aria-expanded={nav.open}
      onClick={() => nav.setOpen(!nav.open)}
    >
      <Icon name="chevronDown" />
    </button>
  );
}

const TABS: { route: Route; label: string; icon: string }[] = [
  { route: { name: 'home' }, label: 'Chat', icon: 'chat' },
  { route: { name: 'calendar' }, label: 'Calendar', icon: 'calendar' },
  { route: { name: 'folders' }, label: 'Folders', icon: 'folder' },
  { route: { name: 'whiteboards' }, label: 'Whiteboards', icon: 'board' },
  { route: { name: 'links' }, label: 'Links', icon: 'links' },
  { route: { name: 'friends' }, label: 'Friends', icon: 'friends' },
  { route: { name: 'games' }, label: 'Games', icon: 'game' },
  { route: { name: 'settings' }, label: 'Settings', icon: 'settings' },
];

const same = (a: Route, b: Route) => a.name === b.name;
/** (Games is only shown to the accounts trying it out.) */
const tabsFor = (games: boolean) => TABS.filter((t) => t.route.name !== 'games' || games);

function NavMenu() {
  const games = useCanPlayGames();
  const nav = useContext(NavCtx)!;
  const ui = useUi();
  // keep it mounted briefly after closing so it can animate out
  const [shown, setShown] = useState(nav.open);
  useEffect(() => {
    if (nav.open) setShown(true);
    else {
      const t = setTimeout(() => setShown(false), 200);
      return () => clearTimeout(t);
    }
  }, [nav.open]);
  if (!shown) return null;
  const root = ui.stack[0];
  return (
    <div className={`nav-layer${nav.open ? '' : ' closing'}`}>
      <div className="nav-backdrop" onClick={() => nav.setOpen(false)} />
      <nav className="nav-menu" aria-label="Tabs">
        {tabsFor(games).map((t, i) => (
          <button
            key={t.label}
            style={{ animationDelay: `${i * 22}ms` }}
            className={same(t.route, root) ? 'on' : ''}
            onClick={() => {
              nav.setOpen(false);
              if (!(same(t.route, root) && ui.stack.length === 1)) ui.reset(t.route);
            }}
          >
            <Icon name={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

/** Desktop sidebar: the tabs plus a folder tree (hidden on phones by CSS). */
export function Sidebar() {
  const games = useCanPlayGames();
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const [open, setOpen] = useState<Set<string>>(new Set());
  const root = ui.stack[0];
  const current = ui.route.name === 'folder' ? ui.route.id : null;
  const children = (pid: string | null) =>
    folders.filter((f) => f.parent_folder_id === pid).sort((a, b) => Number(b.is_main) - Number(a.is_main) || a.name.localeCompare(b.name));
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const renderTree = (pid: string | null, depth: number): ReactNode =>
    children(pid).map((f) => {
      const kids = children(f.id);
      return (
        <div key={f.id}>
          <div className={`tree-row${current === f.id ? ' on' : ''}`} style={{ paddingLeft: 8 + depth * 14 }}>
            {kids.length ? (
              <button className={`tree-toggle${open.has(f.id) ? ' open' : ''}`} aria-label={open.has(f.id) ? 'Collapse' : 'Expand'} onClick={() => toggle(f.id)}>
                <Icon name="chevron" size={14} />
              </button>
            ) : (
              <span className="tree-toggle" />
            )}
            <button className="tree-name" onClick={() => ui.reset({ name: 'folder', id: f.id, mode: 'notes' })}>
              <span className="dot" style={{ background: f.color }} />
              {f.name}
            </button>
          </div>
          {open.has(f.id) && renderTree(f.id, depth + 1)}
        </div>
      );
    });
  return (
    <aside className="sidebar" aria-label="Navigation">
      <div className="sidebar-title"><img src="/icon.svg" alt="" width="28" height="28" />Kitt</div>
      <nav className="sidebar-tabs">
        {tabsFor(games).map((t) => (
          <button key={t.label} className={same(t.route, root) && ui.stack.length === 1 ? 'on' : ''} onClick={() => ui.reset(t.route)}>
            <Icon name={t.icon} size={18} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-section">Folders</div>
      <div className="sidebar-tree">{renderTree(null, 0)}</div>
    </aside>
  );
}

/**
 * Phone: a tab bar along the bottom of screens without a typing box (Folders,
 * Calendar, Links…), so the home chat is always one tap away.
 */
const BAR: { route: Route; label: string; icon: string }[] = [
  { route: { name: 'home' }, label: 'Home', icon: 'home' },
  { route: { name: 'folders' }, label: 'Folders', icon: 'folder' },
  { route: { name: 'calendar' }, label: 'Calendar', icon: 'calendar' },
  { route: { name: 'links' }, label: 'Links', icon: 'links' },
  { route: { name: 'friends' }, label: 'Friends', icon: 'friends' },
];
const WITH_BAR = new Set(['folders', 'calendar', 'whiteboards', 'links', 'friends', 'settings', 'notifications', 'games']);

export function BottomBar({ always = false }: { always?: boolean }) {
  const ui = useUi();
  if (!always && !WITH_BAR.has(ui.route.name)) return null;
  return (
    <nav className="bottom-bar" aria-label="Main">
      {BAR.map((t) => (
        <button key={t.label} className={same(t.route, ui.route) ? 'on' : ''} onClick={() => ui.reset(t.route)} aria-current={same(t.route, ui.route) ? 'page' : undefined}>
          <Icon name={t.icon} size={22} />
          <span>{t.label}</span>
        </button>
      ))}
    </nav>
  );
}

