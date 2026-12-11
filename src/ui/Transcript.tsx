import { useEffect, useRef, useState } from 'react';
import { makeTranscriptNote, media as engine, toast } from '../lib/app';
import type { Transcript, TranscriptMsg } from '../lib/transcript/layout';
import { mergeFrame } from '../lib/transcript/layout';
import type { Media } from '../shared/types';
import { Sheet, useUi } from './ui';

type Side = 'left' | 'right';

async function sourceOf(m: Media): Promise<Blob | null> {
  if (m.type === 'video') return engine.originalBlob(m);
  // the large display copy (any phone can decode it); the original if that's all there is
  const url = (await engine.displaySrc(m, 'large')) ?? (await engine.originalSrc(m));
  if (!url) return null;
  try {
    return await (await fetch(url)).blob();
  } catch {
    return null;
  }
}

/**
 * Reads the text in a message's photos or video and shows it as a conversation (the other
 * person on the left, you on the right) to tidy, then make into a note or copy.
 */
export function TranscriptSheet({ items, folderId, onClose, onOpenNote }: { items: Media[]; folderId: string; onClose(): void; onOpenNote(id: string): void }) {
  const ui = useUi();
  const [progress, setProgress] = useState({ done: 0, label: 'Starting…' });
  const [result, setResult] = useState<Transcript | null>(null);
  const [msgs, setMsgs] = useState<(TranscriptMsg & { side: Side })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stop = useRef(new AbortController());

  useEffect(() => {
    let live = true;
    (async () => {
      const { readImage, readVideo } = await import('../lib/transcript/read');
      let all: TranscriptMsg[] = [];
      let kind: Transcript['kind'] = 'text';
      let title: string | undefined;
      for (let i = 0; i < items.length; i++) {
        const m = items[i];
        const part = (p: { done: number; label: string }) =>
          live && setProgress({ done: (i + p.done) / items.length, label: items.length > 1 ? `${p.label} (${i + 1} of ${items.length})` : p.label });
        const blob = await sourceOf(m);
        if (!blob) throw new Error('This photo or video isn’t on this device yet. Try again when you’re online.');
        const t = m.type === 'video' ? await readVideo(blob, part, stop.current.signal) : await readImage(blob, part);
        // several screenshots of one long chat: stitched together without repeats
        all = mergeFrame(all, t.messages);
        if (t.kind === 'conversation') kind = 'conversation';
        title ??= t.title;
      }
      if (!live) return;
      const done: Transcript = { kind, messages: all, title };
      setResult(done);
      setMsgs(all.filter((x) => kind !== 'conversation' || x.side !== 'center').map((x) => ({ side: kind === 'conversation' && x.side === 'left' ? 'left' : 'right', text: x.text })));
    })().catch((e) => {
      if (live && (e as Error).name !== 'AbortError') setError((e as Error).message || 'The text couldn’t be read.');
    });
    return () => {
      live = false;
      stop.current.abort();
      void import('../lib/transcript/read').then((r) => r.releaseReader());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const text = () =>
    msgs.map((m) => (result?.kind === 'conversation' ? `${m.side === 'left' ? result.title ?? 'Them' : 'Me'}: ${m.text}` : m.text)).join('\n');

  /** The transcript as a plain .txt file, saved to the device. */
  function downloadTxt() {
    const name = (result?.title ? `Chat with ${result.title}` : 'Transcript').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'Transcript';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text() + '\n'], { type: 'text/plain;charset=utf-8' }));
    a.download = `${name} ${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function makeNote() {
    const suggested = result?.title ? `Chat with ${result.title}` : result?.kind === 'conversation' ? 'Chat transcript' : 'Transcript';
    const name = await ui.prompt('Name the note', suggested, 'Make note');
    if (name === null) return;
    setBusy(true);
    const r = await makeTranscriptNote(folderId, name, msgs);
    setBusy(false);
    if (r.error || !r.id) return toast(r.error ?? 'The note couldn’t be made.');
    toast('Note made.');
    onClose();
    onOpenNote(r.id);
  }

  return (
    <Sheet title="Transcript" onClose={onClose}>
      {!result && !error && (
        <div className="transcript-progress" role="status">
          <div className="transcript-bar"><span style={{ width: `${Math.round(progress.done * 100)}%` }} /></div>
          <p className="hint">{progress.label}</p>
          <p className="hint">Read on this phone; nothing is sent anywhere. The first time takes a little longer.</p>
          <div className="row-buttons"><button className="btn" onClick={onClose}>Stop</button></div>
        </div>
      )}
      {error && (
        <>
          <p className="hint">{error}</p>
          <div className="row-buttons"><button className="btn" onClick={onClose}>Close</button></div>
        </>
      )}
      {result && msgs.length === 0 && (
        <>
          <p className="hint">No text was found in this {items.some((m) => m.type === 'video') ? 'video' : 'picture'}.</p>
          <div className="row-buttons"><button className="btn" onClick={onClose}>Close</button></div>
        </>
      )}
      {result && msgs.length > 0 && (
        <>
          <p className="hint">
            {result.kind === 'conversation'
              ? `${result.title ?? 'The other person'} on the left, you on the right. Tap a message to fix it.`
              : 'Tap a line to fix it.'}
          </p>
          <div className="transcript-list">
            {msgs.map((m, i) => (
              <div key={i} className={`transcript-row ${m.side}`}>
                <button
                  className="transcript-bubble"
                  onClick={async () => {
                    const t = await ui.prompt('Fix the text', m.text, 'Save');
                    if (t === null) return;
                    setMsgs(t.trim() ? msgs.map((x, j) => (j === i ? { ...x, text: t.trim() } : x)) : msgs.filter((_, j) => j !== i));
                  }}
                >{m.text}</button>
                <span className="transcript-tools">
                  <button className="icon-btn small" aria-label="Other side" title="Other side" onClick={() => setMsgs(msgs.map((x, j) => (j === i ? { ...x, side: x.side === 'left' ? 'right' : 'left' } : x)))}>⇄</button>
                  <button className="icon-btn small" aria-label="Take out" title="Take out" onClick={() => setMsgs(msgs.filter((_, j) => j !== i))}>×</button>
                </span>
              </div>
            ))}
          </div>
          <div className="row-buttons transcript-actions">
            {result.kind === 'conversation' && (
              <button className="btn" onClick={() => setMsgs(msgs.map((x) => ({ ...x, side: x.side === 'left' ? 'right' : 'left' })))}>Swap sides</button>
            )}
            <button className="btn" onClick={() => void navigator.clipboard?.writeText(text()).then(() => toast('Copied.'))}>Copy text</button>
            <button className="btn" onClick={downloadTxt}>Download .txt</button>
            <button className="btn primary" disabled={busy} onClick={() => void makeNote()}>Make a note</button>
          </div>
        </>
      )}
    </Sheet>
  );
}
