# A game update shows the next time it's opened (no stale copy from the offline cache):
# open the game, change its page on the server, close and reopen it, check the new page loaded.
#   python3 tools/local-stack/game_update.py
import time, subprocess, pathlib
from playwright.sync_api import sync_playwright
ADMIN = '318831dc-275c-457c-a455-83b8cfe75813'
s = int(time.time() * 1000) % 10**7
page_file = pathlib.Path('dist/games/the-last-lantern/index.html')
original = page_file.read_text()
sql = lambda q: subprocess.run(['psql', '-h', '/tmp/stack', '-p', '54322', '-U', 'postgres', '-qc', q], check=True)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 412, 'height': 860}, has_touch=True)
        A = ctx.new_page()
        sql(f"delete from auth.users where id = '{ADMIN}'")
        A.goto('http://localhost:4173/')
        A.get_by_role('button', name='Create account').first.click()
        A.get_by_placeholder('Email').fill(f'id-{ADMIN}-{s}@example.com'); A.get_by_placeholder('Password').fill('password123')
        A.get_by_placeholder('Username (friends add you by this)').fill(f'gu{s}'); A.locator('form button.primary').click()
        A.wait_for_selector('.composer textarea')
        sql(f"insert into public.app_roles values ('{ADMIN}', 'admin') on conflict do nothing")
        A.reload(); A.wait_for_selector('.composer textarea')
        A.wait_for_function('navigator.serviceWorker.controller !== null', timeout=20000)
        def open_game():
            A.get_by_role('button', name='Open menu').click(); A.locator('.nav-menu button', has_text='Games').click()
            A.get_by_role('button', name='Play The Last Lantern').click()
            A.wait_for_function("document.querySelector('iframe.game-frame')?.contentDocument?.title", timeout=30000)
            A.wait_for_timeout(1500)
            return A.evaluate("document.querySelector('iframe.game-frame').contentDocument.documentElement.outerHTML.includes('UPDATED-MARK')")
        print('first open (old page):', not open_game())
        A.locator('.game-close').click(); A.wait_for_timeout(500)
        page_file.write_text(original.replace('<head>', '<head><!-- UPDATED-MARK -->'))
        print('reopen shows the update:', open_game())
finally:
    page_file.write_text(original)
