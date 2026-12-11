# Stage 5 checks (phone and desktop): @date lines, date chips, calendar, inline links with boxes, backlinks.
import time, subprocess, sys
from playwright.sync_api import sync_playwright
def psql(q): return subprocess.run(['psql','-h','/tmp/stack','-p','54322','-U','postgres','-d','postgres','-tAc',q],capture_output=True,text=True).stdout.strip()
sizes = [('phone',{'width':412,'height':860}),('desk',{'width':1280,'height':800})]
with sync_playwright() as p:
    b=p.chromium.launch()
    for name,vp in sizes:
        page=b.new_page(viewport=vp)
        errs=[]; page.on('pageerror', lambda e: errs.append(str(e)))
        page.goto('http://localhost:4173/')
        page.get_by_role('button', name='Create account').first.click(); s=int(time.time()*1000)%10**8
        page.get_by_placeholder('Email').fill(f'c{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
        page.get_by_placeholder('Username (friends add you by this)').fill(f'c{s}'); page.locator('form button.primary').click()
        page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
        box=page.locator('.composer textarea')
        def send(t, wait=900):
            box.fill(t); box.press('Enter'); page.wait_for_timeout(wait)
        send('#work'); send('work *trip')   # creates note in work, maybe opens
        send('trip\nflights booked\n@12/20-12/27\n@12/19 6pm remind')
        print(name,'reply:', page.locator('.reply').last.inner_text().split('\n')[0][:160])
        send('trip')
        print(name,'date chips:', page.locator('.date-chip').all_inner_texts())
        # inline link via typing: "see " then "#"
        box.click(); box.type('see ')
        box.type('#'); page.wait_for_timeout(300)
        print(name,'link box:', page.locator('.name-box-title').inner_text() if page.locator('.name-box-title').count() else None)
        page.locator('.name-box input.field').first.fill('ideas box'); page.wait_for_timeout(200)
        print(name,'status:', page.locator('.box-status').inner_text())
        page.locator('.name-box input.field').first.press('Enter'); page.wait_for_timeout(200)
        box.type('and '); box.type('*'); page.wait_for_timeout(300)
        page.locator('.name-box input.field').nth(1).fill('packing'); page.locator('.name-box input.field').nth(1).press('Enter'); page.wait_for_timeout(200)
        box.type('on '); box.type('@'); page.wait_for_timeout(300)
        page.locator('.name-box input.field').first.fill('dec 24 9am'); page.locator('.name-box input.field').first.press('Enter'); page.wait_for_timeout(200)
        print(name,'composer text:', box.input_value(), '| drafts:', page.locator('.link-draft').all_inner_texts())
        box.press('Enter'); page.wait_for_timeout(1200)
        print(name,'reply2:', page.locator('.reply').last.inner_text().split('\n')[0][:200] if page.locator('.reply').count() else '(no reply: landed here)')
        print(name,'chips in bubble:', page.locator('.bubble .link-chip').all_inner_texts())
        page.screenshot(path=f'/tmp/s5_note_{name}.png')
        # open the new note via chip, see backlinks
        page.locator('.bubble .link-chip', has_text='packing').first.click(); page.wait_for_timeout(700)
        print(name,'opened:', page.locator('.top h1').inner_text(), '| backlinks:', page.locator('.backlinks').inner_text().replace('\n',' ') if page.locator('.backlinks').count() else None)
        page.get_by_role('button', name='Back').click(); page.wait_for_timeout(500)
        # date chip -> calendar
        page.locator('.bubble .link-chip.date').first.click(); page.wait_for_timeout(800)
        print(name,'calendar title:', page.locator('.cal-nav h2').inner_text(), '| list:', page.locator('.cal-item').all_inner_texts()[:2])
        page.screenshot(path=f'/tmp/s5_cal_{name}.png')
        page.locator('.cal-day', has_text='22').first.click(); page.wait_for_timeout(300)
        print(name,'dec 22:', [t.split('\n')[0] for t in page.locator('.cal-item').all_inner_texts()])
        print(name,'server dates:', psql("select count(*) from public.note_dates"), '| folders:', psql("select string_agg(name, ',' order by name) from public.folders"))
        # search finds link text
        page.screenshot(path=f'/tmp/s5dbg_{name}.png'); (page.locator('.sidebar button', has_text='Chat').first.click() if page.locator('.sidebar').first.is_visible() else (page.get_by_role('button', name='Open menu').click(), page.locator('.nav-menu button', has_text='Chat').first.click())); page.wait_for_timeout(500)
        page.locator('input[placeholder="Search notes"]').fill('packing'); page.wait_for_timeout(700)
        print(name,'search:', [t.replace('\n',' | ')[:80] for t in page.locator('.result').all_inner_texts()])
        print(name,'errors:', errs)
        page.close()
    b.close()
