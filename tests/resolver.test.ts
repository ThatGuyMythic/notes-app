import { beforeEach, describe, expect, it } from 'vitest';
import { planMessage, type Ctx } from '../src/shared/resolver';
import { MemDb } from './memoryLookup';

let db: MemDb;
const home: Ctx = { mode: 'home', folderId: 'main', side: 'right' };

async function send(text: string, ctx: Ctx = home) {
  const plan = await planMessage(text, ctx, db, db.env);
  if (plan.ok) db.apply(plan.ops);
  return plan;
}
const folder = (name: string) => db.folders_.find((f) => f.name === name)!;
const note = (title: string) => db.notes_.find((n) => n.title === title)!;
const bubbles = (noteId: string) => {
  const v = db.versions_.find((v) => v.note_id === noteId && v.is_current)!;
  return db.entries_.filter((e) => e.version_id === v.id);
};
const central = (folderId: string) => db.notes_.find((n) => n.folder_id === folderId && n.is_central)!;

beforeEach(() => {
  db = MemDb.withMain();
});

describe('creating', () => {
  it('#name makes a top-level folder with central note and v1', async () => {
    const p = await send('#ideas');
    expect(p.ok).toBe(true);
    expect(p.reply).toBe('Created folder "ideas".');
    const f = folder('ideas');
    expect(f.parent_folder_id).toBeNull();
    expect(central(f.id)).toBeTruthy();
    expect(db.versions_.some((v) => v.note_id === central(f.id).id)).toBe(true);
  });

  it('parent #name nests and puts content in the central note', async () => {
    await send('#work');
    const p = await send('work #q1\nkickoff notes');
    expect(p.reply).toMatch(/inside "work"/);
    expect(folder('q1').parent_folder_id).toBe(folder('work').id);
    expect(bubbles(central(folder('q1').id).id)[0].body).toBe('kickoff notes');
  });

  it('rejects taken names and unknown parents', async () => {
    await send('#work');
    expect((await send('#WORK')).reply).toMatch(/already exists.*Nothing saved/);
    expect((await send('nope #x')).reply).toMatch(/No folder named "nope"/);
    expect((await send('#pin')).ok).toBe(false);
  });

  it('*title creates in main from home, folder *title in that folder', async () => {
    await send('#work');
    expect((await send('*todo')).reply).toBe('Created note "todo" in "main".');
    expect(note('todo').folder_id).toBe('main');
    const p = await send('work *plan\nstep one');
    expect(p.reply).toMatch(/Created note "plan" in "work" and added your message/);
    expect(bubbles(note('plan').id)[0].body).toBe('step one');
  });

  it('note titles cannot equal folder names; same title in one folder is rejected with a hint', async () => {
    await send('#work');
    expect((await send('*work')).reply).toMatch(/folder name/);
    await send('*todo');
    expect((await send('*Todo')).reply).toMatch(/already exists.*Send "main Todo"/);
  });

  it('*title inside a folder chat uses that folder', async () => {
    await send('#work');
    const ctx: Ctx = { mode: 'folder', folderId: folder('work').id, side: 'right' };
    await send('*plan', ctx);
    expect(note('plan').folder_id).toBe(folder('work').id);
  });
});

