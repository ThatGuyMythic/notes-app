// Face ID / fingerprint for locked notes, on one device.
//
// A passkey made on this device (platform authenticator, user verification required) with the
// PRF extension gives back a secret only after the face or finger check. That secret wraps the
// vault's key, and the wrapped key is kept on this device only. Turning it off (or signing out)
// forgets it; the PIN always works too.
import { b64, unb64 } from './vault';

type Bytes = Uint8Array<ArrayBuffer>;
const te = new TextEncoder();
const KEY = (user: string) => `kitt-bio:${user}`;

interface Saved {
  cred: string;
  salt: string;
  wrapped: string;
}

const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));

async function wrapperFrom(prf: ArrayBuffer, salt: Bytes) {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('kitt-vault-device') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function read(user: string): Saved | null {
  try {
    const raw = localStorage.getItem(KEY(user));
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

/** Whether this device might do it (it's only certain once set up). */
export async function biometricPossible(): Promise<boolean> {
  try {
    return typeof PublicKeyCredential !== 'undefined' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch {
    return false;
  }
}

export const biometricOn = (user: string) => read(user) !== null;

export function biometricOff(user: string) {
  try {
    localStorage.removeItem(KEY(user));
  } catch {
    /* private mode */
  }
}

/** Asks for the face/finger and gets the PRF secret for this credential. */
async function prfSecret(credId: Bytes, salt: Bytes): Promise<ArrayBuffer> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      timeout: 60_000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const out = (got?.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } } | undefined)?.prf?.results?.first;
  if (!out) throw new Error('This device can’t unlock locked notes with Face ID or fingerprint.');
  return out;
}

/** Sets it up on this device for the open vault's key. */
export async function biometricSetUp(user: string, userName: string, rawKey: Uint8Array): Promise<void> {
  const salt = random(32);
  const created = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Kitt', id: location.hostname },
      user: { id: random(16), name: userName, displayName: userName },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60_000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!created) throw new Error('Face ID or fingerprint wasn’t set up.');
  const ext = created.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
  if (ext.prf?.enabled === false) throw new Error('This device can’t unlock locked notes with Face ID or fingerprint.');
  const credId = new Uint8Array(created.rawId) as Bytes;
  // some devices give the secret straight away; others need one more check
  const secret = ext.prf?.results?.first ?? (await prfSecret(credId, salt));
  const iv = random(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await wrapperFrom(secret, salt), rawKey as Bytes));
  const wrapped = new Uint8Array(12 + ct.length);
  wrapped.set(iv);
  wrapped.set(ct, 12);
  localStorage.setItem(KEY(user), JSON.stringify({ cred: b64(credId), salt: b64(salt), wrapped: b64(wrapped) } satisfies Saved));
}

/** Face/finger check → the vault's key (null if it isn't set up here). */
export async function biometricKey(user: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const saved = read(user);
  if (!saved) return null;
  const salt = unb64(saved.salt);
  const secret = await prfSecret(unb64(saved.cred), salt);
  const w = unb64(saved.wrapped);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: w.subarray(0, 12) }, await wrapperFrom(secret, salt), w.subarray(12)));
  } catch {
    // made for a different key (a different account's vault): forget it
    biometricOff(user);
    throw new Error('Face ID or fingerprint needs setting up again in Settings.');
  }
}
