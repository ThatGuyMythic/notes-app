# Face ID / fingerprint for locked notes, with a simulated fingerprint reader (passkey with PRF).
import sys, time
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
errs = []
def go(page, tab):
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if SIZE == 'phone':
        page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text=tab).click()
    else:
        page.locator('.sidebar button', has_text=tab).first.click()
    page.wait_for_timeout(700)
def send(page, t):
    box = page.locator('.composer textarea'); box.fill(t); box.press('Enter'); page.wait_for_timeout(900)
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP); A = ctx.new_page()
    A.on('pageerror', lambda e: errs.append(str(e)))
    cdp = ctx.new_cdp_session(A); cdp.send('WebAuthn.enable')
    cdp.send('WebAuthn.addVirtualAuthenticator', {'options': {'protocol': 'ctap2', 'transport': 'internal', 'hasResidentKey': True, 'hasUserVerification': True, 'isUserVerified': True, 'automaticPresenceSimulation': True, 'hasPrf': True}})
    A.goto('http://localhost:4173/')
    A.get_by_role('button', name='Create account').first.click()
    A.get_by_placeholder('Email').fill(f'bo{s}@example.com'); A.get_by_placeholder('Password').fill('password123')
    A.get_by_placeholder('Username (friends add you by this)').fill(f'bo{s}'); A.locator('form button.primary').click()
    A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1200)
    send(A, '#vault'); send(A, 'vault *codes\nlocker 4471')
    send(A, 'vault codes'); A.get_by_role('button', name='Note options').click(); A.wait_for_timeout(300)
    A.locator('.sheet .action', has_text='Lock').first.click(); A.wait_for_timeout(500)
    f = A.locator('.sheet .pin-field'); f.nth(0).fill('2580'); f.nth(1).fill('2580'); A.locator('.sheet button.primary', has_text='Set PIN').click(); A.wait_for_timeout(2500)
    A.locator('.sheet label.check input').check(); A.locator('.sheet button.primary', has_text='Done').click(); A.wait_for_timeout(2000)
    go(A, 'Settings')
    btn = A.get_by_role('button', name='Use Face ID / fingerprint')
    print('offered:', btn.count() == 1)
    btn.click(); A.wait_for_timeout(2500)
    print('turned on:', A.get_by_role('button', name='Turn off Face ID / fingerprint').count() == 1)
    A.get_by_role('button', name='Lock now').click(); A.wait_for_timeout(500)
    go(A, 'Chat'); send(A, 'vault codes'); A.wait_for_timeout(600)
    print('locked:', A.locator('.locked-panel').count() == 1)
    A.locator('.locked-panel button', has_text='Unlock').click(); A.wait_for_timeout(1200)
    A.screenshot(path=f'/tmp/bio_sheet_{SIZE}.png')
    A.get_by_role('button', name='Use Face ID or fingerprint').click(); A.wait_for_timeout(2500)
    print('opened with fingerprint:', A.locator('.thread .bubble .text').all_inner_texts())
    print('errors:', errs)
    b.close()
