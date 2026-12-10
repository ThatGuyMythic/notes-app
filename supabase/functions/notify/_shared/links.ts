// GENERATED from src/shared/links.ts by tools/sync-shared.mjs — do not edit.
// Inline links inside bubbles: a folder (#), a note (*) or a date (@).
// They're kept in the bubble text as tokens that store the target's id,
//   ⟦f:<folder id>|work⟧   ⟦n:<note id>|plan⟧   ⟦d:2026-12-25|Dec 25⟧
// so renaming the target doesn't break the link, and a deleted target shows as gray text.

export type LinkKind = 'f' | 'n' | 'd';

/** A link picked in the composer, before the message is sent. */
export type LinkDraft =
  /** id null: the folder will be created (top level). */
  | { kind: 'folder'; literal: string; id: string | null; name: string; shown?: string }
  /** id null: the note will be created in folderId, or in a new top-level folder folderName. */
  | { kind: 'note'; literal: string; id: string | null; title: string; folderId: string | null; folderName: string; shown?: string }
  /** The text typed in the date box, e.g. "dec 25 3pm". */
  | { kind: 'date'; literal: string; text: string; shown?: string };

export type Segment = { text: string } | { kind: LinkKind; target: string; label: string; raw: string };

const TOKEN = /⟦([fnd]):([^|⟧]+)\|([^⟧]*)⟧/g;

export const token = (kind: LinkKind, target: string, label: string) => `⟦${kind}:${target}|${label.replace(/[|⟦⟧]/g, '')}⟧`;

export const hasLinks = (body: string) => body.includes('⟦');

export function segments(body: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of body.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ text: body.slice(last, m.index) });
    out.push({ kind: m[1] as LinkKind, target: m[2], label: m[3], raw: m[0] });
    last = m.index! + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

const SIGIL: Record<LinkKind, string> = { f: '#', n: '*', d: '@' };

/** Text with links shown as their labels ("#work", "*plan", "@Dec 25") — for search, previews and export. */
export function plainText(body: string, sigils = true) {
  if (!hasLinks(body)) return body;
  return segments(body)
    .map((s) => ('text' in s ? s.text : `${sigils ? SIGIL[s.kind] : ''}${s.label}`))
    .join('');
}

/** For editing a bubble: links become readable literals, and are put back on save. */
export function toEditable(body: string): { text: string; links: [string, string][] } {
  const links: [string, string][] = [];
  const text = segments(body)
    .map((s) => {
      if ('text' in s) return s.text;
      const literal = `${SIGIL[s.kind]}${s.label}`;
      links.push([literal, s.raw]);
      return literal;
    })
    .join('');
  return { text, links };
}

export function fromEditable(text: string, links: [string, string][]): string {
  // put each link back at its literal, in order; a literal that was edited away stays plain
  let out = '';
  let rest = text;
  for (const [literal, raw] of links) {
    const i = rest.indexOf(literal);
    if (i === -1) continue;
    out += rest.slice(0, i) + raw;
    rest = rest.slice(i + literal.length);
  }
  return out + rest;
}

/** Replaces each picked link's literal (first unreplaced occurrence, in order) with its token. */
export function applyTokens(text: string, replacements: { literal: string; token: string }[]): string {
  let out = '';
  let rest = text;
  for (const r of replacements) {
    const i = rest.indexOf(r.literal);
    if (i === -1) continue;
    out += rest.slice(0, i) + r.token;
    rest = rest.slice(i + r.literal.length);
  }
  return out + rest;
}

/** Ids of notes this bubble links to (for backlinks). */
export function linkedIds(body: string, kind: LinkKind): string[] {
  if (!hasLinks(body)) return [];
  return segments(body).flatMap((s) => ('kind' in s && s.kind === kind ? [s.target] : []));
}
