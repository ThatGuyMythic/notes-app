import { Component, useEffect, useState, type ReactNode } from 'react';

/** Clears this device's saved copy of the app (not the notes: those stay on this device and on the server), then reloads. */
export async function startFresh() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
  } catch {
    /* not supported: fine */
  }
  try {
    const keys = (await caches?.keys?.()) ?? [];
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {
    /* fine */
  }
  location.replace('/');
}

/** Shown instead of a blank screen when Kitt can't open: a way out, and what went wrong. */
export function RescueScreen({ title, text, detail }: { title: string; text: string; detail?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="auth rescue" role="main">
      <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
      <h1>{title}</h1>
      <p className="auth-msg">{text}</p>
      <button className="btn primary" onClick={() => location.reload()}>Reload</button>
      <button
        className="btn"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void startFresh();
        }}
      >
        {busy ? 'Starting fresh…' : 'Start fresh'}
      </button>
      <p className="auth-msg">“Start fresh” downloads the app again. Your notes aren’t touched: they’re saved on the server.</p>
      {detail && <p className="rescue-detail">{detail}</p>}
    </div>
  );
}

/** The blank screen while Kitt opens: after a while it offers a way out instead of staying empty. */
export function Splash() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(t);
  }, []);
  if (!slow) return <div className="splash" />;
  return (
    <RescueScreen
      title="Still opening…"
      text={navigator.onLine === false ? 'This device seems to be offline. Connect to the internet, then reload.' : 'Kitt is taking longer than it should to open. Try reloading.'}
    />
  );
}

/** A crash anywhere shows this instead of a white page. */
export class CrashGuard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('Kitt crashed:', error);
  }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    // a newer version replaced the files this copy was looking for: just load the new one
    const stale = /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(e.message);
    return (
      <RescueScreen
        title="Something went wrong"
        text={stale ? 'Kitt was updated while it was open. Reload to get the new version.' : 'Kitt hit a problem and couldn’t show this screen. Reloading usually fixes it.'}
        detail={e.message}
      />
    );
  }
}
