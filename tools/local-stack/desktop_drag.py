import time, subprocess
from playwright.sync_api import sync_playwright
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1280, 'height': 860}); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'dk{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'dk{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    box = page.locator('.composer textarea')
    for t in ['#alpha', '#beta', '#gamma', 'hello desk']:
        box.fill(t); box.press('Enter'); page.wait_for_timeout(1000)
    def hold(loc, ms=600):
        bb = loc.bounding_box(); page.mouse.move(bb['x']+bb['width']/2, bb['y']+bb['height']/2); page.mouse.down(); page.wait_for_timeout(ms); n = page.locator('.sheet').count(); page.mouse.up(); page.wait_for_timeout(400); return n
    # bubble: mouse hold does nothing, right-click opens the menu
    bub = page.locator('.bubble', has_text='hello desk').last
    print('bubble: hold opens menu?', hold(bub) > 0, '| after release:', page.locator('.sheet').count())
    bub.click(button='right'); page.wait_for_timeout(500); print('bubble: right-click menu:', page.locator('.sheet').count() == 1); page.keyboard.press('Escape'); page.wait_for_timeout(300)
    # folders: drag gamma to the front
    page.locator('.sidebar button', has_text='Folders').first.click(); page.wait_for_timeout(1000)
    names = lambda: [t.strip() for t in page.locator('.folder-tile .ft-name').all_inner_texts()]
    print('folders before:', names())
    src = page.locator('.folder-tile', has_text='alpha').first; dst = page.locator('.folder-tile').first
    a = src.bounding_box(); d = dst.bounding_box()
    page.mouse.move(a['x']+a['width']/2, a['y']+a['height']/2); page.mouse.down(); page.wait_for_timeout(350)
    print('  menu opened on hold?', page.locator('.sheet').count() > 0, '| lifted:', page.locator('.folder-tile.lifted').count())
    for i in range(1, 11): page.mouse.move(a['x']+a['width']/2 + (d['x']-a['x'])*i/10, a['y']+a['height']/2); page.wait_for_timeout(30)
    page.mouse.up(); page.wait_for_timeout(1200)
    print('folders after drag:', names(), '| opened a folder by mistake?', page.locator('.mode-switch').count() > 0)
    page.locator('.folder-tile', has_text='beta').first.click(button='right'); page.wait_for_timeout(500)
    print('folder right-click menu:', page.locator('.sheet').count() == 1); page.keyboard.press('Escape'); page.wait_for_timeout(300)
    page.locator('.folder-tile', has_text='beta').first.click(); page.wait_for_timeout(800); print('plain click opens folder:', page.locator('h1').first.inner_text())
    page.reload(); page.wait_for_timeout(2500); page.locator('.sidebar button', has_text='Folders').first.click(); page.wait_for_timeout(1000)
    print('folders after reload:', names())
    page.screenshot(path='/tmp/e2e/desk_folders.png')
    print('errors:', errs)