describe('plain name lookup (home)', () => {
  beforeEach(async () => {
    await send('#work');
    await send('#home');
    await send('work *plan');
    await send('home *list');
    await send('home *plan');
  });

  it('(1) exact folder: switch and add to central', async () => {
    const p = await send('work\nhello');
    expect(p.navigate).toBe(true);
    expect(p.open).toEqual({ folderId: folder('work').id, noteId: undefined });
    expect(bubbles(central(folder('work').id).id).map((e) => e.body)).toEqual(['hello']);
    const q = await send('work');
    expect(q.reply).toBe('Switched to "work".');
    expect(q.ops).toHaveLength(0);
  });

  it('(2) folder then title', async () => {
    const p = await send('home plan\nbuy paint');
    expect(p.reply).toBe('Added your message to "plan" in "home".');
    const homePlan = db.notes_.find((n) => n.title === 'plan' && n.folder_id === folder('home').id)!;
    expect(bubbles(homePlan.id)[0].body).toBe('buy paint');
  });

  it('(3) a single note title', async () => {
    const p = await send('LIST\nmilk');
    expect(p.ok).toBe(true);
    expect(bubbles(note('list').id)[0].body).toBe('milk');
  });

  it('(3) a single note title with no content opens it', async () => {
    const p = await send('list');
    expect(p.navigate).toBe(true);
    expect(p.open?.noteId).toBe(note('list').id);
  });

  it('(4) title in several folders: ask, save nothing', async () => {
    const p = await send('plan\nx');
    expect(p.ok).toBe(false);
    expect(p.reply).toMatch(/several folders \(work, home\).*Resend as "folder plan"/);
    expect(p.ops).toHaveLength(0);
  });

  it('(5) not a name: the whole message goes into main and main opens', async () => {
    const p = await send('remember to call mom\nafter work');
    expect(p).toMatchObject({ ok: true, navigate: true, open: { folderId: 'main' } });
    expect(p.reply).toBe('Added your message to "main" (central).');
    expect(bubbles('main-c').map((e) => e.body)).toEqual(['remember to call mom\nafter work']);
  });

  it('(5) with another folder set as home, it goes there instead', async () => {
    const p = await send('hello there', { ...home, folderId: folder('work').id });
    expect(p.open).toEqual({ folderId: folder('work').id });
    expect(bubbles(central(folder('work').id).id).map((e) => e.body)).toEqual(['hello there']);
    expect(bubbles('main-c')).toHaveLength(0);
  });

  it('(5) a list typed at home lands in main, line 1 is its name', async () => {
    await send('Weekend\n- hike\n- laundry');
    const list = bubbles('main-c')[0];
    expect(list).toMatchObject({ type: 'checklist', body: 'Weekend' });
  });

  it('a matched name with a broken list is rejected, not sent to main', async () => {
    const p = await send('work\n- no name');
    expect(p.ok).toBe(false);
    expect(bubbles('main-c')).toHaveLength(0);
  });

  it('plain lines never create folders or notes', async () => {
    const before = [db.folders_.length, db.notes_.length];
    await send('brand new thing\ntext');
    expect([db.folders_.length, db.notes_.length]).toEqual(before);
  });
});

describe('content inside notes', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    await send('#work');
    await send('work *plan');
    ctx = { mode: 'note', folderId: folder('work').id, noteId: note('plan').id, side: 'left' };
  });

  it('one message = one bubble, on the chosen side', async () => {
    await send('line one\nline two', ctx);
    const b = bubbles(note('plan').id);
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ body: 'line one\nline two', side: 'left', type: 'text' });
  });

  it('a new list, then more items by sending its name again', async () => {
    await send('Groceries\n- milk\n- eggs', ctx);
    const p = await send('groceries\n- bread', ctx);
    expect(p.reply).toMatch(/Added 1 item to list "Groceries"/);
    const b = bubbles(note('plan').id);
    expect(b).toHaveLength(1);
    expect(db.items_.filter((i) => i.entry_id === b[0].id).map((i) => [i.text, i.position])).toEqual([
      ['milk', 0], ['eggs', 1], ['bread', 2],
    ]);
  });

  it('"X *Y" inside a note is text unless X is a folder', async () => {
    await send('I love *stars', ctx);
    expect(bubbles(note('plan').id)[0].body).toBe('I love *stars');
    const p = await send('work *ideas', ctx);
    expect(p.reply).toMatch(/Created note "ideas" in "work"/);
  });

  it('+text merges into the selected bubble, or the latest one', async () => {
    await send('first', ctx);
    await send('second', ctx);
    const [first] = bubbles(note('plan').id);
    await send('+ and more', ctx);
    expect(bubbles(note('plan').id)[1].body).toBe('second\nand more');
    await send('+ picked', { ...ctx, mergeTargetId: first.id });
    expect(bubbles(note('plan').id)[0]).toMatchObject({ body: 'first\npicked' });
    expect(bubbles(note('plan').id)[0].edited_at).not.toBeNull();
  });

  it('+text into a checklist adds items', async () => {
    await send('Todo\n- a', ctx);
    await send('+b\nc', ctx);
    expect(db.items_.map((i) => i.text)).toEqual(['a', 'b', 'c']);
  });

  it('+ "- item" lines with no list name go into the picked list', async () => {
    await send('Groceries\n- milk', ctx);
    await send('a text bubble after it', ctx);
    const list = bubbles(note('plan').id).find((e) => e.type === 'checklist')!;
    const p = await send('+- eggs\n- bread', { ...ctx, mergeTargetId: list.id });
    expect(p.reply).toMatch(/Merged 2 items into list "Groceries"/);
    await send('+groceries\n- jam', { ...ctx, mergeTargetId: list.id }); // repeated name is skipped
    expect(db.items_.map((i) => i.text)).toEqual(['milk', 'eggs', 'bread', 'jam']);
    expect(bubbles(note('plan').id)).toHaveLength(2);
  });

  it('folder chat content goes to the central note', async () => {
    await send('hello', { mode: 'folder', folderId: folder('work').id, side: 'right' });
    expect(bubbles(central(folder('work').id).id)[0].body).toBe('hello');
  });
});

