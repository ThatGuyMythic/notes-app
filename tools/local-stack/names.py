# Names: rude usernames are refused at sign-up; changing your name; nicknames for friends only you see.
import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7

def signup(b, who):
    ctx = b.new_context(viewport=VP); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{who}{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'{who}{s}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    return page, errs

def go(page, tab):
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if SIZE == 'phone':
        page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text=tab).click()
    else:
        page.locator('.sidebar button', has_text=tab).first.click()
    page.wait_for_timeout(700)

def send(page, t):
    box = page.locator('.composer textarea'); box.fill(t); box.press('Enter'); page.wait_for_timeout(900)

def sync(page):
    # visibility change kicks a sync
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(2500)

with sync_playwright() as p:
    b = p.chromium.launch()
    # 1. a rude username (numbers for letters) is turned away
    ctx = b.new_context(viewport=VP); pg = ctx.new_page(); pg.goto('http://localhost:4173/')
    pg.get_by_role('button', name='Create account').first.click()
    pg.get_by_placeholder('Email').fill(f'rude{s}@example.com'); pg.get_by_placeholder('Password').fill('password123')
    pg.get_by_placeholder('Username (friends add you by this)').fill('p00pbutt'); pg.locator('form button.primary').click(); pg.wait_for_timeout(1500)
    print('rude username:', pg.locator('.auth-msg, .auth .error, .auth p').all_inner_texts()[-1][:60], '| account made:', psql(f"select count(*) from auth.users where email='rude{s}@example.com'"))
    pg.screenshot(path=f'/tmp/names_rude_{SIZE}.png')
    A, ea = signup(b, 'amy'); B, eb = signup(b, 'bea')
    go(A, 'Friends'); A.get_by_placeholder('Add a friend by username').fill(f'bea{s}'); A.locator('.add-friend button').click(); A.wait_for_timeout(1200)
    go(B, 'Friends'); B.wait_for_timeout(800)
    B.locator('.card-row', has_text=f'amy{s}').get_by_role('button', name='Accept').click(); B.wait_for_timeout(1000)
    # 2. B changes the name friends see
    go(B, 'Settings'); B.get_by_role('button', name='Change your name').click(); B.wait_for_timeout(300)
    f = B.locator('.sheet input').last; f.fill('Bea Real'); f.press('Enter'); B.wait_for_timeout(1500)
    print('B account line:', B.locator('.setting-row', has_text='Signed in as').inner_text())
    print('server name:', psql(f"select display_name from public.profiles where username='bea{s}'"))
    go(A, 'Chat'); go(A, 'Friends'); A.wait_for_timeout(1000)
    print('A sees B as:', A.locator('.friends section .row', has_text=f'bea{s}').first.inner_text().replace(chr(10), ' / '))
    # 3. A gives B a nickname only A sees
    A.locator('.friends section .row', has_text=f'bea{s}').first.click(); A.wait_for_timeout(400)
    A.get_by_role('button', name='Give a nickname').click(); A.wait_for_timeout(300)
    f = A.locator('.sheet input').last; f.fill('Bestie'); f.press('Enter'); A.wait_for_timeout(1200)
    print('A sees B as:', A.locator('.friends section .row', has_text=f'bea{s}').first.inner_text().replace(chr(10), ' / '))
    A.reload(); A.wait_for_timeout(2000); go(A, 'Friends'); A.wait_for_timeout(1000)
    print('after reload:', A.locator('.friends section .row', has_text=f'bea{s}').first.inner_text().replace(chr(10), ' / '))
    A.screenshot(path=f'/tmp/names_friends_{SIZE}.png')
    go(B, 'Chat'); go(B, 'Friends'); B.wait_for_timeout(800)
    print('B sees A as (no nickname):', B.locator('.friends section .row', has_text=f'amy{s}').first.inner_text().replace(chr(10), ' / '))
    # 4. in a shared folder, A sees B's messages under the nickname
    go(A, 'Chat'); send(A, '#trip'); go(A, 'Folders')
    A.locator('.folder-tile', has_text='trip').first.click(button='right'); A.wait_for_timeout(400)
    A.locator('.sheet button', has_text='Share…').click(); A.wait_for_timeout(1200)
    A.locator('.check-row', has_text=f'bea{s}').click(); A.locator('.sheet button.primary', has_text='Invite').click(); A.wait_for_timeout(1000)
    go(B, 'Chat'); go(B, 'Friends'); B.wait_for_timeout(500)
    B.locator('.card-row', has_text='trip').get_by_role('button', name='Join').click(); B.wait_for_timeout(1500)
    sync(B); go(B, 'Chat'); send(B, 'trip\nsee you there')
    sync(B); sync(A); go(A, 'Chat'); send(A, 'trip'); A.wait_for_timeout(1500); sync(A)
    print('author shown to A:', A.locator('.bubble-author').all_inner_texts())
    A.screenshot(path=f'/tmp/names_chat_{SIZE}.png')
    print('errors:', ea, eb)
