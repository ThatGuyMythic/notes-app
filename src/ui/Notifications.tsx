// The bell (unread count), the notification list, and the Notifications part of Settings.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { savePrefs, toast } from '../lib/app';
import { deliverCapture, readShare } from '../lib/capture';
import { backend, type AppNotification } from '../services/backend';
import { isIos, isStandalone, pushState, sendTestPush, turnOffPush, turnOnPush, type PushState } from '../services/push';
import { DEFAULT_NOTIFY, notifyPrefs } from '../shared/reminders';
import { fmtOffset, fmtTime } from '../shared/dates';
import { timeLabel, usePrefs } from './hooks';
import { Icon } from './Icon';
import { NavButton } from './nav';
import { type Route, useUi } from './ui';

// --- unread count, shared by every bell -------------------------------------------
let unread = 0;
const subs = new Set<() => void>();
const setUnread = (n: number) => {
  unread = n;
  subs.forEach((f) => f());
};
export async function refreshUnread() {
  if (!backend.configured || !navigator.onLine) return;
  try {
    setUnread(await backend.unreadCount());
  } catch {
    /* offline or signed out */
  }
}
function useUnread() {
  const n = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => unread,
  );
  useEffect(() => {
    void refreshUnread();
    const t = setInterval(refreshUnread, 60_000);
    const onFocus = () => void refreshUnread();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
  return n;
}

/**
 * When the app opens: tell me who deleted my messages since last time
 * ("Sam deleted 2 of your messages"), then mark those notices seen.
 */
export function useDeletionNotices() {
  useEffect(() => {
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== 'visible' || !backend.configured || !navigator.onLine) return;
      busy = true;
      try {
        const list = (await backend.notifications(50)).filter((n) => n.kind === 'deleted' && !n.read_at);
        if (list.length) {
          toast(list.map((n) => n.title).join(' · '));
          await backend.markRead(list.map((n) => n.id));
          void refreshUnread();
        }
      } catch {
        /* offline or signed out: next time */
      } finally {
        busy = false;
      }
    };
    const t = setTimeout(check, 1500);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
}

export function BellButton() {
  const ui = useUi();
  const n = useUnread();
  return (
    <button className="icon-btn bell" aria-label={n ? `Notifications, ${n} new` : 'Notifications'} title="Notifications" onClick={() => ui.push({ name: 'notifications' })}>
      <Icon name="bell" />
      {n > 0 && <span className="badge">{n > 99 ? '99+' : n}</span>}
    </button>
  );
}

/** Opens what a tapped push notification points at (from the URL or the service worker). */
export function useOpenFromNotifications() {
  const ui = useUi();
  const open = useCallback(
    (route: unknown, id?: string | null) => {
      if (id) void backend.markRead([id]).then(refreshUnread, () => {});
      if (route && typeof route === 'object' && 'name' in (route as object)) ui.push(route as Route);
    },
    [ui],
  );
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    // quick capture: from the share sheet, or the "Quick note" shortcut
    const share = q.get('share');
    if (share || q.has('capture')) {
      history.replaceState(null, '', location.pathname);
      ui.reset({ name: 'home' });
      if (share) {
        void readShare(share).then((c) => {
          if (c && (c.text || c.files.length)) {
            deliverCapture(c);
            toast('Shared to Kitt. Send it to save it.');
          }
        });
      } else deliverCapture({ text: '', files: [] });
    }
    const raw = q.get('open');
    if (raw) {
      try {
        open(JSON.parse(raw), q.get('notification'));
      } catch {
        /* ignore */
      }
      history.replaceState(null, '', location.pathname);
    }
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'open-route') open(e.data.route, e.data.id);
    };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, [open]);
}

