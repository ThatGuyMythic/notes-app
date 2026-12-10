# Stage 7 checks: friends, sharing a folder, author-side bubbles, permissions,
# edit locks, leaving with a copy (including a photo). Two people, two browsers.
import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7

def signup(b, who):
    ctx = b.new_context(viewport=VP); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{who}{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'{who}{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    return page, errs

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
    # visibility change kicks a sync
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(2500)

with sync_playwright() as p:
    b = p.chromium.launch()
    A, ea = signup(b, 'amy'); B, eb = signup(b, 'bea')
    # A adds B
    go(A, 'Friends'); A.get_by_placeholder('Add a friend by username').fill(f'bea{s}'); A.locator('.add-friend button').click(); A.wait_for_timeout(1200)
    print('A toast:', A.locator('.toast').last.inner_text() if A.locator('.toast').count() else None, '| sent rows:', A.locator('.friends .row').count())
    go(B, 'Friends'); B.wait_for_timeout(800)
    print('B sees request:', B.locator('.card-row', has_text=f'amy{s}').count())
    B.locator('.card-row', has_text=f'amy{s}').get_by_role('button', name='Accept').click(); B.wait_for_timeout(1000)
    print('B friends:', [t.replace('\n', ' ') for t in B.locator('.friends section .row').all_inner_texts()])
    B.screenshot(path=f'/tmp/s7_friends_{SIZE}.png')
    # A makes a folder with a note and a photo, then shares it
    go(A, 'Chat'); send(A, '#trip'); send(A, 'trip *plan\nbook flights')
    A.locator('input[type=file]').first.set_input_files(['/home/claude/notes-app/tools/local-stack/fixtures/beach.jpg']); A.locator('.composer textarea').fill('trip plan'); A.locator('.composer textarea').press('Enter')
    for i in range(60):
        if psql(f"select status from public.media m join public.profiles p on p.id=m.uploader_id where p.username='amy{s}'") == 'ready': break
        time.sleep(1)
    print('A photo:', psql(f"select status from public.media m join public.profiles p on p.id=m.uploader_id where p.username='amy{s}'"))
    go(A, 'Folders')
    A.locator('.folder-tile', has_text='trip').first.click(button='right'); A.wait_for_timeout(400)
    A.locator('.sheet button', has_text='Share…').click(); A.wait_for_timeout(1200)
    A.locator('.check-row', has_text=f'bea{s}').click(); A.locator('.sheet button.primary', has_text='Invite').click(); A.wait_for_timeout(1000)
    print('server invites:', psql(f"select count(*) from public.folder_invites"))
    go(B, 'Friends'); B.wait_for_timeout(500)
    B.locator('.card-row', has_text='trip').get_by_role('button', name='Join').click(); B.wait_for_timeout(1500)
    sync(B); go(B, 'Folders'); B.wait_for_timeout(800)
    print('B folders:', [t.split('\n')[0] for t in B.locator('.row .row-title').all_inner_texts()], '| shared badges:', B.locator('.avatar-badge').count())
    B.screenshot(path=f'/tmp/s7_bfolders_{SIZE}.png')
    # B posts into the shared note; A sees it on the left with B's name
    B.locator('.folder-tile', has_text='trip').first.click(); B.wait_for_timeout(800)
    B.locator('.sticky', has_text='plan').first.click(); B.wait_for_timeout(800)
    print('B sees bubble from A:', B.locator('.bubble-row.left', has_text='book flights').count(), '| author label:', B.locator('.bubble-author').all_inner_texts(), '| flip hidden:', B.locator('.icon-btn.flip').count() == 0)
    send(B, 'pack sunscreen'); B.wait_for_timeout(1500)
    print('server B entry:', psql(f"select body from public.entries where body='pack sunscreen'"))
    sync(A); go(A, 'Folders'); A.locator('.folder-tile', has_text='trip').first.click(); A.wait_for_timeout(600); A.locator('.sticky', has_text='plan').first.click(); A.wait_for_timeout(800)
    print('A sees B on left:', A.locator('.bubble-row.left', has_text='pack sunscreen').count(), '| A own on right:', A.locator('.bubble-row.right', has_text='book flights').count(), '| labels:', A.locator('.bubble-author').all_inner_texts())
    A.screenshot(path=f'/tmp/s7_achat_{SIZE}.png')
    # edit lock: A starts editing; B is told
    A.locator('.bubble', has_text='book flights').click(button='right'); A.wait_for_timeout(300); A.locator('.sheet button', has_text='Edit').click(); A.wait_for_timeout(1200)
    B.locator('.bubble', has_text='book flights').click(button='right'); B.wait_for_timeout(300); B.locator('.sheet button', has_text='Edit').click(); B.wait_for_timeout(1200)
    print('B lock toast:', B.locator('.toast').last.inner_text() if B.locator('.toast').count() else None, '| B editing:', B.locator('.bubble.editing').count())
    A.locator('.bubble.editing textarea').fill('book flights + hotel'); A.locator('.bubble.editing button.primary').click(); A.wait_for_timeout(1500)
    print('server edit:', psql("select body from public.entries where body like 'book flights%'"), '| locks left:', psql('select count(*) from public.edit_locks'))
    # history: B edits A's bubble; A sees every version
    sync(B)
    B.locator('.bubble', has_text='book flights + hotel').click(button='right'); B.wait_for_timeout(300); B.locator('.sheet button', has_text='Edit').first.click(); B.wait_for_timeout(1000)
    B.locator('.bubble.editing textarea').fill('book flights + hotel + car'); B.locator('.bubble.editing button.primary').click(); B.wait_for_timeout(1500)
    print('one bubble only:', psql(f"select count(*) from public.entries e join public.profiles p on p.id=e.author_id where p.username='amy{s}' and body like 'book flights%'"), '| history rows:', psql(f"select count(*) from public.entry_edits x join public.entries e on e.id=x.entry_id join public.profiles p on p.id=e.author_id where p.username='amy{s}'"))
    sync(A); A.wait_for_timeout(500)
    A.locator('.bubble', has_text='book flights + hotel + car').click(button='right'); A.wait_for_timeout(300); A.locator('.sheet button', has_text='See edits').click(); A.wait_for_timeout(800)
    print('A sees versions:', [t.replace('\n', ' | ') for t in A.locator('.edit-version').all_inner_texts()])
    A.screenshot(path=f'/tmp/s7_edits_{SIZE}.png')
    # restore the original, then put the newest back so the rest of the test is unchanged
    A.locator('.edit-version', has_text='original').click(); A.wait_for_timeout(300); A.locator('.sheet button', has_text='Restore').click(); A.wait_for_timeout(1500)
    print('restored:', psql(f"select body from public.entries e join public.profiles p on p.id=e.author_id where p.username='amy{s}' and body like 'book flights%'"))
    A.locator('.bubble', has_text='book flights').first.click(button='right'); A.wait_for_timeout(300); A.locator('.sheet button', has_text='See edits').click(); A.wait_for_timeout(600)
    A.locator('.edit-version', has_text='book flights + hotel + car').first.click(); A.wait_for_timeout(300); A.locator('.sheet button', has_text='Restore').click(); A.wait_for_timeout(1500)
    print('restored back:', psql(f"select body from public.entries e join public.profiles p on p.id=e.author_id where p.username='amy{s}' and body like 'book flights%'"), '| history now:', psql(f"select count(*) from public.entry_edits x join public.entries e on e.id=x.entry_id join public.profiles p on p.id=e.author_id where p.username='amy{s}'"))
    sync(B)
    # B deletes A's bubble; A is told who when opening the app
    B.locator('.bubble', has_text='book flights + hotel + car').click(button='right'); B.wait_for_timeout(300); B.locator('.sheet button', has_text='Delete').click(); B.wait_for_timeout(300); B.locator('.sheet button.danger').last.click(); B.wait_for_timeout(2000)
    A.reload(); A.wait_for_selector('.composer textarea'); A.wait_for_timeout(3500)
    print('A told on open:', A.locator('.toast').all_inner_texts())
    # permissions: A turns off B's delete
    go(A, 'Folders'); A.locator('.folder-tile', has_text='trip').first.click(button='right'); A.wait_for_timeout(300)
    A.locator('.sheet button', has_text='People').click(); A.wait_for_timeout(600)
    print('A members sheet:', A.locator('.member').count(), 'people')
    A.locator('.member', has_text=f'bea{s}').locator('label.perm', has_text='Delete').click(); A.wait_for_timeout(1200)
    print('server can_delete:', psql(f"select can_delete from public.folder_members m join public.profiles p on p.id=m.user_id where p.username='bea{s}'"))
    A.screenshot(path=f'/tmp/s7_members_{SIZE}.png')
    A.keyboard.press('Escape'); A.wait_for_timeout(300)
    sync(B)
    B.locator('.bubble', has_text='pack sunscreen').click(button='right'); B.wait_for_timeout(400)
    print('B delete disabled:', B.locator('.sheet button', has_text='Delete').is_disabled(), '| B edit allowed:', not B.locator('.sheet button', has_text='Edit').is_disabled())
    B.keyboard.press('Escape'); B.wait_for_timeout(300)
    # B leaves and keeps a copy
    go(B, 'Folders'); B.locator('.folder-tile', has_text='trip').first.click(button='right'); B.wait_for_timeout(300)
    B.locator('.sheet button', has_text='Leave folder').click(); B.wait_for_timeout(300); B.locator('.sheet button.danger').last.click(); B.wait_for_timeout(2500)
    sync(B); go(B, 'Folders')
    print('B folders after leaving:', [t.split('\n')[0] for t in B.locator('.row .row-title').all_inner_texts()], '| badges:', B.locator('.avatar-badge').count())
    print('server B copy notes:', psql(f"select string_agg(n.title, ',') from public.notes n join public.folders f on f.id=n.folder_id join public.profiles p on p.id=f.owner_id where p.username='bea{s}' and not n.is_central"))
    print('server A members:', psql(f"select count(*) from public.folder_members m join public.folders f on f.id=m.folder_id where f.name='trip' and f.owner_id=(select id from public.profiles where username='amy{s}')"))
    for i in range(40):
        st = psql(f"select status from public.media m join public.profiles p on p.id=m.uploader_id where p.username='bea{s}'")
        if st == 'ready': break
        if i % 10 == 9: sync(B)
        time.sleep(1)
    print('B kept photo:', psql(f"select status || ' copy_of_set=' || (copy_of is not null) from public.media m join public.profiles p on p.id=m.uploader_id where p.username='bea{s}'"))
    B.locator('.folder-tile', has_text='trip').first.click(); B.wait_for_timeout(600); B.locator('.sticky', has_text='plan').first.click(); B.wait_for_timeout(2500)
    print('B copy shows photo:', B.locator('.bubble.media img').count())
    B.screenshot(path=f'/tmp/s7_after_{SIZE}.png')
    print('notifications A:', psql(f"select string_agg(title, ' | ' order by created_at) from public.notifications where user_id=(select id from public.profiles where username='amy{s}')"))
    print('errors:', ea[:3], eb[:3])
    b.close()
