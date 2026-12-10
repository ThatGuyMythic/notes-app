// Serves Excalidraw's handwriting fonts from this site (not a CDN), so whiteboards work offline.
// The large Chinese/Japanese font (Xiaolai, 13 MB) is left out.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
const from = 'node_modules/@excalidraw/excalidraw/dist/prod/fonts';
const to = 'public/fonts';
if (existsSync(to)) rmSync(to, { recursive: true });
for (const f of readdirSync(from)) if (f !== 'Xiaolai') cpSync(`${from}/${f}`, `${to}/${f}`, { recursive: true });
console.log('excalidraw fonts copied');
