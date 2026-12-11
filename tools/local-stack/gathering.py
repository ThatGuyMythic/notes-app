import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7; U = f'ga{s}'
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:200]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{U}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(U); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    box = page.locator('.composer textarea')
    def send(t):
        box.fill(t); box.press('Enter'); page.wait_for_timeout(900)
    send('christmas tree shopping saturday'); send('dentist friday 3pm'); send('buy gifts for Christmas'); send('Groceries\n- milk\n- christmas cookies')
    send('#trip'); 
    def home():
        page.evaluate("document.activeElement && document.activeElement.blur()")
        if page.locator('.composer-tools button', has_text='Home').count():
            page.locator('.composer-tools button', has_text='Home').first.click(); page.wait_for_timeout(700); return
        if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Chat').click()
        else: page.locator('.sidebar button', has_text='Chat').first.click()
        page.wait_for_timeout(700)
    home(); box = page.locator('.composer textarea'); send('trip\nchristmas market in vienna')
    home()
    page.locator('input[placeholder="Search notes"]').fill('christmas'); page.wait_for_timeout(900)
    print('search card:', page.locator('.gather-card').inner_text().replace('\n', ' | '))
    page.locator('.gather-card .btn').click(); page.wait_for_timeout(1500)
    print('opened:', page.locator('header h1').first.inner_text(), '| bar:', page.locator('.gather-bar').inner_text())
    rows = lambda: [r.replace('\n', ' / ') for r in page.locator('.bubble-row').all_inner_texts()]
    print('gathered:'); [print('   ', r) for r in rows()]
    page.screenshot(path=f'/tmp/e2e/gather_{SIZE}.png')
    box = page.locator('.composer textarea'); box.fill('remember the lights for the porch'); box.press('Enter'); page.wait_for_timeout(1200)
    print('own detail added:', page.locator('.bubble', has_text='remember the lights').count() == 1, '| it has no "from" tag:', page.locator('.bubble-row', has_text='remember the lights').locator('.bubble-source').count() == 0)
    # take one out
    bub = page.locator('.bubble', has_text='buy gifts').first
    if phone:
        cdp = ctx.new_cdp_session(page); bb = bub.bounding_box(); x, y = bb['x']+bb['width']/2, bb['y']+bb['height']/2
        cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y}]}); page.wait_for_timeout(450); cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    else: bub.click(button='right')
    page.wait_for_timeout(700); print('hold menu:', [t.split('\n')[0] for t in page.locator('.sheet button').all_inner_texts()])
    page.locator('.sheet button', has_text='Remove from this note').click(); page.wait_for_timeout(1200)
    print('after taking out: gone?', page.locator('.bubble', has_text='buy gifts').count() == 0, '| bar:', page.locator('.gather-bar').inner_text())
    page.locator('.gather-bar .link-btn').click(); page.wait_for_timeout(600)
    page.locator('.sheet button', has_text='buy gifts').click(); page.wait_for_timeout(1200)
    print('put back:', page.locator('.bubble', has_text='buy gifts').count() == 1)
    # still in main? (never deleted)
    print('server: original still in main:', psql(f"select count(*) from public.entries e join public.profiles p on p.id=e.author_id where p.username='{U}' and e.body like 'buy gifts%'"))
    # a new christmas message joins by itself
    home(); print('  after going home:', page.locator('header').first.inner_text()[:60].replace(chr(10), ' | ')); box = page.locator('.composer textarea'); send("christmas dinner at grandma's")
    print('  after sending:', page.locator('header').first.inner_text()[:60].replace(chr(10), ' | ')); page.screenshot(path='/tmp/e2e/gather_dbg.png')
    page.locator('input[placeholder="Search notes"]').fill('christmas'); page.wait_for_timeout(800)
    print('search card now:', page.locator('.gather-card b').inner_text(), '| button:', page.locator('.gather-card .btn').inner_text())
    page.locator('.gather-card .btn').click(); page.wait_for_timeout(1500)
    print('new one joined:', page.locator('.bubble', has_text="christmas dinner").count() == 1, '| bar:', page.locator('.gather-bar').inner_text())
    page.locator('.bubble-row', has_text='vienna').locator('.bubble-source').click(); page.wait_for_timeout(1200)
    print('tapping "from trip" opens:', page.locator('header h1').first.inner_text())
    print('server note:', psql(f"select n.title || ' | ' || n.search_query || ' | hidden=' || cardinality(n.search_hidden) from public.notes n join public.folders f on f.id=n.folder_id join public.profiles p on p.id=f.owner_id where p.username='{U}' and n.search_query is not null"))
    print('errors:', errs)
