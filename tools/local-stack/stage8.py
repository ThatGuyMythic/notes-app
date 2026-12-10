# Stage 8 checks: share-sheet quick capture (through the service worker), the Quick
# note shortcut, link previews and inline links, and the manifest.
import time, json, sys
from playwright.sync_api import sync_playwright
SIZE = sys.argv[1] if len(sys.argv) > 1 else 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport=VP); pg=ctx.new_page(); errs=[]
    pg.on('pageerror', lambda e: errs.append(str(e)))
    s=int(time.time()*1000)%10**7
    pg.goto('http://localhost:4173/')
    pg.get_by_role('button', name='Create account').first.click()
    pg.get_by_placeholder('Email').fill(f'cap{s}@example.com'); pg.get_by_placeholder('Password').fill('password123')
    pg.get_by_placeholder('Username (friends add you by this)').fill(f'cap{s}'); pg.locator('form button.primary').click()
    pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(1500)
    pg.evaluate("navigator.serviceWorker.ready"); pg.reload(); pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(1000)
    print('controlled by service worker:', pg.evaluate("!!navigator.serviceWorker.controller"))
    m=json.loads(pg.evaluate("fetch('/manifest.webmanifest').then(r=>r.text())"))
    print('manifest:', 'share_target' in m, [x['name'] for x in m.get('shortcuts',[])], len(m.get('screenshots',[])), m.get('launch_handler'))
    # what Android does when you pick Kitt in the share menu
    loc=pg.evaluate("""async () => {
      const f=new FormData(); f.append('title','Cool article'); f.append('text','worth reading'); f.append('url','https://example.com/story');
      const png=await (await fetch('/icon-192.png')).blob(); f.append('files', new File([png],'pic.png',{type:'image/png'}));
      const r=await fetch('/share-target',{method:'POST',body:f,redirect:'manual'});
      return r.type==='opaqueredirect' ? 'redirected' : r.status+' '+r.url;
    }""")
    print('share post:', loc)
    keys=pg.evaluate("caches.open('kitt-share').then(c=>c.keys()).then(k=>k.map(x=>new URL(x.url).pathname))")
    sid=[k for k in keys if k.endswith('/meta')][0].split('/')[2]
    pg.goto(f'http://localhost:4173/?share={sid}'); pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(1500)
    print('composer has:', repr(pg.locator('.composer textarea').input_value()), '| attached:', pg.locator('.composer .picked img, .picked-item, .composer-picked img').count(), '| toast:', pg.locator('.toast').all_inner_texts()[:1])
    print('share cache cleared:', pg.evaluate("caches.open('kitt-share').then(c=>c.keys()).then(k=>k.length)"))
    pg.screenshot(path=f'/tmp/s8_share_{SIZE}.png')
    pg.locator('.composer textarea').press('Enter'); pg.wait_for_timeout(1500)
    print('sent bubbles:', pg.locator('.bubble').count())
    # the Quick note shortcut
    pg.goto('http://localhost:4173/?capture=1'); pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(800)
    print('shortcut focuses composer:', pg.evaluate("document.activeElement && document.activeElement.tagName"))
    # inline links in bubbles
    box=pg.locator('.composer textarea'); box.fill('see https://example.org/page, ok'); box.press('Enter'); pg.wait_for_timeout(800)
    print('inline link:', pg.locator('a.inline-url').last.get_attribute('href'))
    print('errors:', errs[:3])
    b.close()
