# Games: only the owner's accounts see it. For them: the Games screen lists the game, it opens
# full screen, a roll shows two dice landing before the token moves, and it closes.
# Everyone else: no Games in the menu, and the screen shows nothing.
import sys, time
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
MYTHIC = '318831dc-275c-457c-a455-83b8cfe75813'
s = int(time.time()*1000) % 10**7
errs, missing = [], []

def sign_up(A, email, name):
    A.goto('http://localhost:4173/')
    A.get_by_role('button', name='Create account').first.click()
    A.get_by_placeholder('Email').fill(email); A.get_by_placeholder('Password').fill('password123')
    A.get_by_placeholder('Username (friends add you by this)').fill(name); A.locator('form button.primary').click()
    A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1000)

def menu_has_games(A):
    if SIZE == 'phone':
        A.get_by_role('button', name='Open menu').click(); A.wait_for_timeout(300)
        return A.locator('.nav-menu button', has_text='Games').count() > 0  # (menu left open)
    return A.locator('.sidebar button', has_text='Games').count() > 0

with sync_playwright() as p:
    b = p.chromium.launch()
    # someone else: no Games
    ctx = b.new_context(viewport=VP); O = ctx.new_page()
    O.on('pageerror', lambda e: errs.append(str(e)))
    sign_up(O, f'gx{s}@example.com', f'gx{s}')
    print('others see Games in the menu:', menu_has_games(O))
    ctx.close()

    # the owner's account
    ctx = b.new_context(viewport=VP); A = ctx.new_page()
    A.on('pageerror', lambda e: errs.append(str(e)))
    ctx.on('response', lambda r: r.status >= 400 and '/games/' in r.url and missing.append(f'{r.status} {r.url.split("/games/")[1]}'))
    import subprocess
    sql = lambda q: subprocess.run(['psql', '-h', '/tmp/stack', '-p', '54322', '-U', 'postgres', '-qc', q], check=True)
    sql(f"delete from auth.users where id = '{MYTHIC}'")  # from an earlier run
    sign_up(A, f'id-{MYTHIC}-{s}@example.com', f'gm{s}')
    print('owner sees Games before the role:', menu_has_games(A))
    sql(f"insert into public.app_roles values ('{MYTHIC}', 'admin') on conflict do nothing")
    A.reload(); A.wait_for_selector('.composer textarea'); A.wait_for_timeout(1500)
    print('admin sees Games in the menu:', menu_has_games(A))
    if SIZE == 'phone':
        A.locator('.nav-menu button', has_text='Games').click()
    else:
        A.locator('.sidebar button', has_text='Games').first.click()
    A.wait_for_timeout(800)
    A.screenshot(path=f'/tmp/games_list_{SIZE}.png')
    t0 = time.time()
    A.get_by_role('button', name='Play The Spirit Realm').click()
    frame = A.frame_locator('iframe.game-frame')
    frame.locator('#root *').first.wait_for(timeout=30000)
    A.wait_for_timeout(2500)
    print('opened in', round(time.time() - t0, 1), 's')
    gf = A.frames[1]
    # get to the board: click through the start menus until ROLL DICE shows up
    for _ in range(40):
        if gf.locator('button:visible', has_text='ROLL DICE').count(): break
        board = gf.locator('button:visible', has_text='BOARD')
        if board.count():
            board.last.click(); A.wait_for_timeout(500); continue
        bt = gf.locator('button:visible')
        labels = [t.strip().upper() for t in bt.all_inner_texts()]
        pick = next((i for i, t in enumerate(labels) if any(w in t for w in ('NEW', 'START', 'PLAY', 'CONTINUE', 'BEGIN', 'CONFIRM', 'NEXT', 'OK', 'CHOOSE', 'SELECT'))), None)
        if pick is None:
            cards = gf.locator('[class*=class], [class*=card]')
            if cards.count(): cards.first.click(force=True)
            elif bt.count(): bt.first.click()
        else:
            bt.nth(pick).click()
        A.wait_for_timeout(400)
    A.screenshot(path=f'/tmp/board_{SIZE}.png')
    print('visible buttons:', [t.strip()[:18] for t in gf.locator('button:visible').all_inner_texts()][:15])
    print('on the board:', gf.locator('button:visible', has_text='ROLL DICE').count() > 0)
    for r in range(3):
        roll = gf.locator('button:visible', has_text='ROLL DICE')
        if not roll.count():
            print('(stopped: a fight or event is on screen)'); break
        roll.first.click(timeout=5000)
        A.wait_for_timeout(450)
        dice = gf.locator('.kd-die').count()
        if r == 0: A.screenshot(path=f'/tmp/dice_tumble_{SIZE}.png')
        A.wait_for_timeout(650)
        faces = gf.evaluate("[...document.querySelectorAll('.kd-die')].map(i => +i.src.match(/die-(\\d)/)[1])")
        total = gf.locator('.kd-total').inner_text() if gf.locator('.kd-total').count() else ''
        if r == 0: A.screenshot(path=f'/tmp/dice_landed_{SIZE}.png')
        A.wait_for_timeout(300)
        last = gf.evaluate('window.__lastDice')  # what the game actually moved by
        print(f'roll {r+1}: dice shown {dice}, faces {faces}, total {total}, rolled {last}, match {faces == last and str(sum(last)) == total}')
        # finish the move, close anything that opened (a fight, an event)
        A.wait_for_timeout(3500)
        for _ in range(30):
            if gf.locator('button:visible', has_text='ROLL DICE').count() and gf.locator('button:visible', has_text='ROLL DICE').first.is_enabled(): break
            board = gf.locator('button:visible', has_text='BOARD')
            if board.count():
                try: board.last.click(timeout=2000)
                except Exception: pass
                A.wait_for_timeout(400); continue
            bt = gf.locator('button:visible')
            try:
                if bt.count(): bt.last.click(force=True, timeout=2000)
            except Exception: pass
            A.wait_for_timeout(300)
    imgs = gf.evaluate("[...document.images].map(i => [i.src.split('/').pop(), i.complete && i.naturalWidth > 0])")
    print('broken pictures:', [x[0] for x in imgs if not x[1]])
    A.get_by_role('button', name='Back to Kitt').click(); A.wait_for_timeout(600)
    print('back in Kitt:', A.locator('h1', has_text='Games').count() == 1)
    print('missing files:', missing)
    print('errors:', errs)
