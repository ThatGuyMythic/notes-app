# Games: the Games screen lists the game, it opens full screen, loads its pictures, and closes.
import sys, time
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7
errs, missing = [], []
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP); A = ctx.new_page()
    A.on('pageerror', lambda e: errs.append(str(e)))
    ctx.on('response', lambda r: r.status >= 400 and '/games/' in r.url and missing.append(f'{r.status} {r.url.split("/games/")[1]}'))
    A.goto('http://localhost:4173/')
    A.get_by_role('button', name='Create account').first.click()
    A.get_by_placeholder('Email').fill(f'gm{s}@example.com'); A.get_by_placeholder('Password').fill('password123')
    A.get_by_placeholder('Username (friends add you by this)').fill(f'gm{s}'); A.locator('form button.primary').click()
    A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1000)
    if SIZE == 'phone':
        A.get_by_role('button', name='Open menu').click(); A.locator('.nav-menu button', has_text='Games').click()
    else:
        A.locator('.sidebar button', has_text='Games').first.click()
    A.wait_for_timeout(800)
    A.screenshot(path=f'/tmp/games_list_{SIZE}.png')
    t0 = time.time()
    A.get_by_role('button', name='Play The Spirit Realm').click()
    frame = A.frame_locator('iframe.game-frame')
    frame.locator('#root *').first.wait_for(timeout=30000)
    A.wait_for_timeout(3000)
    print('opened in', round(time.time() - t0, 1), 's')
    gf = A.frames[1]
    print('game text:', gf.locator('body').inner_text()[:200].replace('\n', ' | '))
    imgs = gf.evaluate("[...document.images].map(i => [i.src.split('/').pop(), i.complete && i.naturalWidth > 0])")
    print('pictures on screen:', len(imgs), '| broken:', [x[0] for x in imgs if not x[1]])
    A.screenshot(path=f'/tmp/games_play_{SIZE}.png')
    # try a few buttons in the game
    btns = gf.locator('button')
    print('game buttons:', [t.strip()[:20] for t in btns.all_inner_texts()[:12]])
    A.get_by_role('button', name='Back to Kitt').click(); A.wait_for_timeout(600)
    print('back in Kitt:', A.locator('h1', has_text='Games').count() == 1)
    print('missing files:', missing)
    print('errors:', errs)
    b.close()
