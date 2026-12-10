import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { folderPath } from '../shared/resolver';
import type { Folder, Side } from '../shared/types';
import { toast } from '../lib/app';
import { formatBytes, mediaType } from '../lib/media/plan';
import { Icon } from './Icon';

type Box =
  | { kind: 'folder'; name: string; parentId: string | null }
  | { kind: 'note'; name: string; folderId: string }
  | { kind: 'list'; name: string; line: number; replaceLine: boolean };

export interface ComposerProps {
  mode: 'home' | 'folder' | 'note';
  label: string;
  /** Shown in the empty text box, e.g. "Add to spec". */
  placeholder?: string;
  folders: Folder[];
  /** Current folder (main at home). */
  folderId: string;
  side: Side;
  onFlip(): void;
  /** A bubble is picked to merge into: no list-name box. */
  merging?: boolean;
  mergeLabel?: string | null;
  onClearMerge?(): void;
  onSend(text: string, files: File[]): Promise<void>;
  /** Largest single upload in MB. */
  uploadLimitMb: number;
}

interface Picked {
  file: File;
  url: string;
}

const DASH = /^\s*-/;

export function Composer(p: ComposerProps) {
  const [text, setText] = useState('');
  const [box, setBox] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Picked[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function addFiles(list: FileList | null) {
    if (!list) return;
    const limit = p.uploadLimitMb * 1024 * 1024;
    const ok: Picked[] = [];
    for (const file of Array.from(list)) {
      if (!mediaType(file.type, file.name)) {
        toast(`${file.name} isn't a photo or video.`);
        continue;
      }
      if (file.size > limit) {
        toast(`${file.name} is ${formatBytes(file.size)}, over your ${p.uploadLimitMb} MB limit (Settings → Storage).`);
        continue;
      }
      ok.push({ file, url: URL.createObjectURL(file) });
    }
    setPicked((cur) => [...cur, ...ok].slice(0, 20));
  }
  function removePicked(i: number) {
    setPicked((cur) => {
      URL.revokeObjectURL(cur[i].url);
      return cur.filter((_, j) => j !== i);
    });
  }

  // grow with content, up to a limit
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [text]);

  // caret position to restore right after the next render (no async gap)
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el || pendingCaret.current === null) return;
    el.focus();
    el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });
  const focusEnd = (value: string) => {
    pendingCaret.current = value.length;
  };

  const folderName = (id: string) => p.folders.find((f) => f.id === id)?.name ?? '';

  function openFolderBox() {
    setBox({ kind: 'folder', name: '', parentId: p.mode === 'home' ? null : p.folderId });
  }
  function openNoteBox() {
    setBox({ kind: 'note', name: '', folderId: p.folderId });
  }

  function onChange(value: string) {
    const prev = text;
    // "#" or "*" typed as the very first character opens the box
    if (prev === '' && (value === '#' || value === '*')) {
      value === '#' ? openFolderBox() : openNoteBox();
      return;
    }
    setText(value);
    // a "-" typed at the start of a line: ask for the list name (first dash only)
    if (value.length === prev.length + 1) {
      const caret = ta.current?.selectionStart ?? value.length;
      const lines = value.split('\n');
      const li = value.slice(0, caret).split('\n').length - 1;
      if (lines[li] === '-') {
        const contentStart = p.mode === 'home' ? 1 : 0;
        const otherDash = lines.some((l, i) => i !== li && i >= contentStart && DASH.test(l));
        const mergingNow = p.merging || lines[0].trim().startsWith('+');
        if (li >= contentStart && !otherDash && !mergingNow) {
          const prevLine = li - 1 >= contentStart ? lines[li - 1] : undefined;
          const usePrev = prevLine !== undefined && prevLine.trim() !== '' && !DASH.test(prevLine);
          setBox({ kind: 'list', name: usePrev ? prevLine!.trim() : '', line: li, replaceLine: usePrev });
        }
      }
    }
  }

  function confirmBox() {
    if (!box) return;
    const name = box.name.trim();
    if (!name) return;
    if (box.kind === 'list') {
      const lines = text.split('\n');
      if (box.replaceLine) lines[box.line - 1] = name;
      else lines.splice(box.line, 0, name);
      const dashLine = box.replaceLine ? box.line : box.line + 1;
      if (lines[dashLine] === '-') lines[dashLine] = '- ';
      const v = lines.join('\n');
      setText(v);
      setBox(null);
      focusEnd(v);
      return;
    }
    let line1: string;
    if (box.kind === 'folder') {
      line1 = box.parentId ? `${folderName(box.parentId)} #${name}` : `#${name}`;
    } else {
      const here = p.folderId;
      line1 = box.folderId === here ? `*${name}` : `${folderName(box.folderId)} *${name}`;
    }
    const v = `${line1}\n${text}`;
    setText(v);
    setBox(null);
    focusEnd(v);
  }

  async function send() {
    const value = text;
    const files = picked.map((x) => x.file);
    if ((!value.trim() && files.length === 0) || busy) return;
    setBusy(true);
    setText('');
    picked.forEach((x) => URL.revokeObjectURL(x.url));
    setPicked([]);
    try {
      await p.onSend(value, files);
    } finally {
      setBusy(false);
      ta.current?.focus();
    }
  }

  function insertNewline() {
    const el = ta.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    const v = text.slice(0, at) + '\n' + text.slice(end);
    pendingCaret.current = at + 1;
    setText(v);
  }

  // what the first line will do, shown in the mode label
  const first = text.split('\n')[0].trim();
  let label = p.label;
  if (/^#|\s#/.test(first)) label = 'Creating a folder';
  else if (/^\*/.test(first) || (p.mode === 'home' && /\s\*/.test(first))) label = 'Creating a note';

  const folderOptions = [...p.folders]
    .map((f) => ({ f, path: folderPath(f.id, p.folders).join(' › ') }))
    .sort((a, b) => a.path.localeCompare(b.path));

  return (
    <div className="composer-wrap">
      {box && <div className="box-backdrop" onClick={() => setBox(null)} />}
      {box && (
        <div className="name-box" role="dialog">
          <div className="name-box-title">
            {box.kind === 'folder' ? 'New folder' : box.kind === 'note' ? 'New note' : 'List name'}
          </div>
          <input
            className="field"
            autoFocus
            placeholder={box.kind === 'folder' ? 'Folder name' : box.kind === 'note' ? 'Note title' : 'e.g. Groceries'}
            value={box.name}
            enterKeyHint="done"
            onChange={(e) => setBox({ ...box, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                confirmBox();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setBox(null);
                ta.current?.focus();
              }
            }}
          />
          {box.kind === 'folder' && (
            <label className="box-where">
              Inside
              <select value={box.parentId ?? ''} onChange={(e) => setBox({ ...box, parentId: e.target.value || null })}>
                <option value="">Top level</option>
                {folderOptions.map(({ f, path }) => (
                  <option key={f.id} value={f.id}>{path}</option>
                ))}
              </select>
            </label>
          )}
          {box.kind === 'note' && (
            <label className="box-where">
              In folder
              <select value={box.folderId} onChange={(e) => setBox({ ...box, folderId: e.target.value })}>
                {folderOptions.map(({ f, path }) => (
                  <option key={f.id} value={f.id}>{path}</option>
                ))}
              </select>
            </label>
          )}
          <div className="row-buttons">
            <button className="btn" onClick={() => setBox(null)}>Cancel</button>
            <button className="btn primary" onClick={confirmBox} disabled={!box.name.trim()}>OK</button>
          </div>
        </div>
      )}

      <div className="composer-tools">
        <button className="chip-btn" onClick={openFolderBox}><Icon name="folder" /> Folder</button>
        <button className="chip-btn" onClick={openNoteBox}><Icon name="note" /> Note</button>
        <button className="chip-btn" disabled title="Whiteboards arrive in stage 6"><Icon name="board" /> Whiteboard</button>
      </div>
      <div className="mode-label">
        <span>{label}</span>
        {p.mergeLabel && (
          <span className="merge-chip">
            Next message goes into {p.mergeLabel}
            <button aria-label="Stop merging" onClick={p.onClearMerge}>×</button>
          </span>
        )}
      </div>
      {picked.length > 0 && (
        <div className="picked">
          {picked.map((x, i) => (
            <div key={x.url} className="picked-item">
              {x.file.type.startsWith('video/') ? <video src={x.url} muted playsInline /> : <img src={x.url} alt="" />}
              <button aria-label={`Remove ${x.file.name}`} onClick={() => removePicked(i)}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="composer">
        <input
          ref={fileInput}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button className="icon-btn attach" aria-label="Add photos or videos" title="Add photos or videos" onClick={() => fileInput.current?.click()} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="attach" />
        </button>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={picked.length ? 'Add a caption…' : p.mode === 'home' ? 'Name, #folder or *note…' : p.placeholder ?? 'Message'}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          enterKeyHint="send"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="icon-btn" aria-label="New line" title="New line" onClick={insertNewline} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="newline" />
        </button>
        {(
          <button
            className={`icon-btn flip ${p.side}`}
            aria-label={`Next bubble on the ${p.side}. Tap to flip.`}
            title={`Next bubble: ${p.side}`}
            onClick={p.onFlip}
            onMouseDown={(e) => e.preventDefault()}
          >
            <Icon name="flip" />
          </button>
        )}
        <button className="send-btn" aria-label="Send" disabled={(!text.trim() && picked.length === 0) || busy} onClick={send} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="send" />
        </button>
      </div>
    </div>
  );
}