export function NotificationsScreen() {
  const ui = useUi();
  const [list, setList] = useState<AppNotification[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setList(await backend.notifications(100));
      setErr(null);
    } catch (e) {
      setErr(navigator.onLine ? (e as Error).message : 'You’re offline. Notifications show here when you’re back online.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const markAll = async () => {
    await backend.markRead('all').catch(() => {});
    await load();
    void refreshUnread();
  };
  return (
    <div className="screen">
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>
        <h1>Notifications</h1>
        {list?.some((n) => !n.read_at) && <button className="btn small" onClick={markAll}>Mark all read</button>}
        <NavButton />
      </header>
      <div className="scroll notif-list">
        <InstallHint />
        {err && <p className="muted pad">{err}</p>}
        {list && list.length === 0 && (
          <div className="empty">
            <p>No notifications yet. Reminders show up here (add <b>remind</b> to a date, like <b>@dec 25 3pm remind</b>).</p>
          </div>
        )}
        {list?.map((n) => (
          <button
            key={n.id}
            className={`notif${n.read_at ? '' : ' unread'}`}
            onClick={async () => {
              if (!n.read_at) {
                await backend.markRead([n.id]).catch(() => {});
                void refreshUnread();
              }
              if (n.route && 'name' in n.route) ui.push(n.route as unknown as Route);
            }}
          >
            <Icon name={n.kind === 'reminder' ? 'bell' : n.kind === 'invite' ? 'folder' : n.kind === 'friend' ? 'friends' : n.kind === 'deleted' ? 'trash' : n.kind === 'message' ? 'chat' : 'note'} size={18} />
            <span className="notif-main">
              <span className="notif-title">{n.title}</span>
              {n.body && <span className="notif-body">{n.body}</span>}
            </span>
            <span className="notif-time">{timeLabel(n.created_at)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** iPhone/iPad: web push only works from the home screen app. */
export function InstallHint() {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem('installHintHidden') === '1';
    } catch {
      return false;
    }
  });
  if (hidden || !isIos() || isStandalone()) return null;
  return (
    <div className="install-hint">
      <b>Get reminders on your iPhone</b>
      <span>Tap the Share button <Icon name="share" size={14} /> in Safari, then <b>Add to Home Screen</b>. Open Kitt from the home screen and turn notifications on in Settings.</span>
      <button
        className="icon-btn small"
        aria-label="Hide"
        onClick={() => {
          setHidden(true);
          try {
            localStorage.setItem('installHintHidden', '1');
          } catch {
            /* ignore */
          }
        }}
      >
        ×
      </button>
    </div>
  );
}

const OFFSETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];

export function NotificationSettings() {
  const prefs = usePrefs();
  const n = notifyPrefs(prefs as unknown as Record<string, unknown>);
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void pushState().then(setState);
  }, []);
  const save = async (patch: Partial<typeof DEFAULT_NOTIFY>) => {
    const cur = prefs.notify ?? {};
    const err = await savePrefs({ notify: { ...cur, ...patch } });
    if (err) toast(err);
  };
  const STATE_TEXT: Record<PushState, string> = {
    on: 'On for this device.',
    off: 'Off for this device.',
    blocked: 'Blocked in this browser’s settings. Allow notifications for this site there, then come back.',
    unsupported: 'This browser can’t show notifications. On Android, install the app (menu → Install app) and use it from there.',
    'needs-install': 'On iPhone and iPad, notifications only work after Add to Home Screen.',
  };
  return (
    <section>
      <h4>Notifications</h4>
      <InstallHint />
      <p className="setting-row">{state ? STATE_TEXT[state] : 'Checking…'}</p>
      <div className="row-buttons left">
        {state === 'off' && (
          <button
            className="btn primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                setState(await turnOnPush());
              } catch (e) {
                toast(`Couldn’t turn on notifications: ${(e as Error).message}`);
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn on for this device
          </button>
        )}
        {state === 'on' && (
          <>
            <button className="btn" disabled={busy} onClick={async () => toast(await sendTestPush())}>Send a test</button>
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                await turnOffPush();
                setState(await pushState());
              }}
            >
              Turn off
            </button>
          </>
        )}
      </div>
      <label className="toggle-row">
        <input type="checkbox" checked={n.types.reminder} onChange={(e) => save({ types: { ...n.types, reminder: e.target.checked } })} />
        Reminders
      </label>
      <label className="toggle-row">
        <input type="checkbox" checked={n.types.invite} onChange={(e) => save({ types: { ...n.types, invite: e.target.checked } })} />
        Folder invites
      </label>
      <label className="toggle-row">
        <input type="checkbox" checked={n.types.friend} onChange={(e) => save({ types: { ...n.types, friend: e.target.checked } })} />
        Friend requests
      </label>
      <label className="toggle-row">
        <input type="checkbox" checked={n.types.message} onChange={(e) => save({ types: { ...n.types, message: e.target.checked } })} />
        Messages from people in shared folders
      </label>
      <label className="toggle-row">
        <input type="checkbox" checked={n.quiet.on} onChange={(e) => save({ quiet: { ...n.quiet, on: e.target.checked } })} />
        Quiet hours
        <input type="time" value={n.quiet.start} disabled={!n.quiet.on} onChange={(e) => e.target.value && save({ quiet: { ...n.quiet, start: e.target.value } })} />
        to
        <input type="time" value={n.quiet.end} disabled={!n.quiet.on} onChange={(e) => e.target.value && save({ quiet: { ...n.quiet, end: e.target.value } })} />
      </label>
      <p className="muted small">During quiet hours nothing buzzes; notifications arrive when they end.</p>
      <label className="setting-row">
        Reminders for dates without a time go off at{' '}
        <input type="time" value={n.defaultTime} onChange={(e) => e.target.value && save({ defaultTime: e.target.value })} />
        <span className="muted"> ({fmtTime(n.defaultTime)})</span>
      </label>
      <label className="setting-row">
        Reminders for dates with a time go off{' '}
        <select value={n.defaultOffset} onChange={(e) => save({ defaultOffset: Number(e.target.value) })}>
          {OFFSETS.map((m) => <option key={m} value={m}>{fmtOffset(m)}</option>)}
        </select>
      </label>
      <p className="muted small">A date can set its own: <b>@dec 25 3pm remind 30m</b>. Time zone: {n.timezone}.</p>
    </section>
  );
}
