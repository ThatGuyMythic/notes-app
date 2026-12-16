// The vault: the key that opens locked notes, kept only in memory while unlocked.
//
// Made once, when the PIN is first set:
//   - a random 256-bit key (the one that seals and opens text)
//   - pinKey  = PBKDF2(PIN, salt)            (slow on purpose)
//   - proof   = HMAC(pinKey, "proof")        the server stores a hash of this to check tries
//   - half    = 32 random bytes              the server keeps this and gives it back only for
//                                            the right proof, so wrong tries can be limited
//   - wrapped = AES-GCM(HKDF(pinKey + half), key)
//   - a recovery code wraps the same key a second way (it's long enough not to need the half)
// Nothing secret ever leaves the device: the server gets the proof, the half (which is useless
// without the PIN) and the wrapped key (useless without both).
import type { Backend } from '../services/backend';

const PIN_ROUNDS = 310_000;
const RECOVERY_ROUNDS = 100_000;
export const SEAL = 'kitt1:';

type Bytes = Uint8Array<ArrayBuffer>;

const te = new TextEncoder();
const td = new TextDecoder();

export const b64 = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));
const subtle = () => crypto.subtle;

async function stretch(secret: string, salt: Bytes, rounds: number): Promise<Bytes> {
  const base = await subtle().importKey('raw', te.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, 256));
}

async function proofOf(k: Bytes, label: string): Promise<string> {
  const h = await subtle().importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await subtle().sign('HMAC', h, te.encode(label)));
}

async function wrapKeyFrom(material: Bytes, salt: Bytes, info: string): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', material, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptBytes(key: CryptoKey, data: Bytes): Promise<Bytes> {
  const iv = random(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, data));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}
async function decryptBytes(key: CryptoKey, data: Bytes): Promise<Bytes> {
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, key, data.subarray(12)));
}

const concat = (a: Bytes, b: Bytes) => {
  const o = new Uint8Array(a.length + b.length);
  o.set(a);
  o.set(b, a.length);
  return o;
};

// ---- the recovery code -------------------------------------------------------------

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

/** A new recovery code: 6 groups of 4 (120 bits). */
export function newRecoveryCode(): string {
  const r = random(24);
  const chars = Array.from(r, (b) => CODE_CHARS[b % 32]).join('');
  return chars.match(/.{4}/g)!.join('-');
}
/** As typed, made comparable ("abcd efgh" → "ABCD-EFGH"). */
export function normalizeCode(code: string): string {
  const raw = code.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1');
  return (raw.match(/.{1,4}/g) ?? []).join('-');
}

// ---- the parts, as stored -----------------------------------------------------------

export interface VaultRow {
  salt: string;
  wrapped_key: string;
  recovery_salt: string;
  wrapped_key_recovery: string;
}

/** Everything the server is given for a PIN (the half included, which it keeps). */
async function pinParts(pin: string, key: Bytes) {
  const salt = random(16);
  const half = random(32);
  const pinKey = await stretch(pin, salt, PIN_ROUNDS);
  const wrapper = await wrapKeyFrom(concat(pinKey, half), salt, 'kitt-vault-pin');
  return {
    p_salt: b64(salt),
    p_pin_proof: await proofOf(pinKey, 'kitt-vault-proof'),
    p_server_half: b64(half),
    p_wrapped_key: b64(await encryptBytes(wrapper, key)),
  };
}
async function recoveryParts(code: string, key: Bytes) {
  const salt = random(16);
  const k = await stretch(normalizeCode(code), salt, RECOVERY_ROUNDS);
  const wrapper = await wrapKeyFrom(k, salt, 'kitt-vault-recovery');
  return {
    p_recovery_salt: b64(salt),
    p_recovery_proof: await proofOf(k, 'kitt-recovery-proof'),
    p_wrapped_key_recovery: b64(await encryptBytes(wrapper, key)),
  };
}

export type TryResult = { ok: true } | { ok: false; waitSeconds: number; triesLeft?: number; error?: string };

// ---- the vault itself ----------------------------------------------------------------

type Listener = (open: boolean) => void;

export class Vault {
  private key: CryptoKey | null = null;
  /** Raw key bytes, kept only while open, to re-wrap it for a new PIN or recovery code. */
  private raw: Bytes | null = null;
  private listeners = new Set<Listener>();
  private cache = new Map<string, string>();
  private waiting = new Map<string, Promise<string>>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Locks again after this long without use while open. */
  idleMs = 5 * 60_000;

  constructor(private backend: Pick<Backend, 'rpc'> & { vaultRow(): Promise<VaultRow | null> }) {}

  get isOpen() {
    return this.key !== null;
  }
  onChange(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn(this.isOpen);
  }

  async status(): Promise<{ exists: boolean; failed: number; waitSeconds: number }> {
    const s = await this.backend.rpc<{ exists: boolean; failed: number; wait_seconds: number }>('vault_status');
    return { exists: s.exists, failed: s.failed, waitSeconds: s.wait_seconds };
  }

  /** Sets the first PIN. Returns the recovery code (show it once). Leaves the vault open. */
  async create(pin: string): Promise<string> {
    const key = random(32);
    const code = newRecoveryCode();
    await this.backend.rpc('vault_create', { ...(await pinParts(pin, key)), ...(await recoveryParts(code, key)) });
    await this.use(key);
    return code;
  }

