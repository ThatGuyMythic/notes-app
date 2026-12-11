import sys, time
from playwright.sync_api import sync_playwright
# The old address: a change made offline uploads before "Kitt has moved" offers the new address.
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'mv{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'mv{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    # make a change the server hasn't got: block the database, then jot
    page.route('**/rest/v1/**', lambda r: r.abort())
    box = page.locator('.composer textarea'); box.fill(f'left behind {s}'); box.press('Enter'); page.wait_for_timeout(1500)
    pending = page.evaluate("new Promise(r => { const q = indexedDB.open('notes-app'); q.onsuccess = () => { const t = q.result.transaction('outbox').objectStore('outbox').count(); t.onsuccess = () => r(t.result); }; })")
    print('waiting on device:', pending)
    page.evaluate("localStorage.setItem('kitt-test-old-address','1')")
    page.reload(); page.wait_for_selector('.moved'); page.wait_for_timeout(2500)
    print('while blocked:', page.locator('.moved .auth-msg').first.inner_text()[:70], '| link shown:', page.locator('.moved a[href="https://kittnotes.app"]').count())
    page.screenshot(path=f'/tmp/moved_wait_{SIZE}.png')
    page.unroute('**/rest/v1/**')
    page.get_by_role('button', name='Try again').click()
    page.wait_for_selector('.moved a[href="https://kittnotes.app"]', timeout=20000)
    pending = page.evaluate("new Promise(r => { const q = indexedDB.open('notes-app'); q.onsuccess = () => { const t = q.result.transaction('outbox').objectStore('outbox').count(); t.onsuccess = () => r(t.result); }; })")
    print('after upload, waiting on device:', pending, '| link shown: 1')
    page.screenshot(path=f'/tmp/moved_done_{SIZE}.png')
    # signed out on the old address: straight to the notice
    page2 = b.new_context(viewport=VP).new_page(); page2.goto('http://localhost:4173/')
    page2.evaluate("localStorage.setItem('kitt-test-old-address','1')"); page2.reload(); page2.wait_for_selector('.moved')
    print('signed out sees link:', page2.locator('.moved a[href="https://kittnotes.app"]').count(), '| sign-in form:', page2.get_by_placeholder('Password').count())
    print('errors:', errs)
