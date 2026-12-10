// Links tab: saved links in link folders (made with buttons here, not by chat).
// Published Google Docs/Sheets open inside the app; everything else in the browser.
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { createLinkFolder, deleteLink, deleteLinkFolder, saveLink, shareLinkToNote, toast, updateLinkFolder } from '../lib/app';
import { db } from '../lib/db';
import type { LinkFolder, SavedLink } from '../shared/types';
import { useHold, useMyFolders } from './hooks';
import { Icon } from './Icon';
import { NavButton } from './nav';
import { type Route, Sheet, useUi } from './ui';

type Ui = ReturnType<typeof useUi>;

/** A published Google Doc/Sheet/Slides link, made embeddable; null for anything else. */
export function embedUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hostname !== 'docs.google.com') return null;
  const published = /\/d\/e\/[^/]+\/(pub|pubhtml|embed)/.test(u.pathname);
  if (!published) return null;
  if (u.pathname.includes('/document/')) u.searchParams.set('embedded', 'true');
  else if (u.pathname.includes('/spreadsheets/')) {
    u.searchParams.set('widget', 'true');
    u.searchParams.set('headers', 'false');
  }
  return u.href;
}

export function openSavedLink(l: Pick<SavedLink, 'id' | 'url' | 'view_mode'>, ui: Ui) {
  const embed = embedUrl(l.url);
  if (l.view_mode !== 'browser' && (l.view_mode === 'embed' || embed)) ui.push({ name: 'linkview', id: l.id });
  else window.open(l.url, '_blank', 'noopener');
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

export function LinksScreen({ folderId }: { folderId?: string | null }) {
  const ui = useUi();
  const here = folderId ?? null;
  const data = useLiveQuery(async () => ({ folders: await db.link_folders.toArray(), links: await db.saved_links.toArray() }), []);
  const folders = data?.folders ?? [];
  const current = folders.find((f) => f.id === here);
  const subs = folders.filter((f) => (f.parent_id ?? null) === here).sort((a, b) => a.name.localeCompare(b.name));
  const links = (data?.links ?? []).filter((l) => (l.link_folder_id ?? null) === here).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const path: LinkFolder[] = [];
  for (let f = current; f; f = folders.find((x) => x.id === f!.parent_id)) path.unshift(f);

  const done = (err: string | null) => err && toast(err);
  async function newFolder() {
    const name = await ui.prompt('New link folder', '', 'Create');
    if (name) done(await createLinkFolder(name, here));
  }
  function newLink() {
    ui.show(<Sheet onClose={ui.close}><LinkForm folderId={here} folders={folders} onDone={() => ui.close()} /></Sheet>);
  }

  return (
    <div className="screen">
      <header className="top">
        {here && <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>}
        <div className="title-block">
          {here && (
            <div className="crumbs">
              <button className="crumb" onClick={() => ui.replace({ name: 'links' })}>Links ›</button>
              {path.slice(0, -1).map((f) => (
                <button key={f.id} className="crumb" onClick={() => ui.replace({ name: 'links', folder: f.id })}>{f.name} ›</button>
              ))}
            </div>
          )}
          <h1>{current?.name ?? 'Links'}</h1>
        </div>
        <NavButton />
      </header>
      <div className="composer-tools links-tools">
        <button className="chip-btn" onClick={newLink}><Icon name="links" /> New link</button>
        <button className="chip-btn" onClick={newFolder}><Icon name="folder" /> New folder</button>
      </div>
      <div className="scroll link-list">
        {subs.length === 0 && links.length === 0 && (
          <div className="empty">
            <p>{here ? 'This folder is empty.' : 'Save links here with “New link”. Published Google Docs and Sheets open right inside the app.'}</p>
          </div>
        )}
        {subs.map((f) => (
          <LinkFolderRow key={f.id} f={f} folders={folders} ui={ui} done={done} />
        ))}
        {links.map((l) => (
          <LinkRow key={l.id} l={l} folders={folders} ui={ui} />
        ))}
      </div>
    </div>
  );
}

function LinkFolderRow({ f, folders, ui, done }: { f: LinkFolder; folders: LinkFolder[]; ui: Ui; done(e: string | null): void }) {
  const count = useLiveQuery(() => db.saved_links.where('link_folder_id').equals(f.id).count(), [f.id]);
  const hold = useHold(() =>
    ui.actions(f.name, [
      { label: 'Rename', run: async () => { const n = await ui.prompt('Rename link folder', f.name, 'Rename'); if (n) done(await updateLinkFolder(f.id, { name: n })); } },
      { label: 'Color', run: async () => { const c = await ui.pickColor(f.color); if (c) done(await updateLinkFolder(f.id, { color: c })); } },
      {
        label: 'Move',
        run: () =>
          ui.actions('Move to', [
            { label: 'Top level', run: async () => done(await updateLinkFolder(f.id, { parent_id: null })) },
            ...folders.filter((x) => x.id !== f.id).map((x) => ({ label: x.name, run: async () => done(await updateLinkFolder(f.id, { parent_id: x.id })) })),
          ]),
      },
      {
        label: 'Delete',
        danger: true,
        run: async () => {
          if (await ui.confirm(`“${f.name}”, its folders and every link in them will be deleted permanently.`)) done(await deleteLinkFolder(f.id));
        },
      },
    ]),
    () => ui.push({ name: 'links', folder: f.id }),
  );
  return (
    <button className="row link-folder" {...hold}>
      <span className="avatar" style={{ background: f.color, width: 40, height: 40, borderRadius: 12 }}><Icon name="folder" size={18} /></span>
      <span className="row-main"><span className="row-title">{f.name}</span><span className="row-sub">{count ?? 0} link{count === 1 ? '' : 's'}</span></span>
    </button>
  );
}

function LinkRow({ l, folders, ui }: { l: SavedLink; folders: LinkFolder[]; ui: Ui }) {
  const notesFolders = useMyFolders() ?? [];
  const hold = useHold(() =>
    ui.actions(l.title, [
      { label: 'Open in browser', run: () => void window.open(l.url, '_blank', 'noopener') },
      { label: 'Edit', run: () => ui.show(<Sheet onClose={ui.close}><LinkForm link={l} folderId={l.link_folder_id} folders={folders} onDone={() => ui.close()} /></Sheet>) },
      {
        label: 'Share into a note',
        hint: 'Adds a link bubble',
        run: async () => {
          const notes = (await db.notes.toArray()).filter((n) => n.type === 'chat');
          ui.actions('Share into', notes
            .map((n) => ({ n, label: n.is_central ? `${notesFolders.find((f) => f.id === n.folder_id)?.name ?? ''} (chat)` : n.title! }))
            .sort((a, b) => a.label.localeCompare(b.label))
            .map(({ n, label }) => ({ label, run: async () => { const e = await shareLinkToNote(l, n.id); toast(e ?? `Added to ${label}`); } })));
        },
      },
      {
        label: 'Delete',
        danger: true,
        run: async () => {
          if (await ui.confirm(`“${l.title}” will be deleted permanently.`)) {
            const e = await deleteLink(l.id);
            if (e) toast(e);
          }
        },
      },
    ]),
    () => openSavedLink(l, ui),
  );
  const embed = embedUrl(l.url);
  return (
    <button className="row link-row" {...hold}>
      <span className="avatar link" style={{ width: 40, height: 40, borderRadius: 12 }}><Icon name={embed ? 'note' : 'links'} size={18} /></span>
      <span className="row-main">
        <span className="row-title">{l.title}</span>
        <span className="row-sub">{host(l.url)}{embed && l.view_mode !== 'browser' ? ' · opens here' : ''}</span>
      </span>
    </button>
  );
}

function LinkForm({ link, folderId, folders, onDone }: { link?: SavedLink; folderId: string | null; folders: LinkFolder[]; onDone(): void }) {
  const [url, setUrl] = useState(link?.url ?? '');
  const [title, setTitle] = useState(link?.title ?? '');
  const [folder, setFolder] = useState<string>(link?.link_folder_id ?? folderId ?? '');
  const [mode, setMode] = useState<SavedLink['view_mode']>(link?.view_mode ?? 'auto');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="sheet-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await saveLink({ id: link?.id, url, title, link_folder_id: folder || null, view_mode: mode });
        if (r) setErr(r);
        else onDone();
      }}
    >
      <h3>{link ? 'Edit link' : 'New link'}</h3>
      <input className="field" autoFocus inputMode="url" placeholder="Address, e.g. docs.google.com/…" value={url} onChange={(e) => setUrl(e.target.value)} />
      <input className="field" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      <label className="box-where">
        Folder
        <select value={folder} onChange={(e) => setFolder(e.target.value)}>
          <option value="">Top level</option>
          {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>
      <label className="box-where">
        Opens
        <select value={mode} onChange={(e) => setMode(e.target.value as SavedLink['view_mode'])}>
          <option value="auto">Automatically (Google Docs/Sheets inside the app)</option>
          <option value="embed">Inside the app</option>
          <option value="browser">In the browser</option>
        </select>
      </label>
      {err && <p className="box-status bad">{err}</p>}
      <div className="row-buttons">
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary">{link ? 'Save' : 'Add link'}</button>
      </div>
    </form>
  );
}

/** A saved link shown inside the app (published Google Docs and Sheets). */
export function LinkViewScreen({ id }: { id: string }) {
  const ui = useUi();
  const l = useLiveQuery(() => db.saved_links.get(id), [id]);
  if (l === undefined) return null;
  const src = l ? embedUrl(l.url) ?? l.url : null;
  return (
    <div className="screen linkview">
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>
        <div className="title-block"><h1>{l?.title ?? 'Link'}</h1></div>
        {l && <button className="icon-btn" aria-label="Open in browser" title="Open in browser" onClick={() => window.open(l.url, '_blank', 'noopener')}><Icon name="share" /></button>}
        <NavButton />
      </header>
      {src ? <iframe className="link-frame" src={src} title={l?.title} sandbox="allow-scripts allow-same-origin allow-popups allow-forms" /> : <div className="empty"><p>This link was deleted.</p></div>}
    </div>
  );
}

export type { Route };
