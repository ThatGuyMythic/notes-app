// Shared UI plumbing: navigation stack (wired to the phone's back button),
// bottom sheets, confirm/prompt dialogs and folder pickers.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Folder } from '../shared/types';
import { FOLDER_COLORS, folderPath } from '../shared/resolver';

export type Route =
  | { name: 'home' }
  | { name: 'folders' }
  | { name: 'folder'; id: string; mode?: 'notes' | 'chat' }
  | { name: 'note'; id: string; version?: string }
  | { name: 'settings' }
  | { name: 'calendar'; day?: string }
  | { name: 'notifications' }
  | { name: 'whiteboards' }
  | { name: 'links'; folder?: string }
  | { name: 'linkview'; id: string }
  | { name: 'friends' }
  | { name: 'games' }
  | { name: 'game'; id: string };

export interface SheetAction {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
  run: () => void | Promise<void>;
}

interface UiApi {
  route: Route;
  stack: Route[];
  push(r: Route): void;
  /** Swap the current screen without adding a back step. */
  replace(r: Route): void;
  back(): void;
  reset(r: Route): void;
  actions(title: string, items: SheetAction[]): void;
  confirm(message: string, okLabel?: string): Promise<boolean>;
  prompt(title: string, initial?: string, okLabel?: string): Promise<string | null>;
  pickFolder(title: string, folders: Folder[], opts?: { allowTop?: boolean; exclude?: Set<string>; current?: string | null }): Promise<string | null | undefined>;
  /** Resolves to a color, '' for automatic (when allowAuto), or null when closed. */
  pickColor(current: string | null, title?: string, colors?: string[], allowAuto?: boolean): Promise<string | null>;
  show(node: ReactNode): void;
  close(): void;
}

const Ctx = createContext<UiApi | null>(null);
export const useUi = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('UiProvider missing');
  return v;
};

