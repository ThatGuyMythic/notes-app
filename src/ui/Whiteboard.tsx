// A whiteboard note: Excalidraw (loaded the first time a whiteboard opens), autosaved,
// with a small preview picture for lists and its text kept for search.
import { useLiveQuery } from 'dexie-react-hooks';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { addWhiteboardImage, createWhiteboard, media, saveWhiteboard, toast, vault } from '../lib/app';
import { openBoard } from '../lib/locks';
import { LockedPanel, useVaultOpen } from './Locks';
import { db } from '../lib/db';
import { sceneText } from '../lib/whiteboards';
import { folderPath } from '../shared/resolver';
import type { Folder, Note } from '../shared/types';
import { useMyFolders, usePrefs } from './hooks';
import { Icon } from './Icon';
import { NavButton } from './nav';
import { useUi } from './ui';

const Editor = lazy(() => import('./WhiteboardEditor'));

export function WhiteboardScreen({ note, menu }: { note: Note; menu(): void }) {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const folder = folders.find((f) => f.id === note.folder_id);
  const board = useLiveQuery(() => db.whiteboards.get(note.id), [note.id]);
  const open = useVaultOpen();
  return (
    <div className="screen whiteboard-screen">
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>
        <div className="title-block">
          <div className="crumbs">
            {folder && <button className="crumb" onClick={() => ui.push({ name: 'folder', id: folder.id })}>{folderPath(folder.id, folders).join(' › ')} ›</button>}
          </div>
          <h1>{note.title}{note.locked && <span className="lock-badge" aria-label="locked" title="Locked">🔒</span>}</h1>
        </div>
        <button className="icon-btn" aria-label="Whiteboard options" onClick={menu}><Icon name="more" /></button>
        <NavButton />
      </header>
      <div className="wb-host">
        {note.locked && !open ? (
          <LockedPanel name={note.title} />
        ) : board === undefined ? (
          <div className="empty"><p>Loading…</p></div>
        ) : board === null ? (
          <div className="empty"><p>This whiteboard hasn’t synced to this device yet.</p></div>
        ) : (
          <Suspense fallback={<div className="empty"><p>Opening the whiteboard…</p></div>}>
            <BoardHost key={String(open)} noteId={note.id} folders={folders} />
          </Suspense>
        )}
      </div>
    </div>
  );
}

/** Loads the saved drawing and its pictures, then hands them to the editor. */
function BoardHost({ noteId }: { noteId: string; folders: Folder[] }) {
  const prefs = usePrefs();
  const [initial, setInitial] = useState<{ scene: any; files: any[] } | null>(null);
  const fileMap = useRef<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      const stored = await db.whiteboards.get(noteId);
      // (a locked board is only opened here while the vault is open)
      const row = stored && (stored.scene_json as { sealed?: string }).sealed ? await openBoard(vault, stored) : stored;
      const scene = row?.scene_json ?? {};
      fileMap.current = { ...(scene.files ?? {}) };
      const files: any[] = [];
      for (const [fileId, mediaId] of Object.entries(fileMap.current)) {
        const m = await db.media.get(mediaId);
        if (!m) continue;
        const blob = await media.originalBlob(m).catch(() => null);
        if (!blob) continue;
        files.push({ id: fileId, mimeType: blob.type || m.mime, dataURL: await toDataUrl(blob), created: Date.parse(m.created_at) });
      }
      if (alive) setInitial({ scene, files });
    })();
    return () => {
      alive = false;
    };
  }, [noteId]);
  if (!initial) return <div className="empty"><p>Opening the whiteboard…</p></div>;
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  return (
    <Editor
      dark={dark}
      initialElements={initial.scene.elements ?? []}
      initialAppState={initial.scene.appState ?? {}}
      initialFiles={initial.files}
      onSave={async ({ elements, appState, files, preview }) => {
        // new pictures are stored like photos; the drawing keeps a reference to them
        for (const f of files) {
          if (fileMap.current[f.id]) continue;
          try {
            const blob = await (await fetch(f.dataURL)).blob();
            const ext = (blob.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
            fileMap.current[f.id] = await addWhiteboardImage(noteId, new File([blob], `drawing-image.${ext}`, { type: blob.type }));
          } catch (e) {
            toast(`Couldn't save a picture: ${(e as Error).message}`);
          }
        }
        await saveWhiteboard({
          note_id: noteId,
          scene_json: { elements, appState, files: { ...fileMap.current } },
          preview_image: preview,
          search_text: sceneText(elements),
        });
      }}
    />
  );
}

export function toDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Whiteboards tab: every whiteboard, newest first, with its preview. */
export function WhiteboardsTab() {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const boards = useLiveQuery(async () => {
    const notes = (await db.notes.toArray()).filter((n) => n.type === 'whiteboard');
    const rows = await db.whiteboards.bulkGet(notes.map((n) => n.id));
    return notes
      .map((n, i) => ({ note: n, board: rows[i] }))
      .sort((a, b) => (b.board?.updated_at ?? b.note.updated_at).localeCompare(a.board?.updated_at ?? a.note.updated_at));
  }, []);
  async function create() {
    const main = folders.find((f) => f.is_main);
    const title = await ui.prompt('New whiteboard', '', 'Next');
    if (!title) return;
    const folderId = await ui.pickFolder('Put it in', folders, { current: main?.id ?? null });
    if (!folderId) return;
    const r = await createWhiteboard(folderId, title);
    if (r.error) return toast(r.error);
    ui.push({ name: 'note', id: r.id! });
  }
  return (
    <div className="screen">
      <header className="top">
        <h1>Whiteboards</h1>
        <button className="btn small primary" onClick={create}><Icon name="plus" size={16} /> New</button>
        <NavButton />
      </header>
      <div className="scroll wb-grid">
        {boards?.length === 0 && (
          <div className="empty"><p>No whiteboards yet. Make one here or with the Whiteboard button above any chat box.</p></div>
        )}
        {boards?.map(({ note, board }) => {
          const f = folders.find((x) => x.id === note.folder_id);
          return (
            <button key={note.id} className="wb-card" onClick={() => ui.push({ name: 'note', id: note.id })}>
              <span className="wb-thumb">
                {board?.preview_image && !note.locked ? <img src={board.preview_image} alt="" /> : <Icon name="board" size={28} />}
              </span>
              <span className="wb-card-title">{note.title}{note.locked && <span className="lock-badge" aria-label="locked">🔒</span>}</span>
              <span className="wb-card-sub">
                <span className="dot" style={{ background: f?.color }} /> {f ? folderPath(f.id, folders).join(' › ') : ''}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
