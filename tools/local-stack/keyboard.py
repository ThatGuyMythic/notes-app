import re
# Pretend the keyboard takes the bottom 340px (as the app sees it) and check every
# text box that opens is above it.
import time
from playwright.sync_api import sync_playwright
KB = "window.__kbTest=340; window.dispatchEvent(new Event('kb-test'))"
def visible_above(pg, sel, label):
    el=pg.locator(sel).last; el.wait_for(timeout=8000)
    pg.evaluate(KB); pg.wait_for_timeout(450)
    el.focus(); pg.evaluate("document.activeElement.scrollIntoView({block:'nearest'})"); pg.wait_for_timeout(300)
    bb=el.bounding_box(); limit=pg.evaluate("innerHeight-340")
    ok = bb and bb['y']+bb['height'] <= limit+1 and bb['y']>=0
    print(f"{'OK ' if ok else 'BAD'} {label}: box bottom {round(bb['y']+bb['height']) if bb else None} / visible {limit}")
    pg.evaluate("window.__kbTest=0; window.dispatchEvent(new Event('kb-test'))")
with sync_playwright() as p:
    b=p.chromium.launch()
    for name,vp in [('phone',{'width':390,'height':760})]:
        pg=b.new_page(viewport=vp); s=int(time.time()*1000)%10**7
        pg.goto('http://localhost:4173/')
        pg.get_by_role('button', name='Create account').first.click()
        visible_above(pg,'input[placeholder="Display name"]','sign-up: display name')
        visible_above(pg,'form.auth button.primary','sign-up: button')
        pg.get_by_placeholder('Email').fill(f'kb{s}@example.com'); pg.get_by_placeholder('Password').fill('password123')
        pg.get_by_placeholder('Username (friends add you by this)').fill(f'kb{s}'); pg.locator('form button.primary').click()
        pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(1500)
        visible_above(pg,'.composer textarea','composer')
        box=pg.locator('.composer textarea'); box.fill('#trip'); box.press('Enter'); pg.wait_for_timeout(500)
        box.fill('trip *plan\nhello'); box.press('Enter'); pg.wait_for_timeout(500)
        pg.locator('[data-tour="create"]').click(); pg.wait_for_timeout(300); pg.locator('.sheet button').filter(has_text=re.compile('^Folder')).click(); visible_above(pg,'.name-box input.field','new folder box'); pg.keyboard.press('Escape')
        pg.evaluate("document.activeElement && document.activeElement.blur()")
        pg.get_by_role('button', name='Open menu').click(); pg.locator('.nav-menu button', has_text='Folders').click(); pg.wait_for_timeout(600)
        pg.locator('.folder-tile', has_text='trip').click(button='right'); pg.wait_for_timeout(300); pg.locator('.sheet button', has_text='Rename').click()
        visible_above(pg,'.sheet input.field','rename folder prompt'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
        pg.locator('.folder-tile', has_text='trip').click(); pg.wait_for_timeout(600)
        pg.locator('.sticky', has_text='plan').click(button='right'); pg.wait_for_timeout(300); pg.locator('.sheet button', has_text='Rename').click()
        visible_above(pg,'.sheet input.field','rename note prompt'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
        pg.locator('.sticky', has_text='plan').click(); pg.wait_for_timeout(700)
        pg.locator('.bubble', has_text='hello').click(button='right'); pg.wait_for_timeout(300); pg.locator('.sheet button', has_text='Edit').first.click(); pg.wait_for_timeout(400)
        visible_above(pg,'.bubble.editing textarea','editing a bubble'); pg.keyboard.press('Escape')
        pg.evaluate("document.activeElement && document.activeElement.blur()")
        pg.get_by_role('button', name='Open menu').click(); pg.locator('.nav-menu button', has_text='Links').click(); pg.wait_for_timeout(500)
        pg.locator('.chip-btn', has_text='New link').click(); visible_above(pg,'.sheet input','new link form (last field)'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
        pg.get_by_role('button', name='Open menu').click(); pg.locator('.nav-menu button', has_text='Friends').click(); pg.wait_for_timeout(500)
        visible_above(pg,'.add-friend input','add friend')
        pg.screenshot(path='/tmp/kb_last.png')
    b.close()
