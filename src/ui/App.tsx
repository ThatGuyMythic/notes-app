import { useEffect, useState } from 'react';
import { backend, endSession, signInExpired, startSession, wireSyncTriggers } from '../lib/app';
import { getMeta, requestPersistence } from '../lib/db';
import { Shell } from './Shell';
import { UiProvider } from './ui';
import { MovedScreen, ON_OLD_ADDRESS } from './Moved';
import { Splash } from './Rescue';

// arrived from a "set a new password" email link (read before the sign-in library tidies the address)
const ARRIVED_TO_RESET =
  typeof location !== 'undefined' && (/type=recovery/.test(location.hash) || new URLSearchParams(location.search).has('reset'));

export function App() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [resetting, setResetting] = useState(ARRIVED_TO_RESET);
  const [expired, setExpired] = useState(false);
  useEffect(() => backend.onPasswordRecovery(() => setResetting(true)), []);

  useEffect(() => {
    let alive = true;
    backend.currentUserId().then(async (id) => {
      if (!alive) return;
      if (id) await startSession(id);
      // this device still has someone's notes but no sign-in: it ran out
      else if (await getMeta<string>('userId')) setExpired(true);
      setUser(id);
      setReady(true);
    });
    const off = backend.onAuthChange(async (id) => {
      if (id) await startSession(id);
      setUser((prev) => {
        if (prev && !id) void endSession(signInExpired);
        return id;
      });
    });
    wireSyncTriggers();
    return () => {
      alive = false;
      off();
    };
  }, []);

  if (!backend.configured) return <NotConfigured />;
  if (!ready) return <Splash />;
  if (ON_OLD_ADDRESS) return <MovedScreen signedIn={!!user} />;
  if (!user) return <AuthScreen expired={expired || signInExpired} />;
  if (resetting) return <NewPasswordScreen onDone={() => { setResetting(false); history.replaceState(null, '', '/'); }} />;
  return (
    <UiProvider initial={{ name: 'home' }}>
      <Shell />
    </UiProvider>
  );
}

