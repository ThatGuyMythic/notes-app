// Web push on this device: turn on/off, status, test. Provider-neutral apart from
// the VAPID public key (the private key lives only in the server's secrets).
import { backend } from './backend';

export const VAPID_PUBLIC_KEY =
  (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() ||
  'BHE10joIYBYzZpj-WFKR_VDtbcWtXVCx9JTY1wd0gfdpdsInqG6hS1LEejR6LrpfhAw4cSPkXROzeKa3kKW-Z_U';

export type PushState =
  | 'unsupported' // this browser can't do web push
  | 'needs-install' // iPhone/iPad: only after "Add to Home Screen"
  | 'blocked' // the person said no in the browser
  | 'off'
  | 'on';

export const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

function keyBytes(b64url: string) {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function registration() {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export async function pushState(): Promise<PushState> {
  if (isIos() && !isStandalone()) return 'needs-install';
  if (!('PushManager' in window) || !('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

export async function turnOnPush(): Promise<PushState> {
  const state = await pushState();
  if (state === 'unsupported' || state === 'needs-install' || state === 'blocked') return state;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'blocked' : 'off';
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await backend.savePushSubscription({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, userAgent: navigator.userAgent });
  return 'on';
}

export async function turnOffPush() {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await backend.removePushSubscription(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  }
}

/** Re-sends this device's subscription after sign-in (it may have changed). */
export async function refreshPushSubscription() {
  if ((await pushState()) !== 'on') return;
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await backend.savePushSubscription({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, userAgent: navigator.userAgent }).catch(() => {});
}

export async function sendTestPush(): Promise<string> {
  const token = await backend.accessToken();
  if (!token) return 'Sign in first.';
  try {
    const res = await fetch(`${backend.functionsUrl}/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ op: 'test', token }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return j.error ?? `The server said ${res.status}.`;
    return j.delivered ? `Sent to ${j.delivered} device${j.delivered === 1 ? '' : 's'}.` : 'The push service refused it. Try turning notifications off and on.';
  } catch (e) {
    return `Couldn't reach the server (${(e as Error).message}).`;
  }
}
