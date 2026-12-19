# The Last Lantern's drawing tool through Kitt: an admin saves a drawing -> it's stored in Kitt's
# database -> it shows when the game opens again (and for other accounts); a non-admin can't save.
#   python3 tools/local-stack/lantern_art.py
import time, subprocess
from playwright.sync_api import sync_playwright
ADMIN = '318831dc-275c-457c-a455-83b8cfe75813'
s = int(time.time() * 1000) % 10**7
sql = lambda q: subprocess.run(['psql', '-h', '/tmp/stack', '-p', '54322', '-U', 'postgres', '-tAqc', q], check=True, capture_output=True, text=True).stdout.strip()
errs = []

def sign_up(page, email, name):
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(email); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(name); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea')

def open_game(page):
    page.locator('.sidebar button', has_text='Games').first.click()
    page.get_by_role('button', name='Play The Last Lantern').click()
    page.wait_for_function("document.querySelector('iframe.game-frame')?.contentWindow?.lantern?.game?.scene?.isActive('arena')", timeout=30000)
    page.wait_for_timeout(800)
    return page.frame_locator('iframe.game-frame'), page.frames[1]

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 860})
    A = ctx.new_page()
    A.on('pageerror', lambda e: errs.append(str(e)))
    A.on('dialog', lambda d: d.accept())
    sql(f"delete from auth.users where id = '{ADMIN}'")
    sql("delete from public.game_art")
    sign_up(A, f'id-{ADMIN}-{s}@example.com', f'ad{s}')
    sql(f"insert into public.app_roles values ('{ADMIN}', 'admin') on conflict do nothing")
    A.reload(); A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1500)
    f, frame = open_game(A)
    f.get_by_label('Admin').click(); f.get_by_role('button', name='Art checklist').click()
    f.locator('.art-item', has_text='base_enemy_slime_01.png').get_by_role('button', name='Draw').click()
    f.locator('.draw-canvas').wait_for(); A.wait_for_timeout(300)
    box = f.locator('.draw-canvas').bounding_box(); cell = box['width'] / 32
    f.locator('.draw-palette .draw-chip').nth(21).click()
    A.mouse.click(box['x'] + 8.5 * cell, box['y'] + 10.5 * cell)
    f.get_by_role('button', name='Save to game').click(); A.wait_for_timeout(2500)
    print('admin save status:', f.locator('.draw-status').inner_text())
    print('stored in Kitt:', sql("select art_id || ' v' || version || ' ' || length(png) || ' chars' from public.game_art"))
    f.get_by_label('Close').first.click(); A.wait_for_timeout(500)
    # Save again -> version 2
    f.locator('.art-item', has_text='base_enemy_slime_01.png').get_by_role('button', name='Draw').click()
    f.locator('.draw-canvas').wait_for(); A.wait_for_timeout(300)
    A.mouse.click(box['x'] + 9.5 * cell, box['y'] + 10.5 * cell)
    f.get_by_role('button', name='Save to game').click(); A.wait_for_timeout(2500)
    print('saved again -> version:', sql("select version from public.game_art"))
    f.get_by_label('Close').first.click()
    # Reopen the game: the drawing comes from Kitt
    A.locator('.game-close').click(); A.wait_for_timeout(500)
    f, frame = open_game(A)
    px = frame.evaluate('''(() => { const tex = window.lantern.game.textures.get('base_enemy_slime_01').getSourceImage();
        const c = document.createElement('canvas'); c.width = tex.width; c.height = tex.height; const g = c.getContext('2d'); g.drawImage(tex, 0, 0);
        const d = g.getImageData(8, 10, 1, 1).data; return [d[0], d[1], d[2], d[3]]; })()''')
    print('reopened game shows the drawing (pixel 8,10):', px)
    # A non-admin can't save, even by sending the message directly
    B = b.new_context(viewport={'width': 1280, 'height': 860}).new_page()
    sign_up(B, f'pl{s}@example.com', f'pl{s}')
    B.evaluate("window.__replies = []; window.addEventListener('message', e => window.__replies.push(e.data))")
    # (non-admins don't see Games; send the save message from the page itself as an attacker would)
    B.evaluate("window.postMessage({ type: 'last-lantern-save-art', requestId: 'x', artId: 'base_enemy_slime_01', png: 'data:image/png;base64,AAAA' }, location.origin)")
    B.wait_for_timeout(1000)
    print('non-admin save changed nothing:', sql("select version from public.game_art") == '2')
    print('errors:', errs or 'none')
