import { useEffect, useState } from 'react';
import { onToast } from '../lib/app';
import { Icon } from './Icon';
import { usePrefs, useTypingFocus } from './hooks';
import { FolderScreen, FoldersTab, HomeScreen, NoteScreen, SettingsScreen, SoonScreen } from './Screens';
import { useUi, type Route } from './ui';

const BASES = {
  gray: { light: ['#f2f3f5', '#ffffff', '#e6e8eb', '#1d2127', '#6b7280'], dark: ['#15171a', '#1f2226', '#2a2e33', '#eceef1', '#9aa1ab'] },
  slate: { light: ['#eef2f6', '#ffffff', '#dfe6ee', '#1b2430', '#64748b'], dark: ['#11161d', '#1a212b', '#263040', '#e7ecf2', '#94a3b8'] },
  warm: { light: ['#f4f2ef', '#ffffff', '#e9e5df', '#26221d', '#79716b'], dark: ['#171513', '#221f1c', '#2f2b27', '#efebe6', '#a8a29e'] },
};

/** Applies the theme from settings to CSS variables. */
function useTheme() {
  const prefs = usePrefs();
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)');
    const fn = () => setSystemDark(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, []);
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && systemDark);
  useEffect(() => {
    const [bg, surface, line, text, muted] = BASES[prefs.base][dark ? 'dark' : 'light'];
    const r = document.documentElement.style;
    r.setProperty('--bg', bg);
    r.setProperty('--surface', surface);
    r.setProperty('--line', line);
    r.setProperty('--text', text);
    r.setProperty('--muted', muted);
    r.setProperty('--accent', prefs.accent);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  }, [prefs.base, prefs.accent, dark]);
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

export function Shell() {
  useTheme();
  const ui = useUi();
  const typing = useTypingFocus();
  const [menu, setMenu] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  useEffect(
    () =>
      onToast((text) => {
        const id = Date.now() + Math.random();
        setToasts((t) => [...t, { id, text }]);
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
      }),
    [],
  );
  useEffect(() => setMenu(false), [ui.route]);

  const r = ui.route;
  const root = ui.stack[0];
  return (
    <div className="app">
      {r.name === 'home' && <HomeScreen />}
      {r.name === 'folders' && <FoldersTab />}
      {r.name === 'folder' && <FolderScreen key={r.id} id={r.id} />}
      {r.name === 'note' && <NoteScreen key={r.id} id={r.id} />}
      {r.name === 'settings' && <SettingsScreen />}
      {r.name === 'soon' && <SoonScreen tab={r.tab} />}

      {!typing && (
        <button className={`nav-arrow${menu ? ' open' : ''}`} aria-label={menu ? 'Close menu' : 'Open menu'} onClick={() => setMenu(!menu)}>
          <Icon name="menu" />
        </button>
      )}
      {menu && (
        <>
          <div className="nav-backdrop" onClick={() => setMenu(false)} />
          <nav className="nav-menu" aria-label="Tabs">
            {TABS.map((t) => (
              <button
                key={t.label}
                className={same(t.route, root) ? 'on' : ''}
                onClick={() => {
                  setMenu(false);
                  ui.reset(t.route);
                }}
              >
                <Icon name={t.icon} />
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
        </>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
      </div>
    </div>
  );
}
