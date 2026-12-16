// Locked notes: setting the PIN, unlocking, the recovery code, and what a locked note shows.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { currentUser, setLock, toast, vault } from '../lib/app';
import { biometricKey, biometricOff, biometricOn, biometricPossible, biometricSetUp } from '../lib/biometric';
import { LockedError, normalizeCode, type TryResult } from '../lib/vault';
import { Sheet, useUi } from './ui';

/** Whether the vault is open right now (redraws when it opens or locks). */
export function useVaultOpen(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const off = vault.onChange(cb);
      return () => void off();
    },
    () => vault.isOpen,
  );
}

const PIN_RULE = /^\d{4,12}$/;

const waitText = (s: number) => (s >= 3600 ? `${Math.ceil(s / 3600)} hour${s >= 7200 ? 's' : ''}` : s >= 60 ? `${Math.ceil(s / 60)} minute${s >= 120 ? 's' : ''}` : `${s} seconds`);

function tryMessage(r: TryResult & { ok: false }, what = 'PIN') {
  if (r.error) return r.error;
  if (r.waitSeconds > 0) return `Wrong ${what} too many times. Try again in ${waitText(r.waitSeconds)}.`;
  return `That ${what} isn’t right.${r.triesLeft !== undefined && r.triesLeft <= 3 ? ` ${r.triesLeft} more ${r.triesLeft === 1 ? 'try' : 'tries'}, then you’ll have to wait.` : ''}`;
}

/** A PIN box: digits only, hidden, with the number keyboard on phones. */
function PinField(p: { value: string; onChange(v: string): void; placeholder: string; autoFocus?: boolean }) {
  return (
    <input
      className="field pin-field"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={12}
      placeholder={p.placeholder}
      value={p.value}
      autoFocus={p.autoFocus}
      onChange={(e) => p.onChange(e.target.value.replace(/\D/g, ''))}
    />
  );
}

