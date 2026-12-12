# Transcripts: send a texting screenshot (light and dark), a photo of a page and a screen
# recording; hold it → Make a transcript; check who's on which side; make a note from it.
import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1]; phone = SIZE == 'phone'
ONLY = [a for a in sys.argv[2:] if a != 'offline'] or ['chat_light.png', 'chat_dark.png', 'page.jpg', 'scroll.mp4']
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
FX = '/home/claude/notes-app/tools/local-stack/fixtures/'
import os
if os.environ.get('FX'): FX = os.environ['FX']
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:200]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'tr{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'tr{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    cdp = ctx.new_cdp_session(page) if phone else None
    def hold(loc):
        loc.scroll_into_view_if_needed(); bb = loc.bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + min(bb['height'] / 2, 120)
        if phone:
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]}); page.wait_for_timeout(700)
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        else:
            page.mouse.click(x, y, button='right')
        page.wait_for_timeout(500)
    for name in ONLY:
        n0 = page.locator('.media-tile').count()
        page.locator('input[type=file]').first.set_input_files([FX + name])
        page.locator('.composer textarea').press('Enter'); page.wait_for_timeout(1500)
        page.wait_for_function(f"document.querySelectorAll('.media-tile').length > {n0}", timeout=30000)
        tile = page.locator('.media-tile').last
        hold(tile)
        page.get_by_role('button', name='Make a transcript').click()
        t = time.time()
        page.wait_for_selector('.transcript-list, .sheet .hint:has-text("No text")', timeout=240000)
        rows = page.locator('.transcript-row')
        got = [(rows.nth(i).get_attribute('class').split()[-1], rows.nth(i).locator('.transcript-bubble, .transcript-date').first.inner_text()) for i in range(rows.count())]
        print(f'== {name}: {round(time.time()-t,1)}s | {page.locator(".sheet .hint").first.inner_text()[:70]}')
        for side, text in got: print(f'   {side:5} {text}')
        page.screenshot(path=f'/tmp/transcript_{name.split(".")[0]}_{SIZE}.png')
        if name == 'chat_light.png':
            with page.expect_download() as dl: page.get_by_role('button', name='Download .txt').click()
            d = dl.value; path = d.path(); body = open(path, encoding='utf-8').read()
            print('   download:', d.suggested_filename, '|', body.splitlines()[:6], '| lines:', len(body.splitlines()))
            page.get_by_role('button', name='Make a note').click(); page.wait_for_timeout(400)
            f = page.locator('.sheet input').last; print('   suggested name:', f.input_value()); f.press('Enter'); page.wait_for_timeout(2500)
            print('   opened:', page.locator('header h1').first.inner_text(), '| bubbles:', [(('right' if 'right' in (c or '') else 'left')) for c in page.locator('.bubble-row').evaluate_all('els => els.map(e => e.className)')])
            print('   server:', psql(f"select string_agg(e.side || ':' || left(e.body, 18), ' | ' order by e.created_at) from public.entries e join public.note_versions v on v.id=e.version_id join public.notes n on n.id=v.note_id where n.title like 'Chat with%' and e.author_id = (select id from public.profiles where username='tr{s}')"))
            page.screenshot(path=f'/tmp/transcript_note_{SIZE}.png')
            # the note itself can be downloaded as text too
            page.get_by_role('button', name='Note options').click(); page.wait_for_timeout(400)
            with page.expect_download() as dl: page.get_by_role('button', name='Download .txt').click()
            body = open(dl.value.path(), encoding='utf-8').read()
            print('   note download:', dl.value.suggested_filename, '|', body.splitlines()[:6])
            page.evaluate("document.activeElement && document.activeElement.blur()")
            page.locator('.composer-tools button', has_text='Home').first.click(); page.wait_for_timeout(800)
        else:
            page.keyboard.press('Escape'); page.wait_for_timeout(500)
    if 'offline' in sys.argv[2:] or not sys.argv[2:]:
        # after the first time, the reader works with no connection
        page.reload(); page.wait_for_timeout(3000); ctx.set_offline(True); page.wait_for_timeout(500)
        n0 = page.locator('.media-tile').count()
        page.locator('input[type=file]').first.set_input_files([FX + 'page.jpg']); page.locator('.composer textarea').press('Enter'); page.wait_for_timeout(2000)
        page.wait_for_function(f"document.querySelectorAll('.media-tile').length > {n0}", timeout=30000)
        hold(page.locator('.media-tile').last); page.get_by_role('button', name='Make a transcript').click()
        try: page.wait_for_selector('.transcript-list, .sheet .hint:has-text("No text")', timeout=60000)
        except Exception: print('offline sheet says:', page.locator('.sheet').inner_text()[:300].replace(chr(10), ' | ')); page.screenshot(path='/tmp/tr_off.png')
        print('offline transcript lines:', page.locator('.transcript-row').count())
        ctx.set_offline(False)
    print('errors:', errs)
