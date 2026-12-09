// Top-right menu button and the tab menu that drops down from it.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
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
  { route: { name: 'soon', tab: 'calendar' }, label: 'Calendar', icon: 'calendar' },
  { route: { name: 'folders' }, label: 'Folders', icon: 'folder' },
  { route: { name: 'soon', tab: 'whiteboards' }, label: 'Whiteboards', icon: 'board' },
  { route: { name: 'soon', tab: 'links' }, label: 'Links', icon: 'links' },
  { route: { name: 'soon', tab: 'friends' }, label: 'Friends', icon: 'friends' },
  { route: { name: 'settings' }, label: 'Settings', icon: 'settings' },
];

const same = (a: Route, b: Route) => a.name === b.name && (a.name !== 'soon' || (b.name === 'soon' && a.tab === b.tab));

function NavMenu() {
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
        {TABS.map((t, i) => (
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
