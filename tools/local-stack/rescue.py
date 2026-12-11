import sys, time, json
from playwright.sync_api import sync_playwright
# Kitt never sits on a white page: a stuck opening and code that fails to load both offer Reload / Start fresh
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'rs{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'rs{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    # 1. the sign-in needs renewing but the server never answers
    page.evaluate("""() => { for (const k of Object.keys(localStorage)) if (k.includes('auth-token')) { const v = JSON.parse(localStorage.getItem(k)); v.expires_at = 1000; localStorage.setItem(k, JSON.stringify(v)); } }""")
    page.route('**/auth/v1/token**', lambda r: None)  # never answers
    page.reload(); page.wait_for_timeout(4000)
    print('after 4s:', 'blank' if page.locator('.rescue').count() == 0 else 'rescue')
    page.wait_for_selector('.rescue', timeout=15000)
    print('stuck opening ->', page.locator('.rescue h1').inner_text(), '| buttons:', page.locator('.rescue button').all_inner_texts())
    page.screenshot(path=f'/tmp/rescue_slow_{SIZE}.png')
    page.unroute('**/auth/v1/token**')
    page.reload(); page.wait_for_selector('.composer textarea', timeout=20000)
    print('reload with the server back -> app opens')
    # 2. the app's code can't be downloaded
    page2 = b.new_context(viewport=VP).new_page()
    page2.route('**/assets/index-*.js', lambda r: r.abort())
    page2.goto('http://localhost:4173/'); page2.wait_for_timeout(13500)
    print('code blocked ->', page2.locator('#root h1').inner_text(), '| buttons:', page2.locator('#root button').all_inner_texts())
    page2.screenshot(path=f'/tmp/rescue_nojs_{SIZE}.png')
    page2.unroute('**/assets/index-*.js'); page2.click('#kf'); page2.wait_for_selector('.auth', timeout=20000)
    print('start fresh -> sign-in screen')
    print('errors:', errs)
