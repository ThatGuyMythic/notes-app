import sys, time
from playwright.sync_api import sync_playwright
# main can be renamed from its hold / right-click menu, and the new name sticks after a reload
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'rm{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'rm{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    def folders_tab():
        if phone:
            page.evaluate("document.activeElement && document.activeElement.blur()")
            page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Folders').click()
        else:
            page.locator('.sidebar button', has_text='Folders').first.click()
        page.wait_for_timeout(900)
    folders_tab()
    tile = page.locator('.folder-grid >> text=main').first
    if phone:
        box = tile.bounding_box(); cdp = ctx.new_cdp_session(page); x, y = box['x']+box['width']/2, box['y']+box['height']/2
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]}); page.wait_for_timeout(700)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    else:
        tile.click(button='right')
    page.wait_for_timeout(500)
    btn = page.get_by_role('button', name='Rename', exact=True)
    print('rename enabled:', btn.is_enabled())
    btn.click(); page.wait_for_timeout(300)
    f = page.locator('.sheet input, dialog input, input.field').last; f.fill('inbox'); f.press('Enter'); page.wait_for_timeout(2500)
    page.reload(); page.wait_for_timeout(2500)
    folders_tab()
    print('tiles:', page.locator('.folder-grid').inner_text().replace('\n', ' | ')[:80])
    page.screenshot(path=f'/tmp/rename_main_{SIZE}.png')
    print('errors:', errs)