  /** Opens with the PIN. */
  async unlock(pin: string): Promise<TryResult> {
    const row = await this.backend.vaultRow();
    if (!row) return { ok: false, waitSeconds: 0, error: 'No PIN has been set' };
    const salt = unb64(row.salt);
    const pinKey = await stretch(pin, salt, PIN_ROUNDS);
    const r = await this.backend.rpc<{ ok: boolean; server_half?: string; wait_seconds?: number; tries_left?: number; error?: string }>('vault_unlock', {
      p_pin_proof: await proofOf(pinKey, 'kitt-vault-proof'),
    });
    if (!r.ok || !r.server_half) return { ok: false, waitSeconds: r.wait_seconds ?? 0, triesLeft: r.tries_left, error: r.error };
    const wrapper = await wrapKeyFrom(concat(pinKey, unb64(r.server_half)), salt, 'kitt-vault-pin');
    await this.use(await decryptBytes(wrapper, unb64(row.wrapped_key)));
    return { ok: true };
  }

  /** A new PIN while open (the current PIN proves it's me). */
  async changePin(currentPin: string, newPin: string): Promise<TryResult> {
    if (!this.raw) throw new Error('Unlock first');
    const row = await this.backend.vaultRow();
    if (!row) throw new Error('No PIN has been set');
    const proof = await proofOf(await stretch(currentPin, unb64(row.salt), PIN_ROUNDS), 'kitt-vault-proof');
    const r = await this.backend.rpc<{ ok: boolean; wait_seconds?: number; tries_left?: number }>('vault_change_pin', {
      p_proof: proof,
      p_with: 'pin',
      ...(await pinParts(newPin, this.raw)),
    });
    return r.ok ? { ok: true } : { ok: false, waitSeconds: r.wait_seconds ?? 0, triesLeft: r.tries_left };
  }

  /** Forgot the PIN: the recovery code opens the vault and sets a new PIN and a new code. */
  async recover(code: string, newPin: string): Promise<{ ok: true; newCode: string } | (TryResult & { ok: false })> {
    const row = await this.backend.vaultRow();
    if (!row) return { ok: false, waitSeconds: 0, error: 'No PIN has been set' };
    const salt = unb64(row.recovery_salt);
    const k = await stretch(normalizeCode(code), salt, RECOVERY_ROUNDS);
    let key: Bytes;
    try {
      key = await decryptBytes(await wrapKeyFrom(k, salt, 'kitt-vault-recovery'), unb64(row.wrapped_key_recovery));
    } catch {
      // still counted by the server, so guessing codes is limited too
      const r = await this.backend.rpc<{ ok: boolean; wait_seconds?: number; tries_left?: number }>('vault_change_pin', {
        p_proof: 'x'.repeat(24),
        p_with: 'recovery',
        ...(await pinParts(newPin, random(32))),
        ...(await recoveryParts(newRecoveryCode(), random(32))),
      });
      return { ok: false, waitSeconds: r.wait_seconds ?? 0, triesLeft: r.tries_left };
    }
    const newCode = newRecoveryCode();
    const r = await this.backend.rpc<{ ok: boolean; wait_seconds?: number; tries_left?: number }>('vault_change_pin', {
      p_proof: await proofOf(k, 'kitt-recovery-proof'),
      p_with: 'recovery',
      ...(await pinParts(newPin, key)),
      ...(await recoveryParts(newCode, key)),
    });
    if (!r.ok) return { ok: false, waitSeconds: r.wait_seconds ?? 0, triesLeft: r.tries_left };
    await this.use(key);
    return { ok: true, newCode };
  }

  /** Opens with key bytes (from the PIN, a recovery code or this device's fingerprint/face). */
  async use(raw: Bytes) {
    this.raw = raw;
    this.key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    this.touch();
    this.emit();
  }

  /** The key bytes, while open (for wrapping it for this device's fingerprint/face). */
  rawKey(): Bytes | null {
    return this.raw;
  }

  lock() {
    if (!this.key) return;
    this.key = null;
    this.raw = null;
    this.cache.clear();
    this.waiting.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.emit();
  }

  /** Keeps it open a while longer (called whenever locked things are used). */
  touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.key) this.idleTimer = setTimeout(() => this.lock(), this.idleMs);
  }

  // ---- sealing and opening text ----

  async seal(text: string): Promise<string> {
    if (!this.key) throw new LockedError();
    if (text === '' || text.startsWith(SEAL)) return text;
    this.touch();
    const out = SEAL + b64(await encryptBytes(this.key, te.encode(text)));
    this.cache.set(out, text);
    return out;
  }

  async open(sealed: string): Promise<string> {
    if (!sealed.startsWith(SEAL)) return sealed;
    const hit = this.cache.get(sealed);
    if (hit !== undefined) return hit;
    if (!this.key) throw new LockedError();
    this.touch();
    let p = this.waiting.get(sealed);
    if (!p) {
      const key = this.key;
      p = decryptBytes(key, unb64(sealed.slice(SEAL.length)))
        .then((b) => td.decode(b))
        .catch(() => '⚠ (couldn’t be opened)')
        .then((t) => {
          if (this.key === key) this.cache.set(sealed, t);
          this.waiting.delete(sealed);
          return t;
        });
      this.waiting.set(sealed, p);
    }
    return p;
  }

  /** Opened text if it's ready now (for drawing); undefined while it's being opened or locked. */
  peek(sealed: string): string | undefined {
    if (!sealed.startsWith(SEAL)) return sealed;
    return this.cache.get(sealed);
  }

  async sealBytes(data: Bytes): Promise<Bytes> {
    if (!this.key) throw new LockedError();
    this.touch();
    return encryptBytes(this.key, data);
  }
  async openBytes(data: Bytes): Promise<Bytes> {
    if (!this.key) throw new LockedError();
    this.touch();
    return decryptBytes(this.key, data);
  }
}

export class LockedError extends Error {
  constructor() {
    super('Unlock first');
  }
}

export const isSealed = (t: string | null | undefined) => typeof t === 'string' && t.startsWith(SEAL);
