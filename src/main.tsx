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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
