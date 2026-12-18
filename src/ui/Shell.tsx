import { GameScreen, GamesScreen } from './Games';
import { CalendarScreen } from './Calendar';
import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { currentUser, onToast, savePrefs, sync } from '../lib/app';
import { db } from '../lib/db';
import { refreshPushSubscription } from '../services/push';
import { LinksScreen, LinkViewScreen } from './Links';
import { WhiteboardsTab } from './Whiteboard';
import { NotificationsScreen, useDeletionNotices, useOpenFromNotifications } from './Notifications';
import { usePrefs, useSyncStatus } from './hooks';
import { NavProvider, Sidebar, BottomBar } from './nav';
import { FolderScreen, FoldersTab, HomeScreen, NoteScreen, SettingsScreen } from './Screens';
import { FriendsScreen } from './Friends';
import { useUi } from './ui';
import { TourOverlay } from './Tour';
import { TranscriptBar } from './Transcript';
import { setSoundPrefs } from '../lib/sounds';
import { brightness, inkOn } from './color';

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
  const chosenDark = prefs.theme === 'dark' || (prefs.theme === 'system' && systemDark);
  // a background colour of your own decides light or dark text by itself (white → dark text)
  const bgBright = brightness(prefs.bgColor);
  const dark = bgBright === null ? chosenDark : bgBright < 0.4;
  useEffect(() => {
    const base = BASES[prefs.base][dark ? 'dark' : 'light'];
    const [text, muted] = [base[3], base[4]];
    // any colour as the background: panels and lines are mixed from it
    const c = prefs.bgColor;
    const bg = c ?? base[0];
    const surface = c ? `color-mix(in srgb, ${c} 30%, ${dark ? '#1f2226' : '#ffffff'})` : base[1];
    const line = c ? `color-mix(in srgb, ${c} 55%, ${dark ? '#40454c' : '#cfd3d8'})` : base[2];
    const r = document.documentElement.style;
    r.setProperty('--bg', bg);
    r.setProperty('--surface', surface);
    r.setProperty('--line', line);
    r.fontSize = { small: '14px', normal: '16px', large: '18px', xl: '20px' }[prefs.textSize] ?? '16px';
    r.setProperty('--chat-image', prefs.bgImage ? `url("${prefs.bgImage}")` : 'none');
    r.setProperty('--chat-fade', `${Math.min(90, Math.max(0, prefs.bgFade ?? 35))}%`);
    document.documentElement.toggleAttribute('data-chat-image', !!prefs.bgImage);
    r.setProperty('--text', text);
    r.setProperty('--muted', muted);
    r.setProperty('--accent', prefs.accent);
    // a pale highlight (white, light yellow…) gets dark text on it, and darker links
    const accentBright = brightness(prefs.accent) ?? 0;
    r.setProperty('--on-accent', inkOn(prefs.accent));
    document.documentElement.toggleAttribute('data-pale-accent', accentBright > 0.6);
    if (accentBright > 0.6) {
      r.setProperty('--accent-ink', `color-mix(in srgb, ${prefs.accent} 25%, ${text})`);
      r.setProperty('--accent-soft', `color-mix(in srgb, ${prefs.accent} 55%, ${dark ? '#3a3f45' : '#d8dce1'})`);
      // a pale highlight would disappear on a pale page: edges and outlines get a darker line
      r.setProperty('--accent-edge', `color-mix(in srgb, ${text} 45%, transparent)`);
      r.setProperty('--accent-line', `color-mix(in srgb, ${prefs.accent} 40%, ${text})`);
    } else {
      r.removeProperty('--accent-ink');
      r.removeProperty('--accent-soft');
      r.removeProperty('--accent-edge');
      r.removeProperty('--accent-line');
    }
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  }, [prefs.base, prefs.accent, prefs.bgColor, prefs.textSize, prefs.bgImage, prefs.bgFade, dark]);
  useEffect(() => setSoundPrefs(prefs.sounds), [prefs.sounds]);
}

