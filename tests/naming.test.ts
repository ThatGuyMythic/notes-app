import { describe, expect, it } from 'vitest';
import { folderNameProblem, nameProblem, noteTitleProblem, wouldCycle } from '../src/shared/naming';

const folders = [
  { id: 'm', name: 'main', parent_folder_id: null },
  { id: 'w', name: 'Work', parent_folder_id: null },
  { id: 'q', name: 'q1', parent_folder_id: 'w' },
];
const notes = [
  { id: 'n1', title: 'plan', folder_id: 'w' },
  { id: 'c1', title: null, folder_id: 'w' },
];

describe('naming rules', () => {
  it('accepts ordinary names', () => {
    for (const ok of ['ideas', 'big ideas', 'a*b', 'C# notes', 'x~y', 'email@home', 'Q1 – 2026', 'pins']) {
      expect(nameProblem(ok)).toBeNull();
    }
  });

  it('rejects reserved words in any case', () => {
    for (const bad of ['pin', 'UNPIN', 'Undo', 'central']) expect(nameProblem(bad)).toMatch(/reserved/);
  });

  it('rejects " *", " ~", " #" anywhere and # * ~ @ + at the start', () => {
    for (const bad of ['a *b', 'a ~b', 'a #b']) expect(nameProblem(bad)).toMatch(/contain/);
    for (const bad of ['#a', '*a', '~a', '@a', '+a']) expect(nameProblem(bad)).toMatch(/start with/);
  });

  it('rejects empty, padded, multi-line and over-long names', () => {
    expect(nameProblem('')).toBeTruthy();
    expect(nameProblem(' a')).toBeTruthy();
    expect(nameProblem('a\nb')).toBeTruthy();
    expect(nameProblem('x'.repeat(81))).toBeTruthy();
  });

  it('folder names are unique at any depth, ignoring case', () => {
    expect(folderNameProblem('Q1', folders, notes)).toMatch(/already exists/);
    expect(folderNameProblem('work', folders, notes)).toMatch(/already exists/);
    expect(folderNameProblem('Work', folders, notes, 'w')).toBeNull(); // renaming to itself
    expect(folderNameProblem('home', folders, notes)).toBeNull();
  });

  it('folder names may not equal note titles', () => {
    expect(folderNameProblem('PLAN', folders, notes)).toMatch(/note title/);
  });

  it('note titles may repeat across folders, not within one, and never equal a folder', () => {
    expect(noteTitleProblem('plan', 'm', folders, notes)).toBeNull();
    expect(noteTitleProblem('Plan', 'w', folders, notes)).toMatch(/already exists/);
    expect(noteTitleProblem('plan', 'w', folders, notes, 'n1')).toBeNull();
    expect(noteTitleProblem('q1', 'm', folders, notes)).toMatch(/folder name/);
  });

  it('detects moves into itself or a sub-folder', () => {
    expect(wouldCycle('w', 'q', folders)).toBe(true);
    expect(wouldCycle('w', 'w', folders)).toBe(true);
    expect(wouldCycle('q', 'm', folders)).toBe(false);
    expect(wouldCycle('q', null, folders)).toBe(false);
  });
});
