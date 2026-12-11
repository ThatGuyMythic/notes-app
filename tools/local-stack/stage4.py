# Stage 4 checks: ~title, version arrows, new version (blank/copy with a photo), delete version, search label.
import time, subprocess
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860}); page=ctx.new_page()
    errs=[]; page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    s=int(time.time())
    page.get_by_placeholder('Email').fill(f'v{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(f'v{s%100000}'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    box=page.locator('.composer textarea')
    def send(t, wait=900):
        box.fill(t); box.press('Enter'); page.wait_for_timeout(wait)
    send('#work'); send('work *spec\nfirst draft')
    send('~spec\nsecond draft')
    print('reply:', page.locator('.reply').last.inner_text().split('\n')[0])
    send('spec')  # opens the note
    print('screen:', page.locator('.top h1').inner_text()); page.screenshot(path='/tmp/s4dbg.png'); print('| tag:', page.locator('.ver-label').inner_text())
    print('bubbles v2:', page.locator('.bubble').all_inner_texts())
    page.get_by_role('button', name='Older version').click(); page.wait_for_timeout(500)
    print('tag:', page.locator('.ver-label').inner_text(), '| bar:', page.locator('.version-bar.old').count(), '| bubbles:', [t.split('\n')[0] for t in page.locator('.bubble').all_inner_texts()])
    send('add to v1')
    print('v1 bubbles now:', [t.split('\n')[0] for t in page.locator('.bubble').all_inner_texts()])
    # photo into v1, then copy v1
    page.locator('input[type=file]').set_input_files(['/tmp/stack/fixtures/beach.jpg']); page.wait_for_timeout(300)
    send('pic', 1500)
    for i in range(60):
        if psql("select string_agg(status, ',') from media") == 'ready': break
        time.sleep(1)
    page.get_by_role('button', name='New version').click(); page.wait_for_timeout(300)
    page.locator('.sheet button, .actions button', has_text='Copy v1').first.click(); page.wait_for_timeout(1200)
    print('after copy tag:', page.locator('.ver-label').inner_text(), '| bubbles:', [t.split('\n')[0] for t in page.locator('.bubble').all_inner_texts()])
    for i in range(60):
        st=psql("select string_agg(status, ',' order by created_at) from media")
        if st == 'ready,ready': break
        time.sleep(1)
    print('media rows:', st)
    import os
    objs=[os.path.relpath(os.path.join(r,f),'/tmp/stack/s3data') for r,_,fs in os.walk('/tmp/stack/s3data') for f in fs if not f.endswith('_S3rver_metadata.json') and 'object' not in f]
    print('stored objects:', len(objs))
    page.screenshot(path='/tmp/s4_note.png')
    # delete the copy (v3)
    page.get_by_role('button', name='Note options').click(); page.wait_for_timeout(300)
    page.get_by_role('button', name='Delete v3 only').click(); page.wait_for_timeout(300)
    page.locator('button', has_text='Delete version').last.click(); page.wait_for_timeout(1500)
    print('after delete tag:', page.locator('.ver-label').inner_text(), '| bubbles:', [t.split('\n')[0] for t in page.locator('.bubble').all_inner_texts()])
    page.wait_for_timeout(3000)
    print('server versions:', psql("select string_agg(version_number||':'||is_current, ',' order by version_number) from note_versions v join notes n on n.id=v.note_id where n.title='spec'"))
    print('media rows after:', psql("select count(*) from media"), '| garbage:', psql("select count(*) from media_garbage"))
    # search shows the version
    page.get_by_role('button', name='Back').click(); page.wait_for_timeout(400)
    page.evaluate("document.activeElement && document.activeElement.blur()"); page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Chat').click(); page.wait_for_timeout(600)
    page.locator('input[placeholder="Search notes"]').fill('first draft'); page.wait_for_timeout(800)
    print('search:', page.locator('.result').first.inner_text().replace('\n',' | '))
    page.locator('.result').first.click(); page.wait_for_timeout(700)
    print('opened at:', page.locator('.ver-label').inner_text())
    send('undo')
    print('errors:', errs)
    b.close()
