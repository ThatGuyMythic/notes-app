// Serves the text reader (Tesseract) from this site, not a CDN: the engine, its worker and the
// English data. Nothing a person photographs is sent anywhere; these files are only downloaded,
// the first time someone makes a transcript, then kept for offline use.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
const to = 'public/ocr';
if (existsSync(to)) rmSync(to, { recursive: true });
mkdirSync(to, { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', `${to}/worker.min.js`);
for (const v of ['tesseract-core-lstm', 'tesseract-core-simd-lstm', 'tesseract-core-relaxedsimd-lstm']) {
  cpSync(`node_modules/tesseract.js-core/${v}.wasm.js`, `${to}/${v}.wasm.js`);
}
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${to}/eng.traineddata.gz`);
console.log('text reader copied');
