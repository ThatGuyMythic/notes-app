// Offline search over the local database. Substring match on note titles,
// bubble text, checklist names and items, across all versions.
// Never matches folder names.
import { folderPath, versionPosition } from '../shared/resolver';
import { plainText } from '../shared/links';
import type { Folder, Note } from '../shared/types';
import type { LocalDb } from './db';

export type SearchType = 'all' | 'titles' | 'text' | 'checklists';

export interface SearchFilters {
  folderId?: string | null; // includes sub-folders
  type?: SearchType;
  from?: string | null; // yyyy-mm-dd
  to?: string | null;
}

export interface SearchHit {
  note: Note;
  /** The version the best match is in, when it isn't the current one. */
  versionId: string | null;
  label: string; // "plan (v1 of 3)"
  snippet: string;
  matchStart: number;
  matchLength: number;
  matches: number;
  latest: string;
}

export interface SearchGroup {
  folder: Folder;
  path: string[];
  hits: SearchHit[];
}

function makeSnippet(text: string, at: number, len: number, width = 70) {
  const flat = text.replace(/\s+/g, ' ');
  // keep positions roughly aligned after flattening
  const pre = text.slice(0, at).replace(/\s+/g, ' ').length;
  const start = Math.max(0, pre - Math.floor((width - len) / 2));
  const end = Math.min(flat.length, start + width);
  const s = (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '');
  return { snippet: s, matchStart: pre - start + (start > 0 ? 1 : 0) };
}

const within = (iso: string, f: SearchFilters) => {
  const day = iso.slice(0, 10);
  if (f.from && day < f.from) return false;
  if (f.to && day > f.to) return false;
  return true;
};

export async function search(d: LocalDb, term: string, filters: SearchFilters = {}): Promise<SearchGroup[]> {
  const q = term.trim().toLowerCase();
  if (!q) return [];
  const type = filters.type ?? 'all';
  const [folders, notes, versions, entries, items] = await Promise.all([
    d.folders.toArray(), d.notes.toArray(), d.note_versions.toArray(), d.entries.toArray(), d.entry_items.toArray(),
  ]);

  let allowed: Set<string> | null = null;
  if (filters.folderId) {
    allowed = new Set([filters.folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) if (f.parent_folder_id && allowed.has(f.parent_folder_id) && !allowed.has(f.id)) { allowed.add(f.id); grew = true; }
    }
  }

  const noteById = new Map(notes.map((n) => [n.id, n]));
  const versionById = new Map(versions.map((v) => [v.id, v]));
  const entryById = new Map(entries.map((e) => [e.id, e]));
  type Acc = { note: Note; best: { text: string; at: number; version: string | null; current: boolean }; matches: number; latest: string };
  const acc = new Map<string, Acc>();

  const add = (noteId: string, text: string, at: number, version: string | null, current: boolean, when: string) => {
    const note = noteById.get(noteId);
    if (!note || (allowed && !allowed.has(note.folder_id))) return;
    if (!within(when, filters)) return;
    const a = acc.get(noteId);
    if (!a) {
      acc.set(noteId, { note, best: { text, at, version, current }, matches: 1, latest: when });
      return;
    }
    a.matches++;
    if (when > a.latest) a.latest = when;
    // prefer a match in the current version
    if (!a.best.current && current) a.best = { text, at, version, current };
  };

  if (type === 'all' || type === 'titles') {
    for (const n of notes) {
      if (!n.title) continue;
      const at = n.title.toLowerCase().indexOf(q);
      if (at >= 0) add(n.id, n.title, at, null, true, n.created_at);
    }
  }
  if (type !== 'titles') {
    for (const e of entries) {
      if (type === 'text' && e.type !== 'text') continue;
      if (type === 'checklists' && e.type !== 'checklist') continue;
      if (e.body.startsWith('kitt1:')) continue; // locked notes are never searched inside
      const body = plainText(e.body, false);
      const at = body.toLowerCase().indexOf(q);
      if (at < 0) continue;
      const v = versionById.get(e.version_id);
      if (v) add(v.note_id, body, at, v.id, v.is_current, e.created_at);
    }
    if (type === 'all' || type === 'text') {
      // text written on whiteboards
      for (const w of await d.whiteboards.toArray()) {
        const at = w.search_text.toLowerCase().indexOf(q);
        if (at >= 0) add(w.note_id, w.search_text, at, null, true, w.updated_at);
      }
    }
    if (type === 'all' || type === 'checklists') {
      for (const i of items) {
        if (i.text.startsWith('kitt1:')) continue;
        const at = i.text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        const e = entryById.get(i.entry_id);
        const v = e && versionById.get(e.version_id);
        if (e && v) add(v.note_id, i.text, at, v.id, v.is_current, e.created_at);
      }
    }
  }

  const groups = new Map<string, SearchGroup>();
  for (const a of acc.values()) {
    const folder = folders.find((f) => f.id === a.note.folder_id);
    if (!folder) continue;
    let g = groups.get(folder.id);
    if (!g) groups.set(folder.id, (g = { folder, path: folderPath(folder.id, folders), hits: [] }));
    const name = a.note.is_central ? 'central' : a.note.title!;
    // "plan (v1 of 3)" when the note has several versions; the hit opens that version
    const own = versions.filter((v) => v.note_id === a.note.id);
    const pos = a.best.version ? versionPosition(own, a.best.version) : null;
    const label = pos && pos.count > 1 ? `${name} (v${pos.index} of ${pos.count})` : name;
    const s = makeSnippet(a.best.text, a.best.at, q.length);
    g.hits.push({ note: a.note, versionId: a.best.version && !a.best.current ? a.best.version : null, label, snippet: s.snippet, matchStart: s.matchStart, matchLength: q.length, matches: a.matches, latest: a.latest });
  }
  const out = [...groups.values()];
  for (const g of out) g.hits.sort((a, b) => b.latest.localeCompare(a.latest));
  out.sort((a, b) => b.hits[0].latest.localeCompare(a.hits[0].latest));
  return out;
}

/** Saved links (Links tab) whose title or address matches. */
export async function searchLinks(d: LocalDb, term: string) {
  const q = term.trim().toLowerCase();
  if (!q) return [];
  return (await d.saved_links.toArray()).filter((l) => l.title.toLowerCase().includes(q) || l.url.toLowerCase().includes(q));
}
