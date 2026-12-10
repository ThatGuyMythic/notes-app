import time, json
from playwright.sync_api import sync_playwright
logs=[]; reqs=[]
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860}); page=ctx.new_page()
    page.on('console', lambda m: logs.append(f'{m.type}: {m.text[:300]}')); page.on('pageerror', lambda e: logs.append('pageerror '+str(e)[:300]))
    ctx.on('request', lambda r: ('functions' in r.url or 'r2.cloudflarestorage' in r.url) and reqs.append(f'{r.method} {r.url[:90]}'))
    ctx.on('requestfailed', lambda r: reqs.append(f'FAILED {r.method} {r.url[:70]} {r.failure}'))
    page.goto('http://localhost:4174/')
    page.get_by_placeholder('Email').fill('zz-claude-test@invalid.local'); page.get_by_placeholder('Password').fill('Test-pass-8231!')
    page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea', timeout=20000); page.wait_for_timeout(2500)
    page.locator('input[type=file]').set_input_files(['/tmp/stack/fixtures/clip720.webm','/tmp/stack/fixtures/beach.jpg'])
    page.locator('.composer textarea').press('Enter')
    for i in range(60):
        jobs=page.evaluate("new Promise(r=>{const q=indexedDB.open('notes-app');q.onsuccess=()=>{const t=q.result.transaction('media_jobs').objectStore('media_jobs').getAll();t.onsuccess=()=>r(JSON.stringify(t.result))}})")
        if i%5==0: print(i, jobs[:300])
        if jobs=='[]' and i>3: break
        time.sleep(2)
    page.wait_for_timeout(1000)
    b.close()
print('\n'.join(reqs[-20:])); print('\n'.join(logs[-15:]))
