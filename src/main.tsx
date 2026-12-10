import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import './styles.css';

// A new version found while the app is just opening is applied at once;
// one that arrives mid-use shows a "Refresh" banner (see Shell) instead.
const openedAt = Date.now();
let interacted = false;
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => (interacted = true), { once: true, capture: true });
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (!interacted && Date.now() - openedAt < 15000) void updateSW(true);
    else window.dispatchEvent(new CustomEvent('app-update-ready', { detail: () => updateSW(true) }));
  },
});

// The keyboard lays over the page (see the viewport meta) and the app sizes itself to the
// part still visible. Letting the browser resize the window instead showed the installed
// app's light window background as a strip above the keyboard in dark mode.
const vv = window.visualViewport;
if (vv) {
  const fit = () => {
    const r = document.documentElement.style;
    r.setProperty('--app-h', `${Math.round(vv.height)}px`);
    r.setProperty('--app-top', `${Math.round(vv.offsetTop)}px`);
    // keyboard open: the gesture-bar gap under the composer isn't needed
    document.documentElement.toggleAttribute('data-kb', vv.height < window.innerHeight - 120);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
