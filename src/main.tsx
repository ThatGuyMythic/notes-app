import './lib/install';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import { CrashGuard } from './ui/Rescue';
import './styles.css';
import { installTapSounds } from './lib/sounds';

installTapSounds();

// A new version found while the app is just opening is applied at once;
// one that arrives mid-use shows a "Refresh" banner (see Shell) instead.
const openedAt = Date.now();
let interacted = false;
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => (interacted = true), { once: true, capture: true });
let updateWaiting = false;
const typing = () => {
  const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && !!el.value;
};
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    updateWaiting = true;
    if (!interacted && Date.now() - openedAt < 15000) void updateSW(true);
    else window.dispatchEvent(new CustomEvent('app-update-ready', { detail: () => updateSW(true) }));
  },
  onRegisteredSW(_url, reg) {
    // look for a new version whenever the app comes back to the screen
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void reg?.update().catch(() => {});
    });
  },
});
// an old copy shouldn't linger: a waiting update is applied when the app is reopened
// (switched back to), unless something is being typed
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && updateWaiting && !typing()) void updateSW(true);
});

// The keyboard lays over the page (see the viewport meta) and the app sizes itself to the
// part still visible. Letting the browser resize the window instead showed the installed
// app's light window background as a strip above the keyboard in dark mode.
const vv = window.visualViewport;
// Chrome on Android also reports the keyboard through the VirtualKeyboard API; some
// installed apps never shrink visualViewport, so the keyboard covered the composer.
const vk = (navigator as Navigator & { virtualKeyboard?: EventTarget & { overlaysContent: boolean; boundingRect: DOMRect } }).virtualKeyboard;
let kbHeight = 0;
const fit = () => {
  const r = document.documentElement.style;
  const full = window.innerHeight;
  // (__kbTest lets the automated tests pretend a keyboard is open)
  const kb = Math.max(kbHeight, (window as Window & { __kbTest?: number }).__kbTest ?? 0);
  const visible = Math.min(vv ? vv.height : full, full - kb);
  r.setProperty('--app-h', `${Math.round(visible)}px`);
  r.setProperty('--app-top', `${Math.round(vv && !kb ? vv.offsetTop : 0)}px`);
  // keyboard open: the gesture-bar gap under the composer isn't needed
  document.documentElement.toggleAttribute('data-kb', visible < full - 120);
};
if (vk) {
  vk.overlaysContent = true;
  vk.addEventListener('geometrychange', () => {
    kbHeight = vk.boundingRect.height;
    fit();
  });
}
if (vv) {
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
}
window.addEventListener('resize', fit);
// the keyboard slides in after focus; check again while it does, then keep the field in view
const settle = () => {
  for (const t of [60, 180, 350, 600, 900]) setTimeout(fit, t);
  setTimeout(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && /^(TEXTAREA|INPUT)$/.test(el.tagName)) el.scrollIntoView({ block: 'nearest' });
  }, 650);
};
document.addEventListener('focusin', settle);
document.addEventListener('focusout', settle);
window.addEventListener('kb-test', fit);
fit();

(window as Window & { __kittStarted?: boolean }).__kittStarted = true;
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
  </StrictMode>,
);