/** Shows a recovery code once, to be written down. */
function RecoveryCode({ code, onDone }: { code: string; onDone(): void }) {
  const [saved, setSaved] = useState(false);
  return (
    <div className="sheet-form">
      <p>This is your <b>recovery code</b>. It’s the only way back in if you forget your PIN. Write it down or keep it somewhere safe. It won’t be shown again.</p>
      <p className="recovery-code" aria-label="Recovery code">{code}</p>
      <div className="row-buttons left">
        <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(code).then(() => toast('Copied.'))}>Copy</button>
      </div>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I’ve saved it somewhere safe
      </label>
      <div className="row-buttons">
        <button className="btn primary" disabled={!saved} onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

type Mode = 'loading' | 'create' | 'unlock' | 'recover' | { code: string };

/** Unlock (or set the PIN the first time). Calls onOpen once the vault is open. */
export function UnlockSheet({ onOpen, onClose, reason }: { onOpen(): void; onClose(): void; reason?: string }) {
  const [mode, setMode] = useState<Mode>('loading');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const me = currentUser();
  const bio = !!me && biometricOn(me);
  useEffect(() => {
    vault.status().then(
      (s) => {
        setMode(s.exists ? 'unlock' : 'create');
        if (s.waitSeconds > 0) setMsg(`Wrong PIN too many times. Try again in ${waitText(s.waitSeconds)}.`);
      },
      () => setMsg('Kitt needs to be online to check your PIN.'),
    );
  }, []);
  const go = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg(/fetch|network|offline/i.test((err as Error).message) ? 'Kitt needs to be online to check your PIN.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const title = mode === 'create' ? 'Set a PIN for locked notes' : mode === 'recover' ? 'Forgot your PIN' : typeof mode === 'object' ? 'Your recovery code' : 'Unlock';
  return (
    <Sheet title={title} onClose={onClose}>
      {typeof mode === 'object' ? (
        <RecoveryCode code={mode.code} onDone={onOpen} />
      ) : mode === 'loading' ? (
        <p className="muted">{msg ?? 'Checking…'}</p>
      ) : mode === 'create' ? (
        <form
          className="sheet-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!PIN_RULE.test(pin)) return setMsg('Use 4 to 12 digits.');
            if (pin !== again) return setMsg('The two PINs don’t match.');
            void go(async () => setMode({ code: await vault.create(pin) }));
          }}
        >
          {reason && <p className="muted small">{reason}</p>}
          <p>Locked notes open with this PIN on any device you’re signed in on. What’s inside them is encrypted on your device, so nobody else can read it, not even the server.</p>
          <PinField value={pin} onChange={setPin} placeholder="New PIN (4–12 digits)" autoFocus />
          <PinField value={again} onChange={setAgain} placeholder="PIN again" />
          {msg && <p className="hint">{msg}</p>}
          <div className="row-buttons">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Setting…' : 'Set PIN'}</button>
          </div>
        </form>
      ) : mode === 'unlock' ? (
        <form
          className="sheet-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pin) return;
            void go(async () => {
              const r = await vault.unlock(pin);
              if (r.ok) onOpen();
              else {
                setPin('');
                setMsg(tryMessage(r));
              }
            });
          }}
        >
          {reason && <p className="muted small">{reason}</p>}
          {bio && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void go(async () => {
                  const key = await biometricKey(currentUser()!).catch((err: Error) => {
                    if (err.name !== 'NotAllowedError') throw err;
                    return null; // cancelled
                  });
                  if (key) {
                    await vault.use(key);
                    onOpen();
                  }
                })
              }
            >
              Use Face ID or fingerprint
            </button>
          )}
          <PinField value={pin} onChange={setPin} placeholder="PIN" autoFocus={!bio} />
          {msg && <p className="hint">{msg}</p>}
          <div className="row-buttons">
            <button type="button" className="btn link" onClick={() => (setMode('recover'), setMsg(null), setPin(''))}>Forgot PIN?</button>
            <button className="btn primary" disabled={busy || !pin}>{busy ? 'Checking…' : 'Unlock'}</button>
          </div>
        </form>
      ) : (
        <form
          className="sheet-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (normalizeCode(code).length !== 29) return setMsg('The recovery code is 24 letters and numbers.');
            if (!PIN_RULE.test(pin)) return setMsg('Use 4 to 12 digits for the new PIN.');
            if (pin !== again) return setMsg('The two PINs don’t match.');
            void go(async () => {
              const r = await vault.recover(code, pin);
              if (r.ok) setMode({ code: r.newCode });
              else setMsg(tryMessage(r, 'recovery code'));
            });
          }}
        >
          <p>Type the recovery code you saved when you set your PIN, then choose a new PIN. You’ll get a new recovery code after.</p>
          <input className="field" placeholder="Recovery code" autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          <PinField value={pin} onChange={setPin} placeholder="New PIN" />
          <PinField value={again} onChange={setAgain} placeholder="New PIN again" />
          {msg && <p className="hint">{msg}</p>}
          <p className="muted small">Without the PIN or this code, locked notes can’t be opened by anyone.</p>
          <div className="row-buttons">
            <button type="button" className="btn" onClick={() => (setMode('unlock'), setMsg(null))}>Back</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Checking…' : 'Set new PIN'}</button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

/** Opens the unlock sheet; resolves true once the vault is open (false if closed). */
export function askToUnlock(ui: ReturnType<typeof useUi>, reason?: string): Promise<boolean> {
  if (vault.isOpen) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    ui.show(
      <UnlockSheet
        reason={reason}
        onOpen={() => {
          done = true;
          ui.close();
          resolve(true);
        }}
        onClose={() => {
          ui.close();
          if (!done) resolve(false);
        }}
      />,
    );
  });
}

/** Locks or takes the lock off a note or folder (asking for the PIN first if needed). */
export async function toggleLock(ui: ReturnType<typeof useUi>, kind: 'note' | 'folder', id: string, name: string, locked: boolean) {
  if (!locked) {
    const ok = await ui.confirm(
      `Take the lock off “${name}”? ${kind === 'folder' ? 'Everything in it' : 'It'} will be readable without your PIN again.`,
      'Take the lock off',
    );
    if (!ok) return;
  }
  if (!(await askToUnlock(ui, locked ? `To lock “${name}”, Kitt needs your PIN.` : undefined))) return;
  try {
    const problem = await setLock(kind, id, locked);
    if (problem) toast(problem);
    else toast(locked ? `“${name}” is locked.` : `“${name}” isn’t locked any more.`);
  } catch (err) {
    toast(err instanceof LockedError ? 'Unlock first.' : (err as Error).message);
  }
}

