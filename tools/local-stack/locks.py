# Locked notes and folders: set a PIN, lock a note, the server only ever sees sealed text,
# lock now -> locked panel, wrong PIN, right PIN, a second device, take the lock off, a locked
# folder (new notes in it lock themselves), search skips locked text.
import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
errs = []

def signup(ctx, who):
    page = ctx.new_page()
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{who}{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'{who}{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    return page

def signin(ctx, who):
    page = ctx.new_page()
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_placeholder('Email').fill(f'{who}{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(2500)
    return page

def go(page, tab):
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if SIZE == 'phone':
        page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text=tab).click()
    else:
        page.locator('.sidebar button', has_text=tab).first.click()
    page.wait_for_timeout(700)

def send(page, t):
    box = page.locator('.composer textarea'); box.fill(t); box.press('Enter'); page.wait_for_timeout(900)

def sync(page):
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(2500)

def menu(page, label):
    page.locator('.sheet .action', has_text=label).first.click(); page.wait_for_timeout(500)

def pin(page, *values, button):
    fields = page.locator('.sheet .pin-field')
    for i, v in enumerate(values): fields.nth(i).fill(v)
    page.locator('.sheet button.primary', has_text=button).click(); page.wait_for_timeout(2500)

ME = lambda: f"(select id from public.profiles where username = 'amy{s}')"
MINE = lambda: f"(select n.id from public.notes n where n.author_id = {ME()})"
MYENTRIES = lambda: f"(select e.id from public.entries e join public.note_versions v on v.id = e.version_id where v.note_id in {MINE()})"
def bubbles(page): return [t.strip() for t in page.locator('.thread .bubble .text').all_inner_texts()]
def sealed(note_title):
    return psql(f"select string_agg(left(e.body, 6), ',') from public.entries e join public.note_versions v on v.id = e.version_id join public.notes n on n.id = v.note_id where n.title = '{note_title}' and n.author_id = (select id from public.profiles where username = 'amy{s}')")

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport=VP)
    A = signup(ctx, 'amy')
    send(A, '#diary')
    send(A, 'diary *day one\nmet the dentist at 4')
    send(A, 'diary day one\nfeeling great')
    sync(A)
    # open the note, lock it from its menu
    send(A, 'diary day one'); A.wait_for_timeout(800)
    A.screenshot(path=f'/tmp/locks_dbg_{SIZE}.png')
    A.get_by_role('button', name='Note options').click(); A.wait_for_timeout(300)
    menu(A, 'Lock')
    print('sheet:', A.locator('.sheet h3, .sheet .sheet-title').first.inner_text() if A.locator('.sheet h3, .sheet .sheet-title').count() else A.locator('.sheet').inner_text()[:40])
    pin(A, '2580', '2580', button='Set PIN')
    code = A.locator('.recovery-code').inner_text()
    print('recovery code shown:', len(code) == 29)
    A.screenshot(path=f'/tmp/locks_code_{SIZE}.png')
    A.locator('.sheet label.check input').check(); A.locator('.sheet button.primary', has_text='Done').click(); A.wait_for_timeout(2500)
    sync(A)
    print('server text sealed:', sealed('day one'), '| locked:', psql(f"select locked from public.notes where title='day one' and author_id = {ME()}"))
    print('server never saw the text:', psql(f"select count(*) from public.entries where body like '%dentist%' and id in {MYENTRIES()}") == '0' and psql(f"select count(*) from public.entry_edits where body like '%dentist%' and entry_id in {MYENTRIES()}") == '0')
    print('unlocked, the note reads:', bubbles(A))
    A.screenshot(path=f'/tmp/locks_open_{SIZE}.png')
    # search doesn't find it
    # lock now (Settings)
    go(A, 'Settings'); A.get_by_role('button', name='Lock now').click(); A.wait_for_timeout(500)
    send_home = None
    go(A, 'Chat'); send(A, 'diary day one'); A.wait_for_timeout(800)
    print('locked panel:', A.locator('.locked-panel').inner_text().replace('\n', ' | '), '| bubbles shown:', len(bubbles(A)))
    A.screenshot(path=f'/tmp/locks_shut_{SIZE}.png')
    # a wrong PIN, then the right one
    A.locator('.locked-panel button', has_text='Unlock').click(); A.wait_for_timeout(1200)
    pin(A, '1111', button='Unlock')
    print('wrong PIN:', A.locator('.sheet .hint').inner_text())
    pin(A, '2580', button='Unlock')
    print('after the right PIN:', bubbles(A))
    # writing into it while unlocked: stored sealed
    send(A, 'and a third thing'); sync(A)
    print('new message sealed on server:', psql(f"select count(*) from public.entries where body like '%third%' and id in {MYENTRIES()}") == '0', sealed('day one').count('kitt1:'))
    # a second device: locked until the PIN
    B = signin(b.new_context(viewport=VP), 'amy')
    send(B, 'diary day one'); B.wait_for_timeout(1000)
    print('second device, locked:', B.locator('.locked-panel').count() == 1)
    B.locator('.locked-panel button', has_text='Unlock').click(); B.wait_for_timeout(1200)
    pin(B, '2580', button='Unlock')
    print('second device after PIN:', bubbles(B))
    # a photo in the locked note: its files are stored encrypted, and it shows while unlocked
    A.locator('input[type=file]').set_input_files(['/tmp/stack/fixtures/beach.jpg']); A.wait_for_timeout(400)
    box = A.locator('.composer textarea'); box.fill('beach day'); box.press('Enter')
    mid = ''
    for i in range(60):
        r = psql(f"select id||'|'||status||'|'||sealed||'|'||coalesce(placeholder,'none') from public.media where uploader_id = {ME()}")
        if r and r.split('|')[1] == 'ready': mid = r.split('|')[0]; break
        time.sleep(1)
    print('photo row:', r.split('|')[1:] if r else None)
    import os, glob
    stored = [f for f in glob.glob(f'/tmp/stack/s3data/**/{mid}/**', recursive=True) if os.path.isfile(f) and 'metadata' not in f]
    heads = sorted({open(f, 'rb').read(4).hex() for f in stored})
    print('stored files:', len(stored), '| any readable jpeg/webp/avif:', any(h.startswith('ffd8') or h == '52494646' for h in heads) or any(b'ftyp' in open(f,'rb').read(12) for f in stored))
    A.wait_for_timeout(2000)
    img = A.locator('.media-tile img').last
    print('shows on this device:', img.count() > 0 and A.evaluate("(el) => el.naturalWidth > 0", img.element_handle()))
    send(B, 'diary day one'); B.wait_for_timeout(3500)
    bimg = B.locator('.media-tile img').last
    print('shows on the second device:', bimg.count() > 0 and B.evaluate("(el) => el.naturalWidth > 0", bimg.element_handle()))
    B.screenshot(path=f'/tmp/locks_photo_{SIZE}.png')
    # take the lock off
    A.get_by_role('button', name='Note options').click(); A.wait_for_timeout(300)
    menu(A, 'Take the lock off')
    A.locator('.sheet button.primary, .sheet button.danger', has_text='Take the lock off').last.click(); A.wait_for_timeout(2500); sync(A)
    print('unlocked on server:', psql(f"select locked from public.notes where title='day one' and author_id = {ME()}"), psql(f"select count(*) from public.entries where body like '%dentist%' and id in {MYENTRIES()}"))
    # lock the whole folder; a new note in it is locked too
    go(A, 'Folders'); A.locator('.folder-tile', has_text='diary').click(); A.wait_for_timeout(800)
    A.get_by_role('button', name='Folder options').click(); A.wait_for_timeout(300)
    menu(A, 'Lock'); A.wait_for_timeout(2500); sync(A)
    print('folder locked:', psql(f"select locked from public.folders where name='diary' and owner_id = {ME()}"), '| notes locked:', psql(f"select string_agg(n.locked::text, ',') from public.notes n join public.folders f on f.id = n.folder_id where f.name='diary' and f.owner_id = {ME()}"))
    go(A, 'Chat'); send(A, 'diary *day two\nnew secret'); sync(A)
    print('new note in locked folder:', psql(f"select locked from public.notes where title='day two' and author_id = {ME()}"), '| sealed:', sealed('day two'))
    go(A, 'Folders'); A.wait_for_timeout(500)
    print('tile shows lock:', '🔒' in A.locator('.folder-tile', has_text='diary').inner_text())
    A.screenshot(path=f'/tmp/locks_folders_{SIZE}.png')
    # search can't see inside
    go(A, 'Chat'); A.get_by_placeholder('Search notes').first.fill('secret'); A.wait_for_timeout(1500)
    print('search for "secret":', A.locator('.screen').last.inner_text().replace(chr(10), ' ')[:160])
    A.screenshot(path=f'/tmp/locks_search_{SIZE}.png')
    print('errors:', errs)
    b.close()
