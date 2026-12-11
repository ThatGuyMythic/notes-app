import time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
logs=[]
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860}); page=ctx.new_page()
    page.on('console', lambda m: logs.append(f'{m.type}: {m.text[:300]}')); page.on('pageerror', lambda e: logs.append('pageerror '+str(e)[:300]))
    cdp=ctx.new_cdp_session(page)
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('broken@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('brokenuser'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
    page.locator('input[type=file]').set_input_files(['/tmp/stack/fixtures/broken.jpg'])
    t=time.time(); page.locator('.composer textarea').press('Enter')
    for i in range(240):
        r=psql("select status||' '||display_bytes from (select * from media order by created_at desc limit 1) newest")
        j=page.evaluate("new Promise(r=>{const q=indexedDB.open('notes-app');q.onsuccess=()=>{const t=q.result.transaction('media_jobs').objectStore('media_jobs').getAll();t.onsuccess=()=>r(JSON.stringify(t.result))}})")
        if r.startswith('ready'): break
        if i%15==0: print(round(time.time()-t), r, j[:200])
        time.sleep(1)
    print('done after', round(time.time()-t,1), r)
    print('row:', psql("select mime||' '||width||'x'||height||' '||array_to_string(array(select jsonb_object_keys(display) order by 1),'/') from (select * from media order by created_at desc limit 1) newest"))
    page.wait_for_timeout(1500); page.screenshot(path='/tmp/stack/shots/broken.png')
    print('img shown:', page.evaluate("[...document.querySelectorAll('.media-tile img')].filter(i=>i.naturalWidth>0).length"))
    b.close()
print('\n'.join(logs[-10:]))
