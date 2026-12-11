import { useEffect, useState } from 'react';
import { sync } from '../lib/app';
import { useMediaStatus, useSyncStatus } from './hooks';

// Kitt's home address. The old workers.dev address stays up only to hand people over:
// it uploads anything still waiting on this device, then says where Kitt went.
export const NEW_HOME = 'https://kittnotes.app';

// (the local tests set 'kitt-test-old-address' to see this screen without the real old address)
export const ON_OLD_ADDRESS =
  typeof location !== 'undefined' &&
  (location.hostname.endsWith('.workers.dev') || safeGet('kitt-test-old-address') === '1');

function safeGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

/** Shown on the old address. With someone signed in, waits for their last changes to upload first. */
export function MovedScreen({ signedIn }: { signedIn: boolean }) {
  const s = useSyncStatus();
  const m = useMediaStatus();
  const [checked, setChecked] = useState(!signedIn);
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    const go = async () => {
      await sync.run();
      if (alive) setChecked(true);
    };
    void go();
    const t = setInterval(go, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [signedIn]);
  const waiting = signedIn && (!checked || s.pending > 0 || m.working > 0);
  return (
    <div className="auth moved" role="main">
      <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
      <h1>Kitt has moved</h1>
      {waiting ? (
        <>
          <p className="auth-msg">
            {s.online
              ? 'Uploading the last changes from this device first, so nothing is left behind…'
              : 'This device has changes that haven’t uploaded yet. Connect to the internet and they’ll go up, then you can move.'}
          </p>
          <button className="btn" onClick={() => void sync.run()}>Try again</button>
        </>
      ) : (
        <>
          <p className="auth-msg">
            Kitt’s new address is <b>kittnotes.app</b>. Everything you saved is already there.
          </p>
          <a className="btn primary" href={NEW_HOME}>Open kittnotes.app</a>
          <p className="auth-msg">
            Sign in there with the same email and password. If you had Kitt on your home screen, add it again from the new
            address (and turn notifications back on), then remove this old one.
          </p>
        </>
      )}
    </div>
  );
}
