# Makes the install-screen pictures in public/screenshots (Android shows them when installing).
import time
from playwright.sync_api import sync_playwright
def setup(pg, s):
    pg.goto('http://localhost:4173/')
    pg.get_by_role('button', name='Create account').first.click()
    pg.get_by_placeholder('Email').fill(f'shot{s}@example.com'); pg.get_by_placeholder('Password').fill('password123')
    pg.get_by_placeholder('Username (friends add you by this)').fill(f'shot{s}'); pg.locator('form button.primary').click()
    pg.wait_for_selector('.composer textarea'); pg.wait_for_timeout(1500)
    box=pg.locator('.composer textarea')
    for t in ['#Trip', '#Recipes', '#Work', '#Garden', '#Books', '#Ideas', 'Trip *Packing\n- passport\n- charger\n- sunscreen',
              'Recipes *Pancakes\n2 eggs, milk, flour', 'Pick up the dry cleaning', 'Call grandma on Sunday 📞', 'Trip flights land at 3pm']:
        box.fill(t); box.press('Enter'); pg.wait_for_timeout(450)
    pg.wait_for_timeout(5500)  # let the undo bar go
with sync_playwright() as p:
    b=p.chromium.launch()
    pg=b.new_page(viewport={'width':360,'height':720}, device_scale_factor=3); s=int(time.time()*1000)%10**7
    setup(pg, s)
    pg.screenshot(path='public/screenshots/phone-1.png')
    pg.get_by_role('button', name='Open menu').click(); pg.locator('.nav-menu button', has_text='Folders').click(); pg.wait_for_timeout(1200)
    pg.screenshot(path='public/screenshots/phone-2.png')
    pg2=b.new_page(viewport={'width':1280,'height':720}, device_scale_factor=1.5)
    setup(pg2, s+1)
    pg2.locator('.sidebar button', has_text='Folders').first.click(); pg2.wait_for_timeout(600)
    pg2.locator('.ft-name').get_by_text('Trip', exact=True).click(); pg2.wait_for_timeout(1200)
    pg2.screenshot(path='public/screenshots/wide-1.png')
    b.close()
