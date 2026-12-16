import { inkOn } from './color';
// A folder as an icon with its name underneath (Folders tab and Links tab grids).
import { useHold } from './hooks';
import { Icon } from './Icon';

/** A glossy folder shape in the folder's color, with its emoji or letter on the front. */
export function FolderIcon({ color, glyph, shared, size = 56 }: { color: string; glyph?: string | null; shared?: boolean; size?: number }) {
  return (
    <span className="folder-icon" style={{ ['--c' as string]: color, width: size, height: size * 0.82 }}>
      <svg viewBox="0 0 100 82" aria-hidden="true">
        <path className="fi-back" d="M8 6h28l8 9h48a6 6 0 0 1 6 6v8H2V12a6 6 0 0 1 6-6z" />
        <path className="fi-front" d="M2 24a6 6 0 0 1 6-6h84a6 6 0 0 1 6 6v50a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6z" />
        <path className="fi-gloss" d="M2 24a6 6 0 0 1 6-6h84a6 6 0 0 1 6 6v14C70 46 30 46 2 40z" />
      </svg>
      {glyph && <span className="fi-glyph" style={{ fontSize: size * 0.34, color: inkOn(color) }}>{glyph}</span>}
      {shared && (
        <span className="avatar-badge" title="Shared">
          <Icon name="group" size={Math.max(10, Math.round(size * 0.22))} />
        </span>
      )}
    </span>
  );
}

export function FolderTile(p: {
  name: string; color: string; glyph?: string | null; shared?: boolean; pinned?: boolean; locked?: boolean; sub?: string; onTap(): void; onHold(): void;
  /** Drag-to-order props (computer), and whether this one is being moved. */
  extra?: Record<string, unknown>; lifted?: boolean;
}) {
  const hold = useHold(p.onHold, p.onTap);
  return (
    <div className={`folder-tile${p.lifted ? ' lifted' : ''}`} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && p.onTap()} {...hold} {...p.extra}>
      <FolderIcon color={p.color} glyph={p.glyph} shared={p.shared} />
      <span className="ft-name">
        {p.pinned && <Icon name="pin" size={10} />}
        {p.name}
        {p.locked && <span className="lock-badge" aria-label="locked">🔒</span>}
      </span>
      {p.sub && <span className="ft-sub">{p.sub}</span>}
    </div>
  );
}
