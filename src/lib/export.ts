// Export a note, a folder, or everything as a zip:
//   <folder>/<sub folder>/<note>.md   one Markdown file per note (the folder chat is "Chat.md")
//   media/<id>-<name>                  the original photos and videos
//   data.json                          every exported row, for a future import
// Whiteboards are listed but not drawn yet (they arrive in a later stage).
import { downloadZip } from 'client-zip';
import type { Entry, EntryItem, Folder, Media, Note, NoteDate, NoteVersion } from '../shared/types';
import { describeDate } from '../shared/dates';
import { plainText } from '../shared/links';
import type { LocalDb } from './db';

export type ExportScope = { kind: 'note'; id: string } | { kind: 'folder'; id: string } | { kind: 'all' };

export interface ExportFile {
  name: string;
  /** Text, or a media row whose original is fetched while the zip is written. */
  text?: string;
  media?: Media;
  /** A whiteboard drawn as a picture at export time. */
  boardPng?: string;
}

const safe = (s: string) =>
  (s.replace(/[\\/:*?"<>|#\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled').replace(/^\.+/, '_');

export const mediaPath = (m: Media) => `media/${m.id.slice(0, 8)}-${safe(m.original_name)}`;

function stamp(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** One note as Markdown. Older versions follow the current one. */
export function noteMarkdown(
  title: string,
  path: string,
  versions: NoteVersion[],
  entries: Entry[],
  items: EntryItem[],
  media: Media[],
  type: Note['type'] = 'chat',
  dates: NoteDate[] = [],
) {
  const out: string[] = [`# ${title}`, '', `*${path}*`, ''];
  if (type === 'whiteboard') {
    const base = encodeURI(safe(title));
    out.push(`![${title}](${base}.png)`, '', `The drawing itself is in [${title}.excalidraw](${base}.excalidraw) (open it at excalidraw.com).`, '');
    return out.join('\n');
  }
  const ordered = [...versions].sort((a, b) => Number(b.is_current) - Number(a.is_current) || b.version_number - a.version_number);
  const oldestFirst = [...versions].sort((a, b) => a.version_number - b.version_number);
  for (const v of ordered) {
    const n = oldestFirst.indexOf(v) + 1;
    if (ordered.length > 1) out.push(`## Version ${n} of ${ordered.length}${v.is_current ? ' (newest)' : ''}${v.label ? ` — ${v.label}` : ''}`, '');
    const es = entries.filter((e) => e.version_id === v.id).sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (es.length === 0) out.push('_Empty._', '');
    for (const e of es) {
      out.push(`**${stamp(e.created_at)}**${e.side === 'left' ? ' ·  left' : ''}${e.edited_at ? ' · edited' : ''}`, '');
      if (e.type === 'link') {
        try {
          const l = JSON.parse(e.body);
          out.push(`[${l.title ?? l.url}](${l.url})`, '');
        } catch {
          out.push(e.body, '');
        }
      } else if (e.body) out.push(plainText(e.body), '');
      for (const d of dates.filter((x) => x.entry_id === e.id)) out.push(`📅 ${describeDate(d)}`);
      if (dates.some((x) => x.entry_id === e.id)) out.push('');
      const its = items.filter((i) => i.entry_id === e.id).sort((a, b) => a.position - b.position);
      its.forEach((i, n) => out.push(`${n + 1}. [${i.done ? 'x' : ' '}] ${i.text}`));
      if (its.length) out.push('');
      for (const m of media.filter((x) => x.entry_id === e.id).sort((a, b) => a.position - b.position)) {
        const p = encodeURI(`../`.repeat(path.split('/').length) + mediaPath(m));
        out.push(m.type === 'image' ? `![${m.caption ?? m.original_name}](${p})` : `[▶ ${m.caption ?? m.original_name}](${p})`);
        if (m.caption && m.type === 'image') out.push(`*${m.caption}*`);
        out.push('');
      }
    }
  }
  return out.join('\n');
}

/** Work out every file in the export (media is listed, fetched later). */
/** Opens sealed text from locked notes (the vault), when it's open. */
export interface Opener {
  isOpen: boolean;
  open(sealed: string): Promise<string>;
}

export async function planExport(d: LocalDb, scope: ExportScope, opener?: Opener): Promise<{ files: ExportFile[]; name: string; mediaCount: number }> {
  const folders = await d.folders.toArray();
  const byId = new Map(folders.map((f) => [f.id, f]));
  const pathOf = (f: Folder): string => {
    const parts: string[] = [];
    for (let x: Folder | undefined = f; x; x = x.parent_folder_id ? byId.get(x.parent_folder_id) : undefined) parts.unshift(safe(x.name));
    return parts.join('/');
  };

  let folderIds: Set<string>;
  let noteFilter: (n: Note) => boolean;
  let name: string;
  if (scope.kind === 'all') {
    folderIds = new Set(folders.map((f) => f.id));
    noteFilter = () => true;
    name = 'backup';
  } else if (scope.kind === 'folder') {
    folderIds = new Set([scope.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const f of folders) if (f.parent_folder_id && folderIds.has(f.parent_folder_id) && !folderIds.has(f.id)) {
        folderIds.add(f.id);
        grew = true;
      }
    }
    noteFilter = (n) => folderIds.has(n.folder_id);
    name = safe(byId.get(scope.id)?.name ?? 'folder');
  } else {
    const n = await d.notes.get(scope.id);
    folderIds = new Set(n ? [n.folder_id] : []);
    noteFilter = (x) => x.id === scope.id;
    name = safe(n?.title ?? 'note');
  }

  const notes = (await d.notes.toArray()).filter((n) => folderIds.has(n.folder_id) && noteFilter(n));
  const noteIds = notes.map((n) => n.id);
  const versions = await d.note_versions.where('note_id').anyOf(noteIds).toArray();
  const entries = await d.entries.where('version_id').anyOf(versions.map((v) => v.id)).toArray();
  const entryIds = entries.map((e) => e.id);
  const items = await d.entry_items.where('entry_id').anyOf(entryIds).toArray();
  const entrySet = new Set(entryIds);
  const media = (await d.media.toArray()).filter((m) => m.entry_id && entrySet.has(m.entry_id));
  const dates = await d.note_dates.where('entry_id').anyOf(entryIds).toArray();

  const files: ExportFile[] = [];
  const used = new Set<string>();
  const unique = (p: string) => {
    let q = p;
    for (let i = 2; used.has(q.toLowerCase()); i++) q = p.replace(/\.md$/, ` (${i}).md`);
    used.add(q.toLowerCase());
    return q;
  };
  for (const n of notes.sort((a, b) => Number(b.is_central) - Number(a.is_central) || a.created_at.localeCompare(b.created_at))) {
    const f = byId.get(n.folder_id);
    if (!f) continue;
    const dir = pathOf(f);
    const title = n.is_central ? `${f.name} — chat` : n.title ?? 'Untitled';
    const vs = versions.filter((v) => v.note_id === n.id);
    const vIds = new Set(vs.map((v) => v.id));
    let es = entries.filter((e) => vIds.has(e.version_id));
    const eIds = new Set(es.map((e) => e.id));
    let its = items.filter((i) => eIds.has(i.entry_id));
    const mdName = unique(`${dir}/${n.is_central ? 'Chat' : safe(n.title ?? 'Untitled')}.md`);
    // a locked note goes in readable only while it's unlocked
    if (n.locked && !opener?.isOpen) {
      files.push({ name: mdName, text: `# ${title}\n\n*${dir}*\n\n🔒 This note is locked. Unlock it in Kitt before exporting to include what's in it.\n` });
      continue;
    }
    if (n.locked && opener) {
      es = await Promise.all(es.map(async (e) => ({ ...e, body: await opener.open(e.body) })));
      its = await Promise.all(its.map(async (i) => ({ ...i, text: await opener.open(i.text) })));
    }
    const md = noteMarkdown(title, dir, vs, es, its, media.filter((m) => m.entry_id && eIds.has(m.entry_id)), n.type, dates.filter((d) => d.entry_id && eIds.has(d.entry_id)));
    files.push({ name: mdName, text: md });
    if (n.type === 'whiteboard') {
      let wb = await d.whiteboards.get(n.id);
      if (wb && n.locked && opener && typeof (wb.scene_json as { sealed?: string }).sealed === 'string') {
        wb = { ...wb, scene_json: JSON.parse(await opener.open((wb.scene_json as { sealed: string }).sealed)), preview_image: wb.preview_image ? await opener.open(wb.preview_image) : null };
      }
      const base = mdName.replace(/\.md$/, '');
      files.push({
        name: `${base}.excalidraw`,
        text: JSON.stringify({ type: 'excalidraw', version: 2, source: 'kitt', elements: wb?.scene_json.elements ?? [], appState: wb?.scene_json.appState ?? {}, files: {} }),
      });
      files.push({ name: `${base}.png`, boardPng: n.id });
    }
  }
  for (const m of media) files.push({ name: mediaPath(m), media: m });

  const exportedFolders = folders.filter((f) => folderIds.has(f.id));
  const data = { exported_at: new Date().toISOString(), scope, folders: exportedFolders, notes, note_versions: versions, entries, entry_items: items, media, note_dates: dates };
  files.push({ name: 'data.json', text: JSON.stringify(data, null, 1) });
  files.push({
    name: 'README.txt',
    text: `Kitt export, ${stamp(data.exported_at)}.\nEach note is a Markdown file inside its folder. Photos and videos are in media/ at full quality.\ndata.json holds everything in a form the app can read back.\n`,
  });
  return { files, name, mediaCount: media.length };
}

export interface ExportProgress {
  done: number;
  total: number;
  failed: string[];
}

/**
 * Write the zip. getOriginal returns the original photo/video (from this device,
 * or downloaded); anything that can't be fetched is listed in MISSING.txt.
 */
export async function writeExport(
  plan: { files: ExportFile[]; name: string },
  getOriginal: (m: Media) => Promise<Blob | null>,
  onProgress?: (p: ExportProgress) => void,
  drawBoard: (noteId: string) => Promise<Blob | null> = async () => null,
): Promise<{ blob: Blob | null; failed: string[]; saved: boolean }> {
  const total = plan.files.filter((f) => f.media).length;
  const prog: ExportProgress = { done: 0, total, failed: [] };
  const now = new Date();
  async function* inputs() {
    for (const f of plan.files) {
      if (f.text !== undefined) {
        yield { name: f.name, input: f.text, lastModified: now };
        continue;
      }
      if (f.boardPng) {
        const png = await drawBoard(f.boardPng).catch(() => null);
        if (png) yield { name: f.name, input: png, lastModified: now };
        continue;
      }
      const m = f.media!;
      let blob: Blob | null = null;
      try {
        blob = await getOriginal(m);
      } catch {
        blob = null;
      }
      prog.done++;
      if (blob) yield { name: f.name, input: blob, lastModified: new Date(m.created_at) };
      else prog.failed.push(m.original_name);
      onProgress?.({ ...prog });
    }
    if (prog.failed.length) yield { name: 'MISSING.txt', input: `These files could not be downloaded (offline?):\n${prog.failed.join('\n')}\n`, lastModified: now };
  }
  const filename = `kitt-${plan.name}-${now.toISOString().slice(0, 10)}.zip`;
  const picker = (window as any).showSaveFilePicker as undefined | ((o: unknown) => Promise<any>);
  if (picker) {
    let handle: any;
    try {
      handle = await picker({ suggestedName: filename, types: [{ description: 'Zip file', accept: { 'application/zip': ['.zip'] } }] });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return { blob: null, failed: [], saved: false };
      handle = null;
    }
    if (handle) {
      const writable = await handle.createWritable();
      await downloadZip(inputs()).body!.pipeTo(writable);
      return { blob: null, failed: prog.failed, saved: true };
    }
  }
  const blob = await downloadZip(inputs()).blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { blob, failed: prog.failed, saved: true };
}
