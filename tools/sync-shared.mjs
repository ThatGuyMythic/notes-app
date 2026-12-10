// Copies the shared pure modules the notify Edge Function needs into its folder
// (Deno wants ".ts" on imports). Run after changing src/shared/{dates,links,reminders}.ts;
// tests/shared-copy.test.ts fails if the copies drift.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const files = ['dates', 'links', 'reminders'];
mkdirSync('supabase/functions/notify/_shared', { recursive: true });
for (const f of files) {
  const src = readFileSync(`src/shared/${f}.ts`, 'utf8').replace(/from '\.\/(\w+)'/g, "from './$1.ts'");
  writeFileSync(`supabase/functions/notify/_shared/${f}.ts`, `// GENERATED from src/shared/${f}.ts by tools/sync-shared.mjs — do not edit.\n${src}`);
}
console.log('synced', files.join(', '));
