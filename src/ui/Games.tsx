// Games: small games to play when bored or with friends. Each one is its own page in
// public/games/<id>/, opened full screen inside Kitt. They run on the device (no server).
import { useEffect, useState } from 'react';
import { currentUser, isAdmin, myName, watchRoles } from '../lib/app';
import { backend } from '../services/backend';
import { NavButton } from './nav';
import { useUi } from './ui';

export interface Game {
  id: string;
  title: string;
  blurb: string;
  /** the page to open, under /games/ */
  path: string;
  cover?: string;
  /** which corner Kitt's close button sits in (default right), to keep clear of the game's own buttons */
  closeSide?: 'left' | 'right';
  /** the game asks Kitt who's playing (see tellGameWhoIsPlaying) */
  wantsPlayer?: boolean;
}

/** Games is admin-only while it's being tried out. To give it to everyone, return true here. */
export const canPlayGames = () => isAdmin();
/** Re-renders when this account's roles arrive. */
export function useCanPlayGames() {
  const [, bump] = useState(0);
  useEffect(() => watchRoles(() => bump((n) => n + 1)), []);
  return canPlayGames();
}

export const GAMES: Game[] = [
  {
    id: 'the-last-lantern',
    title: 'The Last Lantern',
    blurb: 'In development: grow a village, run the gates that open around it.',
    path: '/games/the-last-lantern/index.html',
    closeSide: 'left',
    wantsPlayer: true,
  },
  {
    id: 'spirit-realm',
    title: 'The Spirit Realm',
    blurb: 'A card-battling adventure: fight, collect cards, forge and build your deck.',
    path: '/games/spirit-realm/index.html',
    cover: '/games/spirit-realm/art/title-bg.webp',
  },
];

export function GamesScreen() {
  const ui = useUi();
  if (!useCanPlayGames()) return <NotYet />;
  return (
    <div className="screen">
      <header className="top">
        <h1>Games</h1>
        <NavButton />
      </header>
      <div className="scroll games-grid">
        {GAMES.map((g) => (
          <button key={g.id} className="game-card" onClick={() => ui.push({ name: 'game', id: g.id })} aria-label={`Play ${g.title}`}>
            <span className="game-cover">{g.cover ? <img src={g.cover} alt="" loading="lazy" /> : null}</span>
            <span className="game-title">{g.title}</span>
            <span className="game-blurb">{g.blurb}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A game, full screen, with a way back to Kitt. */
export function GameScreen({ id }: { id: string }) {
  const ui = useUi();
  const allowed = useCanPlayGames();
  const game = allowed ? GAMES.find((g) => g.id === id) : undefined;
  const [loaded, setLoaded] = useState(false);
  // games keep the screen to themselves: no pinch-zoom or pull-to-refresh fighting them
  useEffect(() => {
    if (!game) return;
    document.body.classList.add('playing');
    return () => document.body.classList.remove('playing');
  }, [game]);
  // while playing, closing the tab (e.g. Ctrl+W while crouch-walking) asks "Leave site?" first
  useEffect(() => {
    if (!game) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [game]);
  // answer the game when it asks who's playing
  useEffect(() => {
    if (!game?.wantsPlayer) return;
    return tellGameWhoIsPlaying();
  }, [game]);
  if (!game) return <NotYet />;
  return (
    <div className="game-screen">
      {!loaded && <div className="game-loading">Loading {game.title}…</div>}
      <iframe className="game-frame" src={game.path} title={game.title} onLoad={() => setLoaded(true)} allow="fullscreen; gamepad; autoplay" />
      <button className={`game-close${game.closeSide === 'left' ? ' left' : ''}`} aria-label="Back to Kitt" onClick={() => ui.back()}>
        ×
      </button>
    </div>
  );
}

function NotYet() {
  return (
    <div className="screen">
      <header className="top">
        <h1>Games</h1>
        <NavButton />
      </header>
      <div className="empty"><p>Nothing here yet.</p></div>
    </div>
  );
}

/**
 * Talking to a game in a frame (only same-site frames are answered):
 *   'last-lantern-ready'     -> 'kitt-player': the account playing, whether it's an admin (from the
 *                               database role), and the art drawn in the game's drawing tool
 *   'last-lantern-save-art'  -> 'kitt-art-saved': saves a drawn picture (admins only; the database
 *                               checks too)
 * Returns a stop function.
 */
const LANTERN = 'the-last-lantern';
function tellGameWhoIsPlaying() {
  const onMessage = async (event: MessageEvent) => {
    if (event.origin !== location.origin) return;
    const frame = event.source as Window | null;
    const data = event.data as { type?: string; requestId?: string; artId?: string; png?: string };
    const userId = currentUser();
    if (!frame || !userId) return;
    const reply = (message: Record<string, unknown>) => frame.postMessage(message, location.origin);

    if (data?.type === 'last-lantern-ready') {
      const [name, art] = await Promise.all([
        myName().catch(() => ''),
        backend.gameArt?.(LANTERN).catch(() => []) ?? Promise.resolve([]),
      ]);
      reply({ type: 'kitt-player', userId, name, isAdmin: isAdmin(), art });
    } else if (data?.type === 'last-lantern-save-art') {
      const fail = (error: string) => reply({ type: 'kitt-art-saved', requestId: data.requestId, ok: false, error });
      if (!isAdmin()) return fail('Only admins can save art.');
      if (typeof data.artId !== 'string' || typeof data.png !== 'string') return fail('Nothing to save.');
      try {
        const version = await backend.saveGameArt!(LANTERN, data.artId, data.png);
        reply({ type: 'kitt-art-saved', requestId: data.requestId, ok: true, version });
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Saving failed.');
      }
    }
  };
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}
