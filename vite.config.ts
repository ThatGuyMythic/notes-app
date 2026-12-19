import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';

type ManifestChunk = { file: string; isEntry?: boolean; imports?: string[]; dynamicImports?: string[] };

/**
 * Leaves the whiteboard editor's own pieces (diagram tools, maths fonts…) out of the
 * offline download; they're fetched, then cached, the first time a whiteboard opens.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withoutWhiteboardChunks<T extends { url: string }>(entries: T[]): { manifest: T[]; warnings: string[] } {
  let m: Record<string, ManifestChunk>;
  try {
    m = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'));
  } catch {
    return { manifest: entries, warnings: [] };
  }
  // the whiteboard editor and the drawing library: everything reached only through them
  const isBoard = (k: string) => k === 'src/ui/WhiteboardEditor.tsx' || k.includes('node_modules/@excalidraw/excalidraw/');
  const walk = (starts: string[], skipBoard: boolean) => {
    const seen = new Set<string>();
    const stack = [...starts];
    while (stack.length) {
      const k = stack.pop()!;
      if (seen.has(k) || !m[k] || (skipBoard && isBoard(k))) continue;
      seen.add(k);
      stack.push(...(m[k].imports ?? []), ...(m[k].dynamicImports ?? []));
    }
    return new Set([...seen].map((k) => m[k].file));
  };
  const core = walk(Object.keys(m).filter((k) => m[k].isEntry), true);
  const board = walk(Object.keys(m).filter(isBoard), false);
  return { manifest: entries.filter((e) => !board.has(e.url) || core.has(e.url)), warnings: [] };
}

export default defineConfig({
  // the image encoders ship their own .wasm files
  optimizeDeps: { exclude: ['@jsquash/avif', '@jsquash/webp'] },
  worker: { format: 'es' },
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        // no hand-made split: the whiteboard editor is already loaded only when a board opens
        // (a hand-made "excalidraw" file used to swallow React too, and as that file is left out
        // of the offline download, Kitt couldn't open offline)
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      // 'prompt': a new version waits for a tap instead of reloading mid-use
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Kitt',
        short_name: 'Kitt',
        description: 'Kitt — chat-style notes',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        // Android paints the strip by the keyboard and the gesture bar of the installed app
        // in these (they can't follow the in-app theme), so they're dark rather than white
        background_color: '#15171a',
        theme_color: '#15171a',
        id: '/',
        // a share or a shortcut opens the Kitt window that's already open
        launch_handler: { client_mode: ['focus-existing', 'auto'] },
        categories: ['productivity'],
        // Android: "Share → Kitt" from other apps (quick capture)
        share_target: {
          action: '/share-target',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['image/*', 'video/*'] }] },
        },
        // long-press the app icon
        shortcuts: [
          { name: 'Quick note', short_name: 'Note', url: '/?capture=1', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Calendar', url: '/?open=%7B%22name%22%3A%22calendar%22%7D', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Folders', url: '/?open=%7B%22name%22%3A%22folders%22%7D', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
        ],
        screenshots: [
          { src: 'screenshots/phone-1.png', sizes: '1080x2160', type: 'image/png', form_factor: 'narrow', label: 'Chat-style notes' },
          { src: 'screenshots/phone-2.png', sizes: '1080x2160', type: 'image/png', form_factor: 'narrow', label: 'Folders' },
          { src: 'screenshots/wide-1.png', sizes: '1920x1080', type: 'image/png', form_factor: 'wide', label: 'Kitt on a computer' },
        ],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // web push (reminders) lives in public/push-sw.js
        importScripts: ['push-sw.js'],
        navigateFallback: '/index.html',
        // games are pages of their own (opened inside Kitt), not Kitt's screens
        navigateFallbackDenylist: [/^\/games\//],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // the whiteboard editor and its fonts load the first time a whiteboard opens, then stay cached
        globIgnores: ['**/libheif*', 'fonts/**', '**/excalidraw*', 'ocr/**', 'games/**'],
        manifestTransforms: [async (entries) => withoutWhiteboardChunks(entries)],
        // encoders are big: fetched the first time a photo is sent, then kept for offline
        runtimeCaching: [
          {
            // a game's page: the newest version when online (so updates show straight away),
            // the saved copy when offline or the network is slow
            urlPattern: ({ url }) => url.pathname.startsWith('/games/') && (url.pathname.endsWith('/') || url.pathname.endsWith('.html')),
            handler: 'NetworkFirst',
            options: { cacheName: 'games', networkTimeoutSeconds: 4, expiration: { maxEntries: 400 } },
          },
          {
            // the rest of a game (code, pictures): kept for offline and refreshed in the background.
            // A game's code files get a new name each release, so a fresh page always brings fresh code.
            urlPattern: ({ url }) => url.pathname.startsWith('/games/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'games', expiration: { maxEntries: 400 } },
          },
          {
            // the text reader for transcripts (about 7 MB): fetched the first time it's used, then kept
            urlPattern: ({ url }) => url.pathname.startsWith('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'text-reader', expiration: { maxEntries: 8 } },
          },
          {
            // the HEIC decoder (2 MB) loads only for HEIC photos
            urlPattern: ({ url }) => /\/assets\/libheif[^/]*\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'decoders', expiration: { maxEntries: 4 } },
          },
          {
            // the whiteboard editor, its extra pieces and fonts
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/') && /\.(js|css)$/.test(url.pathname) && !/\/assets\/index-/.test(url.pathname) || url.pathname.startsWith('/fonts/'),
            handler: 'CacheFirst',
            options: { cacheName: 'whiteboard', expiration: { maxEntries: 60 } },
          },
          {
            urlPattern: ({ url }) => url.pathname.endsWith('.wasm'),
            handler: 'CacheFirst',
            options: { cacheName: 'encoders', expiration: { maxEntries: 10 } },
          },
        ],
      },
    }),
  ],
});