/** What a locked note shows while the vault is shut. */
export function LockedPanel({ name }: { name?: string | null }) {
  const ui = useUi();
  return (
    <div className="empty locked-panel">
      <div className="lock-big" aria-hidden>🔒</div>
      <p>{name ? `“${name}” is locked.` : 'This is locked.'}</p>
      <button className="btn primary" onClick={() => void askToUnlock(ui)}>Unlock</button>
    </div>
  );
}

/** Settings: the PIN for locked notes. */
export function LockSettings() {
  const ui = useUi();
  const open = useVaultOpen();
  const [has, setHas] = useState<boolean | null>(null);
  const [canBio, setCanBio] = useState(false);
  const [bioOn, setBioOn] = useState(() => !!currentUser() && biometricOn(currentUser()!));
  useEffect(() => {
    vault.status().then((s) => setHas(s.exists), () => setHas(null));
  }, [open]);
  useEffect(() => {
    void biometricPossible().then(setCanBio);
  }, []);
  if (has === null) return null;
  return (
    <section>
      <h4>Locked notes</h4>
      <p className="muted small">
        {has
          ? `Locked notes and folders open with your PIN${bioOn ? ' (or Face ID / fingerprint here)' : ''} and lock again after 5 minutes without use.${open ? ' They’re unlocked right now.' : ''}`
          : 'Hold a note or folder and choose Lock to keep it behind a PIN. What’s inside is encrypted on your device.'}
      </p>
      {has && (
        <div className="row-buttons left">
          {open && <button className="btn" onClick={() => (vault.lock(), toast('Locked.'))}>Lock now</button>}
          <button className="btn" onClick={() => ui.show(<ChangePinSheet onClose={ui.close} />)}>Change PIN</button>
          {canBio && (
            <button
              className="btn"
              onClick={async () => {
                const me = currentUser();
                if (!me) return;
                if (bioOn) {
                  biometricOff(me);
                  setBioOn(false);
                  return toast('Face ID / fingerprint is off on this device.');
                }
                if (!(await askToUnlock(ui, 'To turn on Face ID or fingerprint, Kitt needs your PIN once.'))) return;
                try {
                  const raw = vault.rawKey();
                  if (!raw) return;
                  await biometricSetUp(me, 'Kitt locked notes', raw);
                  setBioOn(true);
                  toast('Locked notes can open with Face ID or fingerprint on this device.');
                } catch (err) {
                  if ((err as Error).name !== 'NotAllowedError') toast((err as Error).message);
                }
              }}
            >
              {bioOn ? 'Turn off Face ID / fingerprint' : 'Use Face ID / fingerprint'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function ChangePinSheet({ onClose }: { onClose(): void }) {
  const ui = useUi();
  const [cur, setCur] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="Change PIN" onClose={onClose}>
      <form
        className="sheet-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!PIN_RULE.test(pin)) return setMsg('Use 4 to 12 digits.');
          if (pin !== again) return setMsg('The two new PINs don’t match.');
          setBusy(true);
          setMsg(null);
          try {
            if (!vault.isOpen) {
              const r = await vault.unlock(cur);
              if (!r.ok) return setMsg(tryMessage(r));
            }
            const r = await vault.changePin(cur, pin);
            if (!r.ok) return setMsg(tryMessage(r));
            toast('PIN changed.');
            ui.close();
          } catch (err) {
            setMsg((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <PinField value={cur} onChange={setCur} placeholder="Current PIN" autoFocus />
        <PinField value={pin} onChange={setPin} placeholder="New PIN (4–12 digits)" />
        <PinField value={again} onChange={setAgain} placeholder="New PIN again" />
        {msg && <p className="hint">{msg}</p>}
        <div className="row-buttons">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change PIN'}</button>
        </div>
      </form>
    </Sheet>
  );
}