describe('pin, unpin and undo are handled by the app', () => {
  it('returns effects, no row changes', async () => {
    expect(await send('pin taxes 2026')).toMatchObject({ ok: true, ops: [], effect: { pin: 'taxes 2026' } });
    expect(await send('unpin taxes')).toMatchObject({ ok: true, effect: { unpin: 'taxes' } });
    expect(await send('undo')).toMatchObject({ ok: true, effect: { undo: true } });
  });
});

describe('versions (stage 4)', () => {
  const versionsOf = (noteId: string) => db.versions_.filter((v) => v.note_id === noteId).sort((a, b) => a.version_number - b.version_number);

  it('~title starts a new, empty current version; the old one stays', async () => {
    await send('#work');
    await send('work *plan\nfirst idea');
    const p = await send('~plan');
    expect(p.ok).toBe(true);
    expect(p.reply).toBe('Started v2 of "plan" in "work". It\'s empty.');
    const vs = versionsOf(note('plan').id);
    expect(vs.map((v) => [v.version_number, v.is_current])).toEqual([[1, false], [2, true]]);
    expect(bubbles(note('plan').id)).toEqual([]);
    expect(db.entries_.filter((e) => e.version_id === vs[0].id).map((e) => e.body)).toEqual(['first idea']);
    // later messages go to the new version
    await send('plan\nsecond try');
    expect(bubbles(note('plan').id).map((e) => e.body)).toEqual(['second try']);
  });

  it('the old current flag is cleared before the new version is added (only one may be current)', async () => {
    await send('*plan');
    const p = await send('~plan\nfresh start');
    expect(p.ops.map((o) => `${o.t}:${o.op}`).slice(0, 3)).toEqual(['note_versions:update', 'note_versions:insert', 'entries:insert']);
    expect(p.reply).toContain('Started v2 of "plan" in "main" and');
  });

  it('folder ~title picks the folder; a title in several folders asks', async () => {
    await send('#a');
    await send('#b');
    await send('a *plan');
    await send('b *plan');
    expect((await send('~plan')).reply).toContain('is in several folders');
    expect((await send('b ~plan')).ok).toBe(true);
    expect(versionsOf(db.notes_.find((n) => n.title === 'plan' && n.folder_id === folder('b').id)!.id)).toHaveLength(2);
    expect((await send('c ~plan')).reply).toBe('No folder named "c". Nothing saved.');
    expect((await send('~nope')).reply).toBe('No note named "nope". Nothing saved.');
  });

  it('inside a folder, ~title prefers that folder; inside a note, ~ alone versions the open note', async () => {
    await send('#a');
    await send('#b');
    await send('a *plan');
    await send('b *plan');
    const inB: Ctx = { mode: 'folder', folderId: folder('b').id, side: 'right' };
    expect((await send('~plan', inB)).ok).toBe(true);
    const planB = db.notes_.find((n) => n.title === 'plan' && n.folder_id === folder('b').id)!;
    const inNote: Ctx = { mode: 'note', folderId: folder('b').id, noteId: planB.id, side: 'right' };
    expect((await send('~', inNote)).reply).toBe('Started v3 of "plan" in "b". It\'s empty.');
    expect((await send('~', inB)).ok).toBe(false);
  });

  it('bubbles go to the version on screen, not always the current one', async () => {
    await send('*plan\nold');
    await send('~plan\nnew');
    const [v1] = versionsOf(note('plan').id);
    const ctx: Ctx = { mode: 'note', folderId: 'main', noteId: note('plan').id, versionId: v1.id, side: 'right' };
    await send('added to v1', ctx);
    await send('+ merged', ctx);
    expect(db.entries_.filter((e) => e.version_id === v1.id).map((e) => e.body)).toEqual(['old', 'added to v1\nmerged']);
    expect(bubbles(note('plan').id).map((e) => e.body)).toEqual(['new']);
  });

  it('central notes have no title, so they cannot be versioned by name', async () => {
    const inMain: Ctx = { mode: 'note', folderId: 'main', noteId: central('main').id, side: 'right' };
    expect((await send('~', inMain)).ok).toBe(false);
  });
});

