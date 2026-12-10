# Stage 3 checks: undo bar, undo with kept note, "undo" command, pins, export zip, backup section.
import zipfile, io, time
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860}, accept_downloads=True); page=ctx.new_page()
    errs=[]; page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f's3{int(time.time())}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f's3u{int(time.time())%100000}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    box=page.locator('.composer textarea')
    def send(t):
        box.fill(t); box.press('Enter'); page.wait_for_timeout(900)
    send('hello there')
    print('undo bar shown:', page.locator('.undo-bar').count()==1, page.locator('.undo-time').inner_text())
    page.locator('.undo-btn').click(); page.wait_for_timeout(800)
    print('bubble gone:', page.locator('.bubble', has_text='hello there').count()==0, '| reply:', page.locator('.reply').last.inner_text() if page.locator('.reply').count() else None)
    send('#trip')
    send('trip *packing\nsocks')
    send('undo')
    print('undo cmd reply:', page.locator('.reply').last.inner_text())
    send('undo')
    print('second undo reply:', page.locator('.reply').last.inner_text())
    send('#work'); send('work *plan\nfirst idea'); send('work plan\nsecond idea')
    # undo the note-creating message via the log can't be targeted from UI after later sends; check folder chip instead
    # pins: search and pin
    page.evaluate("document.activeElement && document.activeElement.blur()"); page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Chat').click(); page.wait_for_timeout(800)
    page.locator('input[placeholder="Search notes"]').fill('idea'); page.wait_for_timeout(600)
    page.get_by_role('button', name='Pin this search').click(); page.wait_for_timeout(600)
    page.get_by_role('button', name='Clear search').click(); page.wait_for_timeout(600)
    print('chips:', page.locator('.pin-chip').all_inner_texts())
    page.screenshot(path='/tmp/s3_home.png')
    # unpin via hold menu (right click)
    page.locator('.pin-chip').first.click(button='right'); page.wait_for_timeout(400)
    page.get_by_role('button', name='Unpin').click(); page.wait_for_timeout(300)
    page.locator('.sheet button, dialog button', has_text='Unpin').last.click(); page.wait_for_timeout(600)
    print('chips after unpin:', page.locator('.pin-chip').count())
    # export everything from settings
    page.evaluate("document.activeElement && document.activeElement.blur()"); page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Settings').click(); page.wait_for_timeout(1500)
    print('backup section:', page.locator('section', has_text='Backups').inner_text().replace('\n',' | ')[:400])
    page.evaluate("delete window.showSaveFilePicker")
    with page.expect_download() as dl:
        page.get_by_role('button', name='Back up now').click()
    z=zipfile.ZipFile(io.BytesIO(open(dl.value.path(),'rb').read()))
    print('zip:', sorted(z.namelist()))
    [print(n, '=>', z.read(n).decode().replace(chr(10),' ')[:200]) for n in z.namelist() if n.endswith('.md')]
    page.screenshot(path='/tmp/s3_settings.png', full_page=True)
    print('errors:', errs)
    b.close()
