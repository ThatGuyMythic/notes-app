# The Last Lantern inside Kitt: an admin opens it from Games, the game learns who's playing from
# Kitt (account id, admin), shows the admin tools, and the close button doesn't cover its menus.
#   python3 tools/local-stack/lantern.py phone|desktop
import sys, time, subprocess
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
ADMIN = '318831dc-275c-457c-a455-83b8cfe75813'
s = int(time.time() * 1000) % 10**7
errs = []
sql = lambda q: subprocess.run(['psql', '-h', '/tmp/stack', '-p', '54322', '-U', 'postgres', '-qc', q], check=True)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport=VP, has_touch=SIZE == 'phone')
    A = ctx.new_page()
    A.on('pageerror', lambda e: errs.append(str(e)))
    sql(f"delete from auth.users where id = '{ADMIN}'")
    A.goto('http://localhost:4173/')
    A.get_by_role('button', name='Create account').first.click()
    A.get_by_placeholder('Email').fill(f'id-{ADMIN}-{s}@example.com'); A.get_by_placeholder('Password').fill('password123')
    A.get_by_placeholder('Username (friends add you by this)').fill(f'ln{s}'); A.locator('form button.primary').click()
    A.wait_for_selector('.composer textarea')
    sql(f"insert into public.app_roles values ('{ADMIN}', 'admin') on conflict do nothing")
    A.reload(); A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1500)
    if SIZE == 'phone':
        A.get_by_role('button', name='Open menu').click(); A.locator('.nav-menu button', has_text='Games').click()
    else:
        A.locator('.sidebar button', has_text='Games').first.click()
    A.wait_for_timeout(500)
    A.get_by_role('button', name='Play The Last Lantern').click()
    A.wait_for_function("document.querySelector('iframe.game-frame')?.contentWindow?.lantern?.game?.scene?.isActive('testRoom')", timeout=30000)
    A.wait_for_timeout(1500)
    f = A.frame_locator('iframe.game-frame')
    print('admin button in game:', f.get_by_label('Admin').count() == 1)
    f.get_by_label('Admin').click(); f.get_by_role('button', name='Debug info').click(); A.wait_for_timeout(700)
    facts = f.locator('.facts').inner_text()
    print('game knows the account:', ADMIN in facts, '| admin:', 'admin: true' in facts)
    A.screenshot(path=f'/tmp/lantern_kitt_{SIZE}.png')
    f.get_by_label('Close').click()
    close = A.locator('.game-close').bounding_box(); gear = f.get_by_label('Settings').bounding_box()
    print('close button clear of game menus:', close['x'] + close['width'] < gear['x'])
    A.screenshot(path=f'/tmp/lantern_kitt_room_{SIZE}.png')
    A.locator('.game-close').click(); A.wait_for_timeout(500)
    print('back in Kitt:', A.locator('h1', has_text='Games').count() == 1)
    print('errors:', errs or 'none')
