import sys, time, subprocess
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'sw{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'sw{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    box = page.locator('.composer textarea'); box.fill('main\n@12/20/2026 6pm\ndinner'); box.press('Enter'); page.wait_for_timeout(1500)
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Calendar').click()
    else: page.locator('.sidebar button', has_text='Calendar').first.click()
    page.wait_for_timeout(800); page.locator('.cal-day[aria-label^="December 20"]').first.click(); page.wait_for_timeout(400)
    page.locator('.cal-item').first.click(button='right') if not phone else None
    cdp = ctx.new_cdp_session(page) if phone else None
    def center(loc):
        bb = loc.bounding_box(); return bb['x'] + bb['width']/2, bb['y'] + bb['height']/2
    if phone:
        x, y = center(page.locator('.cal-item').first)
        cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y}]}); page.wait_for_timeout(450); cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    page.wait_for_timeout(600); page.locator('.sheet button', has_text='Add to other dates').click(); page.wait_for_timeout(700)
    day = lambda lbl: page.locator(f'.pick-day[aria-label^="{lbl}"]').first
    def sweep(a, z):
        x0, y0 = center(day(a)); x1, y1 = center(day(z))
        if phone:
            cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x0,'y':y0}]}); page.wait_for_timeout(420)
            for i in range(1, 13): cdp.send('Input.dispatchTouchEvent', {'type':'touchMove','touchPoints':[{'x':x0+(x1-x0)*i/12,'y':y0+(y1-y0)*i/12}]}); page.wait_for_timeout(30)
            cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
        else:
            page.mouse.move(x0, y0); page.mouse.down()
            for i in range(1, 13): page.mouse.move(x0+(x1-x0)*i/12, y0+(y1-y0)*i/12); page.wait_for_timeout(30)
            page.mouse.up()
        page.wait_for_timeout(500)
        return page.locator('.picker-chosen').inner_text()
    print('slide Dec 22 -> Dec 30:', sweep('December 22', 'December 30'))
    print('slide back over Dec 24 -> Dec 26 (un-picks):', sweep('December 24', 'December 26'))
    if phone: day('December 31').tap()
    else: day('December 31').click()
    page.wait_for_timeout(300); print('plain tap still picks one:', page.locator('.picker-chosen').inner_text())
    print('Dec 20 (already on it) never picked:', '12/20' not in page.locator('.picker-chosen').inner_text())
    page.screenshot(path=f'/tmp/e2e/sweep_{SIZE}.png')
    print('errors:', errs)
