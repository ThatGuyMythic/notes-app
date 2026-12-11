# Transcripts keep going while you use Kitt, and carry on after Kitt is closed and reopened.
import sys, time
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
FX = '/home/claude/notes-app/tools/local-stack/fixtures/'
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:200]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'bg{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'bg{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    cdp = ctx.new_cdp_session(page) if phone else None
    def hold(loc):
        loc.scroll_into_view_if_needed(); bb = loc.bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + min(bb['height'] / 2, 120)
        if phone:
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]}); page.wait_for_timeout(700)
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        else: page.mouse.click(x, y, button='right')
        page.wait_for_timeout(500)
    def go(tab):
        page.evaluate("document.activeElement && document.activeElement.blur()")
        if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text=tab).click()
        else: page.locator('.sidebar button', has_text=tab).first.click()
        page.wait_for_timeout(700)
    page.locator('input[type=file]').first.set_input_files([FX + 'scroll2.mp4']); page.locator('.composer textarea').press('Enter'); page.wait_for_timeout(2500)
    page.wait_for_selector('.media-tile', timeout=30000)
    # 1. close the sheet and keep using Kitt
    hold(page.locator('.media-tile').last); page.get_by_role('button', name='Make a transcript').click(); page.wait_for_timeout(2500)
    page.get_by_role('button', name='Keep reading in the background').click(); page.wait_for_timeout(800)
    print('pill while reading:', page.locator('.transcript-pill').inner_text().replace(chr(10), ' '))
    go('Folders'); page.wait_for_timeout(1000)
    print('still showing on Folders:', page.locator('.transcript-pill').count())
    page.screenshot(path=f'/tmp/tbg_pill_{SIZE}.png')
    page.wait_for_selector('.transcript-pill.done', timeout=240000)
    print('pill when finished:', page.locator('.transcript-pill').inner_text().replace(chr(10), ' '))
    page.locator('.transcript-pill').click(); page.wait_for_selector('.transcript-list')
    first = page.locator('.transcript-row').count(); print('messages:', first)
    page.get_by_role('button', name='Throw away').click(); page.wait_for_timeout(300); page.locator('.sheet button.danger, .sheet button.primary').last.click(); page.wait_for_timeout(500)
    print('pill gone after throwing away:', page.locator('.transcript-pill').count() == 0)
    # 2. Kitt is closed half-way through, then opened again
    go('Chat'); page.wait_for_timeout(800)
    hold(page.locator('.media-tile').last); page.get_by_role('button', name='Make a transcript').click()
    page.wait_for_function("(() => { const j = JSON.parse(localStorage.getItem('kitt-transcript-job') || 'null'); return j && j.done > 0.45; })()", timeout=180000)
    got = page.evaluate("JSON.parse(localStorage.getItem('kitt-transcript-job')).messages.length")
    page.reload(); page.wait_for_timeout(3000)
    print('after reopening (saved', got, 'messages):', page.locator('.transcript-pill').inner_text().replace(chr(10), ' '))
    page.locator('.transcript-pill').click(); page.wait_for_timeout(500)
    page.get_by_role('button', name='Carry on').click()
    page.wait_for_selector('.transcript-list', timeout=240000)
    rows = [page.locator('.transcript-row').nth(i).inner_text() for i in range(page.locator('.transcript-row').count())]
    texts = [r.split('\n')[0] for r in rows]
    print('messages after carrying on:', len(texts), '| repeats:', len(texts) - len(set(texts)))
    page.screenshot(path=f'/tmp/tbg_done_{SIZE}.png')
    print('errors:', errs)
