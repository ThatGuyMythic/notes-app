import time
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860})
    a=ctx.new_page(); reqs=[]
    ctx.on('request', lambda r: '/rest/v1/' in r.url and reqs.append((time.time(), r.url.split('/rest/v1/')[1][:20])))
    a.goto('http://localhost:4173/')
    a.get_by_role('button', name='Create account').first.click()
    a.get_by_placeholder('Email').fill('tabs@example.com'); a.get_by_placeholder('Password').fill('password123')
    a.get_by_placeholder('Username (friends add you by this)').fill('tabs'); a.locator('form button.primary').click()
    a.wait_for_selector('.composer textarea'); a.wait_for_timeout(1500)
    bpage=ctx.new_page(); bpage.goto('http://localhost:4173/'); bpage.wait_for_selector('.composer textarea'); bpage.wait_for_timeout(1500)
    reqs.clear()
    t=time.time(); a.locator('.composer textarea').fill('#fromA'); a.locator('.composer textarea').press('Enter')
    bpage.locator('.reply, .row-title').first.wait_for(timeout=1) if False else None
    a.wait_for_timeout(2500)
    print('requests after one message (both tabs open):', len(reqs), sorted(set(x[1].split('?')[0] for x in reqs)))
    bpage.evaluate("document.activeElement.blur()"); bpage.get_by_role('button', name='Open menu').click(); bpage.locator('.nav-menu button', has_text='Folders').click()
    bpage.wait_for_timeout(500); print('tab B sees folders:', bpage.locator('.folder-grid').first.inner_text().replace(chr(10), ', '))
    b.close()
