import sys, time, subprocess
from playwright.sync_api import sync_playwright, expect

URL = 'http://localhost:4173/'
def psql(q):
    return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()

errors = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 412, 'height': 860}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(URL)
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('alice@example.com')
    page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('alice')
    page.get_by_placeholder('Display name').fill('Alice')
    page.locator('form button.primary').click()
    page.wait_for_selector('.help', timeout=15000)
    page.screenshot(path='/tmp/stack/shots/01-home-empty.png')

    box = page.locator('.composer textarea')
    def menu(pg, name):
        pg.evaluate("document.activeElement && document.activeElement.blur()")
        pg.wait_for_timeout(100)
        pg.get_by_role('button', name='Open menu').click()
        pg.locator('.nav-menu button', has_text=name).click()
        pg.wait_for_timeout(400)

    def send(text):
        box.fill(text)
        box.press('Enter')
        page.wait_for_timeout(350)

    send('#ideas')
    send('#work\nkickoff on monday')
    send('work *plan\nstep one: outline')
    send('groceries\nmilk')           # not a name -> saved to main; home stays put (Dec 11 change)
    page.wait_for_timeout(300)
    assert page.locator('input[placeholder="Search notes"]').count() == 1, 'home should stay'
    send('ideas\nbuild a notes app')  # saved into ideas; home still stays
    page.wait_for_timeout(400)
    assert page.locator('input[placeholder="Search notes"]').count() == 1, 'home should stay'
    send('ideas')                      # just the name: opens it
    page.wait_for_timeout(600)
    page.screenshot(path='/tmp/stack/shots/02-after-switch.png')
    # we are now in folder "ideas"
    assert page.locator('.top h1').inner_text() == 'ideas', page.locator('.top h1').inner_text()
    page.get_by_role('tab', name='Chat').click()
    page.wait_for_timeout(300)
    send('a second thought')
    # checklist via typed dash -> list box
    box.fill('')
    box.type('-')
    page.wait_for_selector('.name-box')
    page.locator('.name-box input').fill('Groceries')
    page.locator('.name-box input').press('Enter')
    box.type('milk')
    box.press('Shift+Enter')
    box.type('- eggs')
    box.press('Enter')
    page.wait_for_timeout(400)
    page.screenshot(path='/tmp/stack/shots/03-folder-chat.png')

    # flip side and send
    page.get_by_role('button', name='Next bubble on the right. Tap to flip.').click()
    send('left side thought')
    # hold a bubble -> menu
    bub = page.locator('.bubble.text', has_text='a second thought')
    bub.dispatch_event('contextmenu')
    page.wait_for_selector('.sheet')
    page.wait_for_timeout(500)
    page.screenshot(path='/tmp/stack/shots/04-hold-menu.png')
    page.get_by_role('button', name='Merge into this').click()
    send('+ merged line')
    # toggle a checklist item
    page.get_by_role('button', name='Cross off milk').click()
    page.locator('.bubble.checklist').dispatch_event('contextmenu')
    page.wait_for_timeout(400)
    page.get_by_role('button', name='Merge into this').click()
    page.wait_for_timeout(300)
    box.fill('')
    box.type('-')
    page.wait_for_timeout(300)
    assert page.locator('.name-box').count() == 0, 'list-name box should not open while merging'
    box.type(' bread')
    box.press('Enter')
    page.wait_for_timeout(500)
    items = page.locator('.bubble.checklist .label').all_inner_texts()
    print('list items after merge:', items)
    assert items == ['milk', 'eggs', 'bread'], items
    page.wait_for_timeout(1500)
    page.screenshot(path='/tmp/stack/shots/05-merge-check.png')

    # back home, folders tab
    page.get_by_role('button', name='Back').click()
    page.wait_for_timeout(300)
    page.evaluate("document.activeElement && document.activeElement.blur()")
    page.wait_for_timeout(100)
    page.wait_for_timeout(400)
    page.get_by_role('button', name='Open menu').click()
    page.wait_for_timeout(450)
    page.screenshot(path='/tmp/stack/shots/06-nav-menu.png')
    page.locator('.nav-menu button', has_text='Folders').click()
    page.wait_for_timeout(400)
    page.screenshot(path='/tmp/stack/shots/07-folders.png')
    page.locator('.folder-grid >> text=work').first.click()
    page.wait_for_timeout(300)
    page.get_by_role('tab', name='Notes').click()
    for t in ['budget', 'ideas list', 'travel', 'recipes', 'books to read', 'gym']:
        page.get_by_role('button', name='New note').click()
        page.locator('.sheet input').fill(t)
        page.locator('.sheet input').press('Enter')
        page.wait_for_timeout(250)
        page.go_back()
        page.wait_for_timeout(250)
    page.locator('.sticky', has_text='travel').dispatch_event('contextmenu')
    page.wait_for_timeout(400)
    page.get_by_role('button', name='Pin to top').click()
    page.wait_for_timeout(500)
    page.screenshot(path='/tmp/stack/shots/08-work-folder.png')
    page.locator('.sticky', has_text='plan').first.click()
    page.wait_for_timeout(400)
    send('second step')
    page.screenshot(path='/tmp/stack/shots/09-note.png')

    # search
    menu(page, 'Chat')
    page.get_by_placeholder('Search notes').fill('step')
    page.wait_for_timeout(500)
    page.screenshot(path='/tmp/stack/shots/10-search.png')
    page.get_by_placeholder('Search notes').fill('')

    # wait for sync and check the server
    page.wait_for_timeout(2500)
    print('server folders:', psql("select string_agg(name, ',' order by name) from folders"))
    print('server entries:', psql("select string_agg(body, ' | ' order by created_at) from entries"))
    print('server items:', psql("select string_agg(text||':'||done, ',' order by position) from entry_items"))
    print('outbox left:', page.evaluate("new Promise(r=>{const q=indexedDB.open('notes-app');q.onsuccess=()=>{const t=q.result.transaction('outbox').objectStore('outbox').count();t.onsuccess=()=>r(t.result)}})"))

    # offline: write, reload offline, still there, then come back online
    ctx.set_offline(True)
    page.evaluate("window.dispatchEvent(new Event('offline'))")
    send('main\nwritten offline')
    page.wait_for_timeout(500)
    page.reload()  # reopens at home, which shows main's chat
    page.wait_for_selector('.composer textarea', timeout=15000)
    page.wait_for_timeout(800)
    page.screenshot(path='/tmp/stack/shots/11-offline-reload.png')
    assert page.locator('.bubble', has_text='written offline').count() == 1, 'offline bubble missing after reload'
    print('server has offline msg before reconnect:', psql("select count(*) from entries where body='written offline'"))
    ctx.set_offline(False)
    page.evaluate("window.dispatchEvent(new Event('online'))")
    page.wait_for_timeout(2500)
    print('server has offline msg after reconnect:', psql("select count(*) from entries where body='written offline'"))

    # second device sees everything
    ctx2 = b.new_context(viewport={'width': 412, 'height': 860}, device_scale_factor=2, is_mobile=True, has_touch=True)
    p2 = ctx2.new_page()
    p2.goto(URL)
    p2.get_by_placeholder('Email').fill('alice@example.com')
    p2.get_by_placeholder('Password').fill('password123')
    p2.locator('form button.primary').click()
    p2.wait_for_selector('.bubble', timeout=15000)
    p2.wait_for_timeout(1000)
    p2.screenshot(path='/tmp/stack/shots/12-second-device.png')
    print('device2 bubbles on home:', p2.locator('.bubble').count())

    # dark theme
    menu(page, 'Settings')
    page.get_by_role('button', name='Dark').click()
    page.wait_for_timeout(500)
    page.screenshot(path='/tmp/stack/shots/13-settings-dark.png')
    menu(page, 'Folders')
    page.locator('.folder-grid >> text=work').first.click()
    page.wait_for_timeout(600)
    page.screenshot(path='/tmp/stack/shots/14-dark-folder.png')
    b.close()
print('console errors:', errors)
