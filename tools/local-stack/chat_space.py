import time, sys
from playwright.sync_api import sync_playwright
tag = sys.argv[1] if len(sys.argv) > 1 else 'before'
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 390, 'height': 760}, has_touch=True, is_mobile=True); page = ctx.new_page()
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'sp{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'sp{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    box = page.locator('.composer textarea')
    box.fill('trip *packing'); box.press('Enter'); page.wait_for_timeout(1500)
    if page.locator('.composer textarea').count() == 0 or 'packing' not in page.locator('header').first.inner_text():
        pass
    print('screen:', page.locator('header').first.inner_text().replace('\n', ' | ')[:80])
    box = page.locator('.composer textarea')
    for i in range(8):
        box.fill(f'line {i} of the packing list'); box.press('Enter'); page.wait_for_timeout(250)
    page.evaluate("document.activeElement && document.activeElement.blur()"); page.wait_for_timeout(600)
    page.screenshot(path=f'/tmp/e2e/space_note_{tag}.png')
    # pretend the keyboard is open (it takes ~45% of a phone screen)
    box.focus(); page.evaluate("window.__kbTest = 330; window.dispatchEvent(new Event('kb-test'))"); page.wait_for_timeout(700)
    page.screenshot(path=f'/tmp/e2e/space_note_kb_{tag}.png')
    vis = page.evaluate("""() => { const c = document.querySelector('.chat-scroll, .messages, .chat'); const r = c && c.getBoundingClientRect(); return r ? Math.round(r.height) : null }""")
    print('chat area height with keyboard:', vis)
