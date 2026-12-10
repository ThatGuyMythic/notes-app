import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('notify function copies of shared code', () => {
  it.each(['dates', 'links', 'reminders'])('%s.ts matches src/shared (run node tools/sync-shared.mjs)', (f) => {
    const src = readFileSync(`src/shared/${f}.ts`, 'utf8').replace(/from '\.\/(\w+)'/g, "from './$1.ts'");
    const copy = readFileSync(`supabase/functions/notify/_shared/${f}.ts`, 'utf8');
    expect(copy).toBe(`// GENERATED from src/shared/${f}.ts by tools/sync-shared.mjs — do not edit.\n${src}`);
  });
});