/** After a "set a new password" link: choose the new password. */
export function NewPasswordScreen({ onDone, title = 'Set a new password' }: { onDone(): void; title?: string }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="auth"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pw.length < 8) return setMsg('Use at least 8 characters.');
        if (pw !== again) return setMsg('The two passwords don’t match.');
        setBusy(true);
        try {
          await backend.setPassword(pw);
          onDone();
        } catch (err) {
          setMsg((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
      <h1>{title}</h1>
      <input className="field" type="password" autoComplete="new-password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} required />
      <input className="field" type="password" autoComplete="new-password" placeholder="New password again" value={again} onChange={(e) => setAgain(e.target.value)} required />
      <button className="btn primary wide" disabled={busy}>{busy ? '…' : 'Save password'}</button>
      <button type="button" className="btn wide" onClick={onDone}>Not now</button>
      {msg && <p className="auth-msg">{msg}</p>}
    </form>
  );
}

function NotConfigured() {
  return (
    <div className="auth">
      <h1>Almost there</h1>
      <p>This build has no Supabase project connected. Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (see README → Set up Supabase), then rebuild.</p>
    </div>
  );
}

/** What a confirmation link said when it came back with an error (used, expired…). */
function linkProblem(): string | null {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  const q = new URLSearchParams(location.search);
  const code = h.get('error_code') ?? q.get('error_code');
  const desc = h.get('error_description') ?? q.get('error_description');
  if (!code && !desc) return null;
  history.replaceState(null, '', location.pathname);
  if (code === 'otp_expired' || /expired|invalid/i.test(desc ?? ''))
    return 'That email link was already used or has expired. If you already tapped it once, your account is confirmed — just sign in.';
  return desc ? desc.replace(/\+/g, ' ') : 'That link didn’t work. Try signing in.';
}

// read as the app loads, before the sign-in library tidies the address
const LINK_PROBLEM = typeof location !== 'undefined' ? linkProblem() : null;

function AuthScreen({ expired }: { expired: boolean }) {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  // after signing up: waiting for the email link to be tapped (on any device)
  const [waiting, setWaiting] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [msg, setMsg] = useState<string | null>(
    LINK_PROBLEM ?? (expired ? 'You were signed out on this device (for example, by signing out everywhere). Sign in again; anything not yet sent is kept.' : null),
  );
  const [busy, setBusy] = useState(false);

  // While waiting, try signing in now and then (and whenever the app comes back to the
  // front): once the link has been tapped anywhere, this signs straight in.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const tryNow = async () => {
      if (stop || document.visibilityState !== 'visible') return;
      try {
        await backend.signIn(email.trim(), password);
      } catch {
        /* not confirmed yet */
      }
    };
    const t = setInterval(tryNow, 8000);
    const vis = () => void tryNow();
    document.addEventListener('visibilitychange', vis);
    const end = setTimeout(() => clearInterval(t), 15 * 60 * 1000);
    return () => {
      stop = true;
      clearInterval(t);
      clearTimeout(end);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [waiting, email, password]);

  async function signInNow() {
    setBusy(true);
    try {
      await backend.signIn(email.trim(), password);
    } catch (err) {
      const m = (err as Error).message;
      setMsg(/(not|n’t) confirmed/i.test(m) ? 'Not confirmed yet. Open the email from Supabase and tap its link (any browser works), then come back.' : m);
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === 'in') {
        await backend.signIn(email.trim(), password);
      } else {
        const u = username.trim().toLowerCase();
        if (!/^[a-z0-9_]{3,20}$/.test(u)) throw new Error('Username: 3–20 characters, letters, numbers or _.');
        const problem = await backend.usernameProblem(u);
        if (problem) throw new Error(problem);
        if (password.length < 8) throw new Error('Use a password of at least 8 characters.');
        const { needsConfirmation } = await backend.signUp(email.trim(), password, u, displayName.trim() || u);
        if (needsConfirmation) {
          setMsg(null);
          setWaiting(true);
        }
      }
      void requestPersistence();
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (waiting) {
    return (
      <div className="auth">
        <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
        <h1>Check your email</h1>
        <p className="auth-msg">
          We sent a link to <strong>{email.trim()}</strong>. Tap it — in any browser, on any device. Kitt signs you in here by
          itself once it’s done (or tap the button).
        </p>
        <button className="btn primary wide" disabled={busy} onClick={signInNow}>{busy ? '…' : 'I’ve confirmed — sign in'}</button>
        <button className="btn wide" onClick={() => { setWaiting(false); setMode('in'); setMsg(null); }}>Back</button>
        {msg && <p className="auth-msg">{msg}</p>}
        <p className="auth-msg small">No email? Check spam. It comes from Supabase.</p>
      </div>
    );
  }

  return (
    <form className="auth" onSubmit={submit}>
      <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
      <h1>Kitt</h1>
      <div className="seg">
        <button type="button" className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>Sign in</button>
        <button type="button" className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>Create account</button>
      </div>
      <input className="field" type="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <div className="pw-field">
        <input
          className="field"
          type={showPw ? 'text' : 'password'}
          autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <button type="button" className="pw-toggle" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>
          {showPw ? 'Hide' : 'Show'}
        </button>
      </div>
      {mode === 'up' && (
        <>
          <input className="field" placeholder="Username (friends add you by this)" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} required />
          <input className="field" placeholder="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </>
      )}
      <button className="btn primary wide" disabled={busy}>{busy ? '…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
      {mode === 'in' && (
        <button
          type="button"
          className="link-btn"
          onClick={async () => {
            if (!email.trim()) return setMsg('Type your email above first, then tap “Forgot password?” again.');
            setBusy(true);
            try {
              await backend.resetPassword(email.trim());
              setMsg(`If ${email.trim()} has a Kitt account, an email with a link to set a new password is on its way. Check spam too.`);
            } catch (err) {
              setMsg((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Forgot password?
        </button>
      )}
      {msg && <p className="auth-msg">{msg}</p>}
    </form>
  );
}
