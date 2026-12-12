import { useEffect, useState, useSyncExternalStore } from 'react';
import { makeTranscriptNote, myName, toast } from '../lib/app';
import { saveTextFile, transcriptText } from '../lib/transcript/text';
import type { TranscriptMsg } from '../lib/transcript/layout';
import {
  continueTranscript, editTranscript, finishTranscript, isViewing, markSeen, setViewing, startTranscript, stopTranscript, transcriptJob,
} from '../lib/transcript/job';
import type { Media } from '../shared/types';
import { Sheet, useUi } from './ui';

type Side = 'left' | 'right' | 'center';

export function useTranscriptJob() {
  const job = useSyncExternalStore(transcriptJob.subscribe, transcriptJob.get);
  const viewing = useSyncExternalStore(transcriptJob.subscribe, isViewing);
  return { job, viewing };
}

/** Starts a transcript of these photos/videos (or shows the one in progress). */
export function openTranscript(ui: ReturnType<typeof useUi>, items?: Media[], folderId?: string) {
  if (items && folderId) {
    const err = startTranscript(items, folderId);
    if (err) {
      const cur = transcriptJob.get();
      // the same ones again: just show it
      if (!cur || cur.mediaIds.join() !== items.map((m) => m.id).join()) return toast(err);
    }
  }
  ui.show(<TranscriptSheet onClose={ui.close} onOpenNote={(id) => ui.push({ name: 'note', id })} />);
}

/**
 * The transcript: reading progress (it carries on if this is closed), then the messages to
 * tidy — the other person on the left, you on the right — to make into a note, copy or download.
 */