/** Keeps the device's time zone in settings (for reminders) and its push subscription fresh. */
function useDeviceSetup() {
  // only once this person's settings have arrived (so nothing is overwritten)
  const stored = useLiveQuery(async () => {
    const id = currentUser();
    return id ? ((await db.settings.get(id)) ?? null) : null;
  }, []);
  useEffect(() => {
    if (!stored) return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && stored.prefs?.timezone !== tz) void savePrefs({ timezone: tz });
  }, [stored]);
  useEffect(() => {
    void refreshPushSubscription();
  }, []);
}

/** Changes that haven't uploaded for a while are never silent. */
function StuckBar() {
  const s = useSyncStatus();
  const oldest = useLiveQuery(() => db.outbox.orderBy('seq').first(), []);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  if (!oldest || now - Date.parse(oldest.createdAt) < 60_000) return null;
  const retry = async () => {
    setBusy(true);
    await sync.run();
    const still = await db.outbox.get(oldest.seq!);
    setBusy(false);
    // still stuck: a fresh start of the app clears whatever is in the way
    if (still && navigator.onLine) location.reload();
  };
  return (
    <div className="update-bar stuck-bar" role="status">
      <span>
        {s.pending || 1} change{(s.pending || 1) === 1 ? '' : 's'} not uploaded yet
        {s.online ? '.' : ' — can’t reach the server. It’s kept on this device and goes up once connected.'}
      </span>
      <button className="btn primary" onClick={retry} disabled={busy}>{busy ? 'Trying…' : 'Retry'}</button>
    </div>
  );
}

export function Shell() {
  useTheme();
  useDeviceSetup();
  useOpenFromNotifications();
  useDeletionNotices();
  const ui = useUi();
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const [update, setUpdate] = useState<(() => void) | null>(null);
  useEffect(() => {
    const on = (e: Event) => setUpdate(() => (e as CustomEvent<() => void>).detail);
    window.addEventListener('app-update-ready', on);
    return () => window.removeEventListener('app-update-ready', on);
  }, []);

  useEffect(
    () =>
      onToast((text) => {
        const id = Date.now() + Math.random();
        setToasts((t) => [...t, { id, text }]);
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
      }),
    [],
  );

  const r = ui.route;
  return (
    <NavProvider>
    <div className="app">
      <Sidebar />
      <div className="main">
      {r.name === 'home' && <HomeScreen />}
      {r.name === 'folders' && <FoldersTab />}
      {r.name === 'folder' && <FolderScreen key={r.id} id={r.id} mode={r.mode} />}
      {r.name === 'note' && <NoteScreen key={r.id} id={r.id} version={r.version} />}
      {r.name === 'settings' && <SettingsScreen />}
      {r.name === 'friends' && <FriendsScreen />}
      {r.name === 'calendar' && <CalendarScreen key={r.day ?? 'cal'} day={r.day} />}
      {r.name === 'notifications' && <NotificationsScreen />}
      {r.name === 'whiteboards' && <WhiteboardsTab />}
      {r.name === 'links' && <LinksScreen key={r.folder ?? 'top'} folderId={r.folder} />}
      {r.name === 'linkview' && <LinkViewScreen key={r.id} id={r.id} />}
      {r.name === 'games' && <GamesScreen />}
      {r.name === 'game' && <GameScreen key={r.id} id={r.id} />}
      <BottomBar />
      </div>

      {update && (
        <div className="update-bar" role="status">
          <span>A new version is ready.</span>
          <button className="btn primary" onClick={update}>Refresh</button>
          <button className="icon-btn small" aria-label="Later" onClick={() => setUpdate(null)}>×</button>
        </div>
      )}
      <StuckBar />
      <TranscriptBar />
      <TourOverlay />
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
      </div>
    </div>
    </NavProvider>
  );
}
