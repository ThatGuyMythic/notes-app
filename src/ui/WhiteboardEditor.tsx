// The Excalidraw editor (its own chunk; see vite.config.ts). Saves a couple of seconds
// after drawing stops, and when the whiteboard is closed.
import { Excalidraw, exportToBlob } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { useEffect, useRef } from 'react';

// fonts come from this site (copied at build time), so drawing works offline
(window as any).EXCALIDRAW_ASSET_PATH = `${location.origin}/`;

interface SaveArgs {
  elements: unknown[];
  appState: Record<string, unknown>;
  files: { id: string; dataURL: string; mimeType: string }[];
  preview: string | null;
}

// only these view settings are kept with the drawing
const KEEP = ['viewBackgroundColor', 'gridSize', 'gridModeEnabled', 'zoom', 'scrollX', 'scrollY'];

export default function WhiteboardEditor(p: {
  dark: boolean;
  initialElements: unknown[];
  initialAppState: Record<string, unknown>;
  initialFiles: any[];
  onSave(a: SaveArgs): Promise<void>;
}) {
  const latest = useRef<{ elements: readonly any[]; appState: any; files: any } | null>(null);
  const version = useRef(0);
  const savedVersion = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  // only real edits are saved (Excalidraw also calls onChange while scrolling and loading)
  const sig = (els: readonly any[], files: any) => `${els.reduce((n: number, e: any) => n + (e.version ?? 0), 0)}:${els.length}:${Object.keys(files ?? {}).length}`;
  const lastSig = useRef(sig(p.initialElements as any[], Object.fromEntries(p.initialFiles.map((f) => [f.id, f]))));

  async function save() {
    if (!latest.current || savedVersion.current === version.current) return;
    const v = version.current;
    const { elements, appState, files } = latest.current;
    const live = elements.filter((e) => !e.isDeleted);
    let preview: string | null = null;
    try {
      if (live.length) {
        const blob = await exportToBlob({
          elements: live,
          appState: { ...appState, exportBackground: true, viewBackgroundColor: appState.viewBackgroundColor ?? '#ffffff' },
          files,
          mimeType: 'image/webp',
          quality: 0.6,
          maxWidthOrHeight: 360,
        });
        preview = await new Promise<string>((res) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result));
          r.readAsDataURL(blob);
        });
      }
    } catch {
      preview = null;
    }
    const used = new Set(live.filter((e) => e.type === 'image' && e.fileId).map((e) => e.fileId));
    const keptState: Record<string, unknown> = {};
    for (const k of KEEP) if (k in appState) keptState[k] = appState[k];
    saving.current = p.onSave({
      elements: elements as unknown[],
      appState: keptState,
      files: Object.values(files ?? {}).filter((f: any) => used.has(f.id)) as SaveArgs['files'],
      preview,
    });
    await saving.current;
    savedVersion.current = v;
  }

  useEffect(() => {
    const flush = () => void save();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      if (timer.current) clearTimeout(timer.current);
      void save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="wb-editor">
      <Excalidraw
        theme={p.dark ? 'dark' : 'light'}
        initialData={{ elements: p.initialElements as any, appState: { ...p.initialAppState, theme: p.dark ? 'dark' : 'light' }, files: Object.fromEntries(p.initialFiles.map((f) => [f.id, f])) as any }}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: { saveFileToDisk: true } } }}
        onChange={(elements, appState, files) => {
          latest.current = { elements, appState, files };
          const now = sig(elements, files);
          if (now === lastSig.current) return;
          lastSig.current = now;
          version.current++;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), 1500);
        }}
      />
    </div>
  );
}
