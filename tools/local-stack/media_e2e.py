import time, subprocess, json
from playwright.sync_api import sync_playwright
URL='http://localhost:4173/'
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
errors=[]
with sync_playwright() as p:
    b=p.chromium.launch()
    ctx=b.new_context(viewport={'width':412,'height':860},device_scale_factor=2)
    page=ctx.new_page()
    page.on('console', lambda m: m.type=='error' and errors.append(m.text[:200]))
    page.on('pageerror', lambda e: errors.append(str(e)[:200]))
    page.goto(URL)
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('pics@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('pics'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    box=page.locator('.composer textarea')
    box.fill('#trips'); box.press('Enter'); page.wait_for_timeout(800)
    box.fill('trips *beach'); box.press('Enter'); page.wait_for_timeout(800)
    box.fill('beach'); box.press('Enter'); page.wait_for_timeout(800)   # opens the note
    print('screen:', page.locator('.top h1').inner_text())
    page.locator('input[type=file]').set_input_files(['/tmp/stack/fixtures/beach.jpg','/tmp/stack/fixtures/Screenshot_2026.png','/tmp/stack/fixtures/clip.webm'])
    page.wait_for_timeout(400)
    print('picked:', page.locator('.picked-item').count())
    page.screenshot(path='/tmp/stack/shots/m1-picked.png')
    box.fill('sunny day'); t=time.time(); box.press('Enter')
    page.locator('.bubble.media').wait_for(); print('bubble shown after', round(time.time()-t,2),'s')
    page.wait_for_timeout(500); page.screenshot(path='/tmp/stack/shots/m2-sent.png')
    for i in range(90):
        st=psql("select string_agg(status, ',') from media")
        if st and all(x=='ready' for x in st.split(',')) and len(st.split(','))==3: break
        time.sleep(1)
    print('ready after', round(time.time()-t,1),'s:', st)
    print('rows:', psql("select type||':'||width||'x'||height||':lossless='||lossless||':'||coalesce(duration_ms,0)||':'||array_to_string(array(select jsonb_object_keys(display) order by 1),'/')||':disp='||display_bytes from media order by position"))
    import os
    objs=sorted(os.path.relpath(os.path.join(r,f),'/tmp/stack/s3data') for r,_,fs in os.walk('/tmp/stack/s3data') for f in fs if not f.endswith('._S3rver_metadata.json') and 'object' not in f)
    print('stored files:', len(objs))
    page.wait_for_timeout(1500); page.screenshot(path='/tmp/stack/shots/m3-ready.png')
    # viewer
    page.locator('.media-tile').first.click(); page.wait_for_timeout(1200)
    page.screenshot(path='/tmp/stack/shots/m4-viewer.png')
    page.get_by_role('button', name='Close').click(); page.wait_for_timeout(400)
    # second device sees the photos (downloaded through signed links)
    ctx2=b.new_context(viewport={'width':412,'height':860},device_scale_factor=2); p2=ctx2.new_page()
    p2.on('console', lambda m: m.type=='error' and errors.append('dev2:'+m.text[:200]))
    p2.goto(URL); p2.get_by_placeholder('Email').fill('pics@example.com'); p2.get_by_placeholder('Password').fill('password123'); p2.locator('form button.primary').click()
    p2.wait_for_selector('.composer textarea'); p2.wait_for_timeout(2000)
    b2=p2.locator('.composer textarea'); b2.fill('beach'); b2.press('Enter'); p2.wait_for_timeout(3000)
    loaded=p2.evaluate("[...document.querySelectorAll('.media-tile img')].filter(i=>i.complete&&i.naturalWidth>0).map(i=>i.naturalWidth)")
    print('device2 images loaded (widths):', loaded)
    p2.screenshot(path='/tmp/stack/shots/m5-device2.png')
    # offline on device 2: still visible after reload (cached)
    ctx2.set_offline(True); p2.reload(); p2.wait_for_timeout(2500)
    p2.screenshot(path='/tmp/m_off.png'); b2=p2.locator('.composer textarea'); b2.fill('beach'); b2.press('Enter'); p2.wait_for_timeout(2500)  # reopens at home: go back to the folder
    loaded_off=p2.evaluate("[...document.querySelectorAll('.media-tile img')].filter(i=>i.complete&&i.naturalWidth>0).length")
    print('device2 offline images shown:', loaded_off)
    ctx2.set_offline(False)
    # delete the bubble -> files removed from storage
    page.locator('.bubble.media').dispatch_event('contextmenu'); page.wait_for_timeout(400)
    page.get_by_role('button', name='Delete').click(); page.wait_for_timeout(300)
    page.locator('.sheet .btn.danger').click()
    for i in range(30):
        n=psql('select count(*) from media_garbage'); 
        objs=[f for r,_,fs in os.walk('/tmp/stack/s3data') for f in fs if '_S3rver' not in f and 'object' not in f]
        if n=='0' and psql('select count(*) from media')=='0': break
        time.sleep(1)
    print('after delete: media rows', psql('select count(*) from media'), 'garbage', psql('select count(*) from media_garbage'))
    b.close()
print('errors:', errors[:8])
