// Games: small games to play when bored or with friends. Each one is its own page in
// public/games/<id>/, opened full screen inside Kitt. They run on the device (no server).
import { useEffect, useState } from 'react';
import { isAdmin, watchRoles } from '../lib/app';
import { NavButton } from './nav';
import { useUi } from './ui';

export interface Game {
  id: string;
  title: string;
  blurb: string;
  /** the page to open, under /games/ */
  path: string;
  cover?: string;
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
  if (!game) return <NotYet />;
  return (
    <div className="game-screen">
      {!loaded && <div className="game-loading">Loading {game.title}…</div>}
      <iframe className="game-frame" src={game.path} title={game.title} onLoad={() => setLoaded(true)} allow="fullscreen; gamepad; autoplay" />
      <button className="game-close" aria-label="Back to Kitt" onClick={() => ui.back()}>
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
