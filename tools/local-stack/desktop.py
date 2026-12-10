import time
from playwright.sync_api import sync_playwright
errs=[]
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1440,'height':900}); page=ctx.new_page()
    page.on('pageerror', lambda e: errs.append(str(e)[:200])); page.on('console', lambda m: m.type=='error' and errs.append(m.text[:200]))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('desk@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('desk'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    box=page.locator('.composer textarea')
    for t in ['#work', '#ideas', 'work #clients']:
        box.fill(t); box.press('Enter'); page.wait_for_timeout(300)
    for i,t in enumerate(['budget','plan','travel','recipes','books','gym','taxes']):
        box.fill(f'work *{t}\nfirst line of {t}'); box.press('Enter'); page.wait_for_timeout(250)
    page.wait_for_timeout(500); page.screenshot(path='/tmp/stack/shots/d1-home.png')
    page.locator('.tree-name', has_text='work').click(); page.wait_for_timeout(600)
    if page.get_by_role('tab', name='Notes').count(): page.get_by_role('tab', name='Notes').click()
    page.wait_for_timeout(500)
    before=page.locator('.sticky-grid .sticky:not(.add) .sticky-title').all_inner_texts()
    page.screenshot(path='/tmp/stack/shots/d2-grid.png')
    # drag the first sticky onto the fourth position
    a=page.locator('.sticky-grid .sticky:not(.add)').nth(0).bounding_box(); c=page.locator('.sticky-grid .sticky:not(.add)').nth(3).bounding_box()
    page.mouse.move(a['x']+a['width']/2, a['y']+a['height']/2); page.mouse.down(); page.wait_for_timeout(350)
    for k in range(1,11):
        page.mouse.move(a['x']+a['width']/2+(c['x']-a['x'])*k/10, a['y']+a['height']/2+(c['y']-a['y'])*k/10); page.wait_for_timeout(30)
    page.screenshot(path='/tmp/stack/shots/d3-dragging.png')
    page.mouse.up(); page.wait_for_timeout(800)
    after=page.locator('.sticky-grid .sticky:not(.add) .sticky-title').all_inner_texts()
    print('before', before); print('after ', after)
    print('screen still folder:', page.locator('.top h1').inner_text())
    page.reload(); page.wait_for_timeout(2500)
    if page.get_by_role('tab', name='Notes').count(): page.get_by_role('tab', name='Notes').click(); page.wait_for_timeout(400)
    print('after reload', page.locator('.sticky-grid .sticky:not(.add) .sticky-title').all_inner_texts())
    # click opens; right-click menu
    page.locator('.sticky-grid .sticky', has_text='plan').click(button='right'); page.wait_for_timeout(400)
    print('right-click menu:', page.locator('.sheet .action').all_inner_texts()); page.keyboard.press('Escape'); page.wait_for_timeout(300)
    page.locator('.sticky-grid .sticky', has_text='plan').click(); page.wait_for_timeout(600)
    box=page.locator('.composer textarea'); box.fill('second line here'); box.press('Enter'); page.wait_for_timeout(500)
    print('replies in note after plain message:', page.locator('.reply').count())
    box.fill('ideas\nsent elsewhere'); box.press('Enter'); page.wait_for_timeout(500)
    print('replies after sending elsewhere:', page.locator('.reply').count())
    page.screenshot(path='/tmp/stack/shots/d4-note.png')
    page.locator('.bubble').first.click(button='right'); page.wait_for_timeout(400); page.screenshot(path='/tmp/stack/shots/d5-menu.png')
    b.close()
print('errors', errs)
