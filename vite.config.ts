import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // the image encoders ship their own .wasm files
  optimizeDeps: { exclude: ['@jsquash/avif', '@jsquash/webp'] },
  worker: { format: 'es' },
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
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['**/libheif*'],
        // encoders are big: fetched the first time a photo is sent, then kept for offline
        runtimeCaching: [
          {
            // the HEIC decoder (2 MB) loads only for HEIC photos
            urlPattern: ({ url }) => /\/assets\/libheif[^/]*\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'decoders', expiration: { maxEntries: 4 } },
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
