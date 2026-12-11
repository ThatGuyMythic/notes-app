import sys, time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7; U = f'ez{s}'
OWN = f"join public.folders f on f.id=n.folder_id join public.profiles pr on pr.id=f.owner_id where pr.username='{U}'"
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:200]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{U}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(U); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(2000)
    print('banner:', page.locator('.tour-banner').inner_text().replace('\n', ' | ') if page.locator('.tour-banner').count() else None)
    page.screenshot(path=f'/tmp/e2e/ez_banner_{SIZE}.png')
    page.get_by_role('button', name='Start tutorial').click(); page.wait_for_timeout(700)
    for i in range(12):
        if not page.locator('.tour').count(): break
        page.wait_for_timeout(500)
        title = page.locator('.tour-card h3').inner_text(); hole = page.locator('.tour-hole').count()
        print(f'  step {i+1}: {title} | lit-up: {bool(hole)}')
        if i in (2, 6): page.screenshot(path=f'/tmp/e2e/ez_tour{i+1}_{SIZE}.png')
        page.locator('.tour-card .btn.primary').click(); page.wait_for_timeout(500)
    print('tour closed:', page.locator('.tour').count() == 0, '| banner gone:', page.locator('.tour-banner').count() == 0)
    page.wait_for_timeout(1500); page.reload(); page.wait_for_selector('.composer textarea'); page.wait_for_timeout(2500)
    print('banner after reload:', page.locator('.tour-banner').count())
    box = page.locator('.composer textarea')
    def plus(item):
        page.locator('[data-tour="create"]').click(); page.wait_for_timeout(400)
        page.locator('.sheet button').filter(has_text=__import__('re').compile('^' + item)).first.click(); page.wait_for_timeout(400)
    page.locator('[data-tour="create"]').click(); page.wait_for_timeout(400)
    print('+ menu:', [t.split('\n')[0] for t in page.locator('.sheet button').all_inner_texts()])
    page.mouse.click(VP['width']/2, 15) if not phone else page.touchscreen.tap(VP['width']/2, 15); page.wait_for_timeout(500)
    # folder
    plus('Folder'); page.locator('.name-box input.field').first.fill('Trip'); page.locator('.name-box').get_by_role('button', name='OK').click(); page.wait_for_timeout(300)
    page.wait_for_timeout(1200); print('  folder -> composer text:', repr(box.input_value()), '| toast:', page.locator('.toast').all_inner_texts())
    # checklist
    plus('Checklist'); page.locator('.name-box input.field').first.fill('Groceries'); page.locator('.name-box').get_by_role('button', name='OK').click(); page.wait_for_timeout(300)
    box.press('End'); box.type('milk'); print('  checklist -> composer text:', repr(box.input_value())); box.press('Enter'); page.wait_for_timeout(1500)
    # date or reminder
    plus('Date or reminder'); nb = page.locator('.name-box'); nb.locator('input.field').fill('tomorrow 8am'); nb.locator('label', has_text='Remind me').locator('input').check()
    nb.get_by_role('button', name='OK').click(); page.wait_for_timeout(300)
    box.press('End'); box.press('Shift+Enter'); box.type('call mom'); print('  date -> composer text:', repr(box.input_value())); box.press('Enter'); page.wait_for_timeout(1500)
    plus('Note'); page.locator('.name-box input.field').first.fill('Packing'); page.locator('.name-box').get_by_role('button', name='OK').click(); page.wait_for_timeout(1500)
    print('  note -> opened:', page.locator('header h1').first.inner_text())
    print('server notes:', psql(f"select string_agg(n.title, ', ' order by n.title) from public.notes n {OWN} and n.title is not null"))
    print('server folders:', psql(f"select string_agg(name, ', ' order by name) from public.folders where owner_id=(select id from public.profiles where username='{U}')"))
    print('server lists:', psql(f"select string_agg(i.text, ', ') from public.entry_items i join public.entries e on e.id=i.entry_id join public.note_versions v on v.id=e.version_id join public.notes n on n.id=v.note_id {OWN}"))
    print('server dated bubble:', psql(f"select e.body || ' @ ' || d.start_date || ' ' || d.start_time || ' remind=' || d.reminder from public.note_dates d join public.entries e on e.id=d.entry_id join public.note_versions v on v.id=d.version_id join public.notes n on n.id=v.note_id {OWN}"))
    # calendar: new event, edit, remove
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Calendar').click()
    else: page.locator('.sidebar button', has_text='Calendar').first.click()
    page.wait_for_timeout(800)
    page.locator('.cal-day[aria-label^="December 18"]').first.click(); page.wait_for_timeout(300)
    page.locator('[data-tour="new-event"]').click(); page.wait_for_timeout(500)
    sh = page.locator('.sheet'); sh.locator('input.field').first.fill('Dentist')
    sh.locator('input[type=time]').first.fill('15:00'); sh.locator('select').nth(1).select_option('weekly')
    print('  new event says:', sh.locator('.box-status').inner_text())
    page.screenshot(path=f'/tmp/e2e/ez_newevent_{SIZE}.png')
    sh.get_by_role('button', name='Add').click(); page.wait_for_timeout(2000)
    q = f"select d.start_date || ' ' || coalesce(d.start_time::text,'') || ' ' || coalesce(d.repeat,'') || ' remind=' || d.reminder from public.note_dates d join public.entries e on e.id=d.entry_id join public.note_versions v on v.id=d.version_id join public.notes n on n.id=v.note_id {OWN} and e.body like '%Dentist%'"
    print('server event:', psql(q))
    item = page.locator('.cal-item', has_text='Dentist').first; bb = item.bounding_box(); x, y = bb['x']+bb['width']/2, bb['y']+bb['height']/2
    if phone:
        cdp = ctx.new_cdp_session(page); cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y}]}); page.wait_for_timeout(450); cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    else: item.click(button='right')
    page.wait_for_timeout(700); print('hold menu:', [t.split('\n')[0] for t in page.locator('.sheet button').all_inner_texts()])
    page.locator('.sheet button', has_text='Edit').first.click(); page.wait_for_timeout(600)
    sh = page.locator('.sheet'); sh.locator('input[type=time]').first.fill('16:30'); sh.locator('select').first.select_option('monthly')
    print('  edit says:', sh.locator('.box-status').inner_text())
    page.screenshot(path=f'/tmp/e2e/ez_edit_{SIZE}.png')
    sh.get_by_role('button', name='Save').click(); page.wait_for_timeout(2000)
    print('server after edit:', psql(q))
    page.locator('.cal-item', has_text='Dentist').first.click(button='right') if not phone else None
    if phone:
        item = page.locator('.cal-item', has_text='Dentist').first; bb = item.bounding_box(); x, y = bb['x']+bb['width']/2, bb['y']+bb['height']/2
        cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y}]}); page.wait_for_timeout(450); cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    page.wait_for_timeout(700); page.locator('.sheet button', has_text='Edit').first.click(); page.wait_for_timeout(600)
    page.get_by_role('dialog', name='Edit event').get_by_role('button', name='Remove').click(); page.wait_for_timeout(500)
    page.get_by_role('dialog', name='Are you sure?').get_by_role('button', name='Remove').click(); page.wait_for_timeout(2000)
    print('server after remove:', repr(psql(q)))
    # settings: start again, skip
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Settings').click()
    else: page.locator('.sidebar button', has_text='Settings').first.click()
    page.wait_for_timeout(800); page.get_by_role('button', name='Show the tutorial').click(); page.wait_for_timeout(800)
    print('tutorial from settings:', page.locator('.tour-card h3').inner_text()); page.get_by_role('button', name='Skip').click(); page.wait_for_timeout(500)
    print('skip closes:', page.locator('.tour').count() == 0)
    print('errors:', errs)