describe('photos and videos (stage 2)', () => {
  const photo = (id: string, type: 'image' | 'video' = 'image') => ({ id, type, mime: type === 'image' ? 'image/jpeg' : 'video/mp4', original_name: type === 'image' ? 'original.jpg' : 'original.mp4', size_bytes: 1234 });
  const send2 = async (text: string, media: ReturnType<typeof photo>[], ctx: Ctx = home) => {
    const plan = await planMessage(text, ctx, db, db.env, media);
    if (plan.ok) db.apply(plan.ops);
    return plan;
  };
  beforeEach(async () => {
    await send('#work');
    await send('work *plan');
  });

  it('one message with photos = one media bubble, text is the caption', async () => {
    const ctx: Ctx = { mode: 'note', folderId: folder('work').id, noteId: note('plan').id, side: 'right' };
    const p = await send2('beach day', [photo('p1'), photo('p2'), photo('v1', 'video')], ctx);
    expect(p.reply).toBe('Added 2 photos and a video with your caption to "plan" in "work".');
    const b = bubbles(note('plan').id);
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ type: 'media', body: 'beach day' });
    expect(p.ops.filter((o) => o.t === 'media').map((o) => (o as any).row)).toMatchObject([
      { id: 'p1', entry_id: b[0].id, position: 0, status: 'pending', uploader_id: 'user' },
      { id: 'p2', position: 1 },
      { id: 'v1', type: 'video', position: 2 },
    ]);
  });

  it('photos alone at home go to the home folder and open it', async () => {
    const p = await send2('', [photo('p3')]);
    expect(p).toMatchObject({ ok: true, navigate: true, open: { folderId: 'main' } });
    expect(bubbles('main-c')[0]).toMatchObject({ type: 'media', body: '' });
  });

  it('a name on line 1 sends the photo there, the rest is the caption', async () => {
    const p = await send2('work plan\nnew sketch', [photo('p4')]);
    expect(p.ok).toBe(true);
    expect(bubbles(note('plan').id)[0]).toMatchObject({ type: 'media', body: 'new sketch' });
  });

  it('*title with photos makes the note with them', async () => {
    await send2('work *trip\nday one', [photo('p5')]);
    expect(bubbles(note('trip').id)[0]).toMatchObject({ type: 'media', body: 'day one' });
  });

  it('lists and merges cannot carry photos', async () => {
    const ctx: Ctx = { mode: 'note', folderId: folder('work').id, noteId: note('plan').id, side: 'right' };
    expect((await send2('Groceries\n- milk', [photo('p6')], ctx)).ok).toBe(false);
    expect((await send2('+more', [photo('p7')], ctx)).ok).toBe(false);
  });
});
