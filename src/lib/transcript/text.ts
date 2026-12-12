// A transcript as plain text: each message with the person's name on the line above it,
// and a line for each new day.

export interface TextMsg {
  side: 'left' | 'right' | 'center';
  text: string;
  kind?: 'date' | 'media';
}

/** How a day line is kept in a note (notes only have two sides). */
export const dateMark = (day: string) => `— ${day} —`;
export const isDateMark = (t: string) => /^— .+ —$/.test(t.trim());
export const unmark = (t: string) => t.trim().replace(/^— | —$/g, '');

export function transcriptText(msgs: TextMsg[], o: { conversation: boolean; them: string; me: string }): string {
  if (!o.conversation) return msgs.filter((m) => m.kind !== 'date').map((m) => m.text).join('\n') + '\n';
  const blocks: string[] = [];
  for (const m of msgs) {
    if (m.kind === 'date' || isDateMark(m.text)) blocks.push(isDateMark(m.text) ? unmark(m.text) : m.text);
    else blocks.push(`${m.side === 'left' ? o.them : o.me}\n${m.text}`);
  }
  return blocks.join('\n\n') + '\n';
}

/** Saves text as a .txt file (a download). */
export function saveTextFile(name: string, text: string) {
  const clean = name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'Transcript';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = `${clean}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
