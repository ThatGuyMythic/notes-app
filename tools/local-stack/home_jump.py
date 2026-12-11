import sys, time
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'jp{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'jp{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    where = lambda: 'HOME' if page.locator('input[placeholder="Search notes"]').count() else page.locator('header h1').first.inner_text()
    def home():
        page.evaluate("document.activeElement && document.activeElement.blur()")
        page.locator('.composer-tools button', has_text='Home').first.click(); page.wait_for_timeout(700)
    for t in ['#passwords', 'passwords\nwifi is hunter2', 'just a thought', '*wifi', 'wifi\nrouter in the closet', 'passwords', 'wifi']:
        if where() != 'HOME': home()
        box = page.locator('.composer textarea'); box.fill(t); box.press('Enter'); page.wait_for_timeout(1300)
        print(f'{t!r:32} -> {where()}')
    print('errors:', errs)
