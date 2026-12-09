import { describe, expect, it } from 'vitest';
import { nameProblem } from '../../src/shared/naming';
import { freshDb } from './harness';

// The app checks names before sending; the server checks again. They must agree.
const samples = [
  'ideas', 'big ideas', 'a*b', 'C# notes', 'pins', 'pin', 'UNPIN', 'Undo', 'central', 'Central',
  'a *b', 'a ~b', 'a #b', '#a', '*a', '~a', '@a', '+a', '-a', '', ' ', ' a', 'a ', 'a\nb',
  'x'.repeat(80), 'x'.repeat(81), 'émoji 🎉', '[brackets]',
];

describe('app and server naming rules agree', () => {
  it('same verdict for every sample', async () => {
    const db = await freshDb();
    for (const s of samples) {
      const server = (await db.query<{ p: string | null }>('select private.name_problem($1) as p', [s])).rows[0].p;
      expect({ s, ok: server === null }).toEqual({ s, ok: nameProblem(s) === null });
    }
  });
});
