// The guided tour: it opens each screen in turn and lights up the real button it
// talks about, with Next / Back / Skip. New accounts see a banner on the home screen
// until they start the tour or close the banner; Settings can start it again.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { currentUser, savePrefs } from '../lib/app';
import { db } from '../lib/db';
import { useUi, type Route } from './ui';

interface Step {
  route: Route['name'];
  /** First visible match is lit up; none = a card in the middle. */
  target?: string;
  title: string;
  text: string;
}

const STEPS: Step[] = [
  { route: 'home', title: 'Welcome to Kitt', text: 'Kitt is a chat that keeps your notes. Here’s a quick look around: it takes about a minute.' },
  { route: 'home', target: '[data-tour="composer"]', title: 'Jot it down', text: 'Type here and send. That’s the main way to use Kitt: just jot things down. It’s saved in your main folder, right away, even offline.' },
  { route: 'home', target: '[data-tour="create"]', title: 'Make things with +', text: 'Tap + to make a folder, a note, a checklist, a date or reminder, a whiteboard, or to add photos and videos.' },
  { route: 'home', target: '.search-bar', title: 'Look it up later', text: 'Search any word. Then tap Make a note: every chat with that word is gathered into one note, and new ones join by themselves. Take out what you don’t need, and add more details in its chat.' },
  { route: 'folders', target: '[data-tour="new-folder"]', title: 'Folders', text: 'Tap New folder to make one, and a folder to open it. Inside, New note makes a note.' },
  { route: 'folders', target: '.folder-grid', title: 'Hold for options', text: 'Hold a folder, note, message or event for its options: rename, move, share, color, delete and more. On a computer, right-click instead, and click and hold to drag things into your own order.' },
  { route: 'calendar', target: '[data-tour="new-event"]', title: 'Calendar and reminders', text: 'Pick a day and tap New event. Events can repeat and remind you. Hold one to edit it or add it to other days.' },
  { route: 'links', target: '[data-tour="new-link"]', title: 'Links', text: 'Save web links here and sort them into folders.' },
  { route: 'friends', target: '[data-tour="add-friend"]', title: 'Friends', text: 'Add friends by username. Then share a folder: hold it and choose Share.' },
  { route: 'settings', target: '[data-tour="tutorial"]', title: 'Settings', text: 'Theme, notifications, password and backups live here, and you can watch this tour again any time.' },
  { route: 'home', title: 'You’re set', text: 'Start by writing something below, or tap + to make your first folder.' },
];

let step: number | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export function startTour() {
  step = 0;
  emit();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function visible(sel: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el;
  }
  return null;
}

export function TourOverlay() {
  const at = useSyncExternalStore(subscribe, () => step);
  const ui = useUi();
  const [rect, setRect] = useState<DOMRect | null>(null);
  const s = at === null ? null : STEPS[at];

  // go to the step's screen
  useEffect(() => {
    if (!s) return;
    if (ui.route.name !== s.route) ui.reset({ name: s.route } as Route);
    (document.activeElement as HTMLElement | null)?.blur?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  // follow the lit-up button (screens load, keyboards close, things move)
  useEffect(() => {
    if (!s?.target) {
      setRect(null);
      return;
    }
    let scrolled = false;
    let raf = 0;
    const tick = () => {
      const el = visible(s.target!);
      if (el && !scrolled) {
        el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
        scrolled = true;
      }
      const r = el?.getBoundingClientRect() ?? null;
      setRect((old) => (old && r && old.x === r.x && old.y === r.y && old.width === r.width && old.height === r.height ? old : r));
      raf = window.setTimeout(tick, 200);
    };
    tick();
    return () => clearTimeout(raf);
  }, [s?.target, at]);

  useEffect(() => {
    if (at === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (at === null || !s) return null;
  const close = () => {
    step = null;
    emit();
    if (ui.route.name !== 'home') ui.reset({ name: 'home' });
  };
  const next = () => {
    if (at >= STEPS.length - 1) return close();
    step = at + 1;
    emit();
  };
  const back = () => {
    if (at === 0) return;
    step = at - 1;
    emit();
  };

  const pad = 6;
  const hole = rect && { left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 };
  const vh = window.innerHeight;
  // the card goes below the lit-up part when it's in the top half, above otherwise
  const cardStyle: React.CSSProperties = hole
    ? hole.top + hole.height / 2 < vh / 2
      ? { top: Math.min(hole.top + hole.height + 12, vh - 220) }
      : { bottom: Math.max(vh - hole.top + 12, 12) }
    : { top: '50%', transform: 'translateY(-50%)' };

  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-label={s.title}>
      <div className="tour-block" onClick={(e) => e.stopPropagation()} />
      {hole ? <div className="tour-hole" style={hole} /> : <div className="tour-dim" />}
      <div className="tour-card" style={cardStyle}>
        <div className="tour-count">{at + 1} of {STEPS.length}</div>
        <h3>{s.title}</h3>
        <p>{s.text}</p>
        <div className="tour-buttons">
          <button className="btn link-btn" onClick={close}>{at === STEPS.length - 1 ? 'Close' : 'Skip'}</button>
          <span style={{ flex: 1 }} />
          {at > 0 && <button className="btn" onClick={back}>Back</button>}
          <button className="btn primary" autoFocus onClick={next}>{at === STEPS.length - 1 ? 'Done' : at === 0 ? 'Start' : 'Next'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** On the home screen until the tour is started or the banner is closed (remembered for the account). */
export function TourBanner() {
  // wait for the saved settings, so someone who closed it never sees it flash
  const seen = useLiveQuery(async () => {
    const id = currentUser();
    if (!id) return true;
    const s = await db.settings.get(id);
    return !!s?.prefs?.tutorialSeen;
  }, []);
  const [gone, setGone] = useState(false);
  if (seen !== false || gone) return null;
  const done = () => {
    setGone(true);
    void savePrefs({ tutorialSeen: true });
  };
  return (
    <div className="tour-banner" role="status">
      <div>
        <b>New to Kitt?</b>
        <span>Take a one-minute tour of everything you can do.</span>
      </div>
      <button className="btn primary small" onClick={() => { done(); startTour(); }}>Start tutorial</button>
      <button className="icon-btn small" aria-label="Close" onClick={done}>×</button>
    </div>
  );
}

export function TutorialSection() {
  return (
    <section data-tour="tutorial">
      <h4>Tutorial</h4>
      <p className="muted small">A one-minute tour of everything Kitt can do.</p>
      <button className="btn" onClick={startTour}>Show the tutorial</button>
    </section>
  );
}