export function UiProvider({ initial, children }: { initial: Route; children: ReactNode }) {
  const [stack, setStack] = useState<Route[]>(() => {
    const s = history.state?.stack as Route[] | undefined;
    return s?.length ? s : [initial];
  });
  const [sheet, setSheetRaw] = useState<ReactNode>(null);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // null closes with an exit animation; anything else opens at once
  const setSheet = useCallback((node: ReactNode) => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (node === null) {
      setClosing(true);
      closeTimer.current = setTimeout(() => {
        setSheetRaw(null);
        setClosing(false);
      }, 190);
    } else {
      setClosing(false);
      setSheetRaw(node);
    }
  }, []);
  const sheetOpen = useRef(false);
  sheetOpen.current = sheet !== null;
  const stackRef = useRef(stack);
  stackRef.current = stack;

  useEffect(() => {
    if (!history.state?.stack) history.replaceState({ stack }, '');
    const onPop = (e: PopStateEvent) => {
      // back closes an open sheet first
      if (sheetOpen.current) {
        setSheet(null);
        history.pushState({ stack: stackRef.current }, '');
        return;
      }
      setStack((e.state?.stack as Route[]) ?? [initial]);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = useCallback((next: Route[]) => {
    history.pushState({ stack: next }, '');
    setStack(next);
  }, []);

  const close = useCallback(() => setSheet(null), [setSheet]);

  const api: UiApi = {
    route: stack[stack.length - 1],
    stack,
    push: (r) => go([...stack, r]),
    replace: (r) => {
      const next = [...stack.slice(0, -1), r];
      history.replaceState({ stack: next }, '');
      setStack(next);
    },
    back: () => (stack.length > 1 ? history.back() : undefined),
    reset: (r) => go([r]),
    show: setSheet,
    close,
    actions: (title, items) =>
      setSheet(
        <Sheet title={title} onClose={close}>
          <div className="actions">
            {items.map((a) => (
              <button
                key={a.label}
                className={`action${a.danger ? ' danger' : ''}`}
                disabled={a.disabled}
                onClick={async () => {
                  close();
                  await a.run();
                }}
              >
                {a.label}
                {a.hint && <small>{a.hint}</small>}
              </button>
            ))}
          </div>
        </Sheet>,
      ),
    confirm: (message, okLabel = 'Delete') =>
      new Promise((resolve) => {
        const done = (v: boolean) => {
          setSheet(null);
          resolve(v);
        };
        setSheet(
          <Sheet title="Are you sure?" onClose={() => done(false)}>
            <p className="sheet-text">{message}</p>
            <div className="row-buttons">
              <button className="btn" onClick={() => done(false)}>Cancel</button>
              <button className="btn danger" onClick={() => done(true)}>{okLabel}</button>
            </div>
          </Sheet>,
        );
      }),
    prompt: (title, initialValue = '', okLabel = 'Save') =>
      new Promise((resolve) => {
        const done = (v: string | null) => {
          setSheet(null);
          resolve(v);
        };
        setSheet(<PromptSheet title={title} initial={initialValue} okLabel={okLabel} onDone={done} />);
      }),
    pickFolder: (title, folders, opts = {}) =>
      new Promise((resolve) => {
        const done = (v: string | null | undefined) => {
          setSheet(null);
          resolve(v);
        };
        const list = folders
          .filter((f) => !opts.exclude?.has(f.id))
          .map((f) => ({ f, path: folderPath(f.id, folders).join(' › ') }))
          .sort((a, b) => a.path.localeCompare(b.path));
        setSheet(
          <Sheet title={title} onClose={() => done(undefined)}>
            <div className="actions scroll">
              {opts.allowTop && (
                <button className={`action${opts.current === null ? ' current' : ''}`} onClick={() => done(null)}>
                  Top level
                </button>
              )}
              {list.map(({ f, path }) => (
                <button key={f.id} className={`action${opts.current === f.id ? ' current' : ''}`} onClick={() => done(f.id)}>
                  <span className="dot" style={{ background: f.color }} />
                  {path}
                </button>
              ))}
            </div>
          </Sheet>,
        );
      }),
    pickColor: (current, title = 'Color', colors = FOLDER_COLORS, allowAuto = false) =>
      new Promise((resolve) => {
        const done = (v: string | null) => {
          setSheet(null);
          resolve(v);
        };
        setSheet(
          <Sheet title={title} onClose={() => done(null)}>
            <div className="swatches">
              {allowAuto && (
                <button className={`swatch auto${!current ? ' on' : ''}`} aria-label="Automatic" title="Automatic" onClick={() => done('')}>A</button>
              )}
              {colors.map((c) => (
                <button key={c} className={`swatch${c === current ? ' on' : ''}`} style={{ background: c }} aria-label={c} onClick={() => done(c)} />
              ))}
              <label className={`swatch custom${current && !colors.includes(current) ? ' on' : ''}`} title="Any color" style={current && !colors.includes(current) ? { background: current } : undefined}>
                <input type="color" defaultValue={current || '#5aa9e6'} aria-label="Any color" onChange={(e) => done(e.target.value)} />
                <span aria-hidden="true">+</span>
              </label>
            </div>
          </Sheet>,
        );
      }),
  };

  return (
    <Ctx.Provider value={api}>
      {children}
      {sheet && <div className={`sheet-layer${closing ? ' closing' : ''}`}>{sheet}</div>}
    </Ctx.Provider>
  );
}

export function Sheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // the finger that opened this menu may still be down: its release isn't a tap here
  const downOn = useRef<'backdrop' | 'sheet' | null>(null);
  return (
    <div
      className="sheet-backdrop"
      onPointerDown={(e) => (downOn.current = e.target === e.currentTarget ? 'backdrop' : 'sheet')}
      onClick={(e) => {
        if (e.target === e.currentTarget && (downOn.current === 'backdrop' || e.detail === 0)) onClose();
      }}
    >
      <div
        className="sheet"
        onClickCapture={(e) => {
          if (e.detail !== 0 && downOn.current !== 'sheet') {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={title}
      >
        <div className="sheet-grip" />
        {title && <h3 className="sheet-title">{title}</h3>}
        {children}
      </div>
    </div>
  );
}

function PromptSheet({ title, initial, okLabel, onDone }: { title: string; initial: string; okLabel: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(initial);
  return (
    <Sheet title={title} onClose={() => onDone(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onDone(v);
        }}
      >
        <input className="field" autoFocus value={v} onChange={(e) => setV(e.target.value)} enterKeyHint="done" />
        <div className="row-buttons">
          <button type="button" className="btn" onClick={() => onDone(null)}>Cancel</button>
          <button type="submit" className="btn primary">{okLabel}</button>
        </div>
      </form>
    </Sheet>
  );
}