export function TranscriptSheet({ onClose, onOpenNote }: { onClose(): void; onOpenNote(id: string): void }) {
  const ui = useUi();
  const { job } = useTranscriptJob();
  const [msgs, setMsgs] = useState<(TranscriptMsg & { side: Side })[]>([]);
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState('Me');
  const done = job?.status === 'done';
  useEffect(() => {
    void myName().then(setMe);
  }, []);

  useEffect(() => {
    setViewing(true);
    return () => setViewing(false);
  }, []);
  useEffect(() => {
    if (!done || !job) return;
    markSeen();
    setMsgs(
      job.messages.map((x) => ({
        side: x.kind === 'date' ? 'center' : job.kind === 'conversation' && x.side === 'left' ? 'left' : 'right',
        text: x.text,
        ...(x.kind ? { kind: x.kind } : {}),
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);
  const update = (next: (TranscriptMsg & { side: Side })[]) => {
    setMsgs(next);
    editTranscript(next);
  };

  const conversation = job?.kind === 'conversation';
  const text = () => transcriptText(msgs, { conversation, them: job?.title ?? 'Them', me });

  function downloadTxt() {
    const name = job?.title ? `Chat with ${job.title}` : 'Transcript';
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    saveTextFile(`${name} ${day}`, text());
  }

  async function makeNote() {
    if (!job) return;
    const suggested = job.title ? `Chat with ${job.title}` : conversation ? 'Chat transcript' : 'Transcript';
    const name = await ui.prompt('Name the note', suggested, 'Make note');
    if (name === null) return;
    setBusy(true);
    const r = await makeTranscriptNote(job.folderId, name, msgs);
    setBusy(false);
    if (r.error || !r.id) return toast(r.error ?? 'The note couldn’t be made.');
    toast('Note made.');
    finishTranscript();
    onClose();
    onOpenNote(r.id);
  }

  if (!job) {
    return (
      <Sheet title="Transcript" onClose={onClose}>
        <p className="hint">Nothing is being read right now.</p>
        <div className="row-buttons"><button className="btn" onClick={onClose}>Close</button></div>
      </Sheet>
    );
  }

  return (
    <Sheet title="Transcript" onClose={onClose}>
      {(job.status === 'working' || job.status === 'paused') && (
        <div className="transcript-progress" role="status">
          <div className="transcript-bar"><span style={{ width: `${Math.round(job.done * 100)}%` }} /></div>
          <p className="hint">{job.status === 'paused' ? 'Paused when Kitt was closed. It carries on from where it stopped.' : job.label}</p>
          <p className="hint">
            Read on this phone; nothing is sent anywhere. You can close this and keep using Kitt; it keeps reading
            {job.messages.length ? ` (${job.messages.length} message${job.messages.length === 1 ? '' : 's'} so far)` : ''}. Leaving Kitt
            pauses it, and it carries on when you come back.
          </p>
          <div className="row-buttons transcript-actions">
            <button className="btn" onClick={() => { stopTranscript(); onClose(); }}>Stop</button>
            {job.status === 'paused' ? (
              <button className="btn primary" onClick={continueTranscript}>Carry on</button>
            ) : (
              <button className="btn primary" onClick={onClose}>Keep reading in the background</button>
            )}
          </div>
        </div>
      )}
      {job.status === 'error' && (
        <>
          <p className="hint">{job.error}</p>
          <div className="row-buttons"><button className="btn" onClick={() => { finishTranscript(); onClose(); }}>Close</button></div>
        </>
      )}
      {done && msgs.length === 0 && (
        <>
          <p className="hint">No text was found.</p>
          <div className="row-buttons"><button className="btn" onClick={() => { finishTranscript(); onClose(); }}>Close</button></div>
        </>
      )}
      {done && msgs.length > 0 && (
        <>
          <p className="hint">
            {conversation ? `${job.title ?? 'The other person'} on the left, you on the right. Tap a message to fix it.` : 'Tap a line to fix it.'}
          </p>
          <div className="transcript-list">
            {msgs.map((m, i) =>
              m.side === 'center' ? (
                <div key={i} className="transcript-row center">
                  <span className="transcript-date">{m.text}</span>
                  <button className="icon-btn small" aria-label="Take out" title="Take out" onClick={() => update(msgs.filter((_, j) => j !== i))}>×</button>
                </div>
              ) : (
              <div key={i} className={`transcript-row ${m.side}`}>
                <button
                  className={`transcript-bubble${m.kind === 'media' ? ' media' : ''}`}
                  onClick={async () => {
                    const t = await ui.prompt('Fix the text', m.text, 'Save');
                    if (t === null) return;
                    update(t.trim() ? msgs.map((x, j) => (j === i ? { ...x, text: t.trim() } : x)) : msgs.filter((_, j) => j !== i));
                  }}
                >{m.text}</button>
                <span className="transcript-tools">
                  <button className="icon-btn small" aria-label="Other side" title="Other side" onClick={() => update(msgs.map((x, j) => (j === i ? { ...x, side: x.side === 'left' ? 'right' : 'left' } : x)))}>⇄</button>
                  <button className="icon-btn small" aria-label="Take out" title="Take out" onClick={() => update(msgs.filter((_, j) => j !== i))}>×</button>
                </span>
              </div>
              ),
            )}
          </div>
          <div className="row-buttons transcript-actions">
            {conversation && <button className="btn" onClick={() => update(msgs.map((x) => (x.side === 'center' ? x : { ...x, side: x.side === 'left' ? 'right' : 'left' })))}>Swap sides</button>}
            <button className="btn" onClick={() => void navigator.clipboard?.writeText(text()).then(() => toast('Copied.'))}>Copy text</button>
            <button className="btn" onClick={downloadTxt}>Download .txt</button>
            <button className="btn primary" disabled={busy} onClick={() => void makeNote()}>Make a note</button>
          </div>
          <div className="row-buttons">
            <button className="btn ghost" onClick={async () => { if (await ui.confirm('Throw this transcript away?', 'Throw away')) { finishTranscript(); onClose(); } }}>Throw away</button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/** The bar at the bottom while a transcript is being read, or is ready to look at. */
export function TranscriptBar() {
  const ui = useUi();
  const { job, viewing } = useTranscriptJob();
  if (!job || viewing) return null;
  const label =
    job.status === 'working' ? `Reading transcript… ${Math.round(job.done * 100)}%`
    : job.status === 'paused' ? 'Transcript paused'
    : job.status === 'error' ? 'Transcript couldn’t be read'
    : 'Transcript ready';
  return (
    <button className={`transcript-pill ${job.status}`} onClick={() => openTranscript(ui)}>
      {job.status === 'working' && <span className="transcript-pill-bar" style={{ width: `${Math.round(job.done * 100)}%` }} />}
      <span className="transcript-pill-text">{label}</span>
      <b>{job.status === 'paused' ? 'Carry on' : 'Open'}</b>
    </button>
  );
}
