import { useEffect, useState } from 'react';
import { backend, endSession, startSession, wireSyncTriggers } from '../lib/app';
import { requestPersistence } from '../lib/db';
import { Shell } from './Shell';
import { UiProvider } from './ui';

export function App() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    backend.currentUserId().then(async (id) => {
      if (!alive) return;
      if (id) await startSession(id);
      setUser(id);
      setReady(true);
    });
    const off = backend.onAuthChange(async (id) => {
      if (id) await startSession(id);
      setUser((prev) => {
        if (prev && !id) void endSession();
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
  if (!ready) return <div className="splash" />;
  if (!user) return <AuthScreen />;
  return (
    <UiProvider initial={{ name: 'home' }}>
      <Shell />
    </UiProvider>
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

function AuthScreen() {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        if (!(await backend.usernameAvailable(u))) throw new Error(`@${u} is taken.`);
        if (password.length < 8) throw new Error('Use a password of at least 8 characters.');
        const { needsConfirmation } = await backend.signUp(email.trim(), password, u, displayName.trim() || u);
        if (needsConfirmation) setMsg('Check your email to confirm your account, then sign in.');
      }
      void requestPersistence();
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth" onSubmit={submit}>
      <img className="auth-logo" src="/icon.svg" alt="" width="88" height="88" />
      <h1>Kitt</h1>
      <div className="seg">
        <button type="button" className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>Sign in</button>
        <button type="button" className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>Create account</button>
      </div>
      <input className="field" type="email" autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input className="field" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      {mode === 'up' && (
        <>
          <input className="field" placeholder="Username (friends add you by this)" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} required />
          <input className="field" placeholder="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </>
      )}
      <button className="btn primary wide" disabled={busy}>{busy ? '…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
      {msg && <p className="auth-msg">{msg}</p>}
    </form>
  );
}
