import sys, time, subprocess, base64
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
SIZE = sys.argv[1]; phone = SIZE == 'phone'
VP = {'phone': {'width': 412, 'height': 860}, 'desktop': {'width': 1280, 'height': 860}}[SIZE]
s = int(time.time()*1000) % 10**7; U = f'lk{s}'
# a test picture
from PIL import Image
im = Image.new('RGB', (1800, 1200)); px = im.load()
for x in range(0, 1800, 4):
    for y in range(0, 1200, 4):
        c = (x * 255 // 1800, y * 255 // 1200, 160)
        for dx in range(4):
            for dy in range(4): px[x+dx, y+dy] = c
im.save('/tmp/e2e/pic.jpg', quality=90)
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport=VP, has_touch=phone, is_mobile=phone); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)[:150]))
    page.add_init_script("""(() => { window.__tones = 0; const o = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__tones++; return o.call(this); }; const b = AudioContext.prototype.createBufferSource; AudioContext.prototype.createBufferSource = function () { window.__tones++; return b.call(this); }; })()""")
    f2 = b.new_context().new_page(); f2.goto('http://localhost:4173/')
    f2.get_by_role('button', name='Create account').first.click()
    f2.get_by_placeholder('Email').fill(f'fr{s}@example.com'); f2.get_by_placeholder('Password').fill('password123')
    f2.get_by_placeholder('Username (friends add you by this)').fill(f'fr{s}'); f2.locator('form button.primary').click(); f2.wait_for_selector('.composer textarea'); f2.close()
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(f'{U}@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill(U); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1500)
    if page.locator('.tour-banner').count(): page.get_by_role('button', name='Close').first.click()
    tones = lambda: page.evaluate('window.__tones')
    t0 = tones(); box = page.locator('.composer textarea'); box.fill('hello sound'); box.press('Enter'); page.wait_for_timeout(800)
    print('send made a sound:', tones() > t0)
    t1 = tones(); page.locator('[data-tour="create"]').click(); page.wait_for_timeout(300)
    print('button tap made a sound:', tones() > t1)
    page.keyboard.press('Escape'); page.wait_for_timeout(300)
    if page.locator('.sheet').count(): page.locator('.sheet-backdrop').click(position={'x': 10, 'y': 10})
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Settings').click()
    else: page.locator('.sidebar button', has_text='Settings').first.click()
    page.wait_for_timeout(800)
    page.get_by_role('button', name='Large', exact=True).click(); page.wait_for_timeout(500)
    print('text size large ->', page.evaluate("document.documentElement.style.fontSize"))
    page.locator('input[aria-label="Any highlight colour"]').fill('#e0245e'); page.wait_for_timeout(500)
    page.locator('input[aria-label="Any background colour"]').fill('#fde7c9'); page.wait_for_timeout(500)
    print('highlight / background ->', page.evaluate("[getComputedStyle(document.documentElement).getPropertyValue('--accent'), getComputedStyle(document.documentElement).getPropertyValue('--bg')]"))
    page.locator('.settings input[type=file][accept="image/*"]').set_input_files('/tmp/e2e/pic.jpg'); page.wait_for_timeout(2500)
    print('picture set:', page.evaluate("document.documentElement.hasAttribute('data-chat-image')"), '| thumbnail:', page.locator('.bg-thumb').count())
    page.screenshot(path=f'/tmp/e2e/look_settings_{SIZE}.png', full_page=True)
    # sounds section
    print('sound choices:', page.locator('.sound-row').all_inner_texts()[:3])
    page.get_by_text('Button sounds').click(); page.wait_for_timeout(500)
    t2 = tones(); page.get_by_role('button', name='Normal', exact=True).click(); page.wait_for_timeout(400)
    print('button sounds off -> silent tap:', tones() == t2)
    page.get_by_role('button', name='Large', exact=True).click(); page.wait_for_timeout(300)
    page.wait_for_timeout(1500)
    st = psql(f"select prefs->>'textSize', prefs->>'accent', prefs->>'bgColor', length(prefs->>'bgImage'), prefs->'sounds'->>'buttons' from public.settings where user_id=(select id from public.profiles where username='{U}')")
    print('saved to account:', st)
    # receive: someone else's message lands in this account's main chat
    uid = psql(f"select id from public.profiles where username='{U}'"); other = psql(f"select id from public.profiles where username <> '{U}' limit 1")
    ver = psql(f"select v.id from public.note_versions v join public.notes n on n.id=v.note_id join public.folders f on f.id=n.folder_id where f.owner_id='{uid}' and n.is_central and f.is_main limit 1")
    page.evaluate("document.activeElement && document.activeElement.blur()")
    if phone: page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Chat').click()
    else: page.locator('.sidebar button', has_text='Chat').first.click()
    page.wait_for_timeout(1000); page.screenshot(path=f'/tmp/e2e/look_chat_{SIZE}.png')
    t3 = tones()
    r = subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-c', f"""begin; select set_config('request.jwt.claims', '{{"sub":"{other}","role":"authenticated"}}', true); insert into public.entries (version_id, author_id, side, type, body) values ('{ver}', '{other}', 'left', 'text', 'hi from a friend'); commit;"""], capture_output=True, text=True)
    print('  inserted as a friend:', 'INSERT 0 1' in r.stdout, r.stderr.strip()[:150])
    got = False
    for i in range(40):
        page.wait_for_timeout(1000)
        if tones() > t3: got = True; break
    print('received sound played:', got, f'(after ~{i+1}s)')
    print('errors:', errs)
