# Screenshots of the main screens at phone and desktop size (the look check).
import time, sys
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, vp in [('phone', {'width': 412, 'height': 860}), ('desktop', {'width': 1280, 'height': 820})]:
        for theme in ['light', 'dark']:
            page = b.new_page(viewport=vp, color_scheme=theme); errs = []
            page.on('pageerror', lambda e: errs.append(str(e)))
            page.goto('http://localhost:4173/')
            s = int(time.time() * 1000) % 10**8
            page.get_by_role('button', name='Create account').first.click()
            page.get_by_placeholder('Email').fill(f'look{s}@example.com'); page.get_by_placeholder('Password').fill('password123')
            page.get_by_placeholder('Username (friends add you by this)').fill(f'look{s}'); page.locator('form button.primary').click()
            page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1000)
            box = page.locator('.composer textarea')
            for t in ['#trip', '#work', '#recipes', '#garden', 'trip *flights\nbook them', 'trip *packing\nsocks', 'trip *hotels\nnear the beach', 'hello there', 'trip ideas: go hiking']:
                box.fill(t); box.press('Enter'); page.wait_for_timeout(500)
            page.screenshot(path=f'/tmp/look_home_{name}_{theme}.png')
            page.evaluate("document.activeElement && document.activeElement.blur()")
            if name == 'phone': page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text='Folders').click()
            else: page.locator('.sidebar button', has_text='Folders').first.click()
            page.wait_for_timeout(900)
            page.screenshot(path=f'/tmp/look_folders_{name}_{theme}.png')
            page.locator('.row-title').get_by_text('trip', exact=True).click(); page.wait_for_timeout(900); page.screenshot(path=f'/tmp/look_trip_{name}_{theme}.png')
            page.locator('.sticky', has_text='packing').click(button='right'); page.wait_for_timeout(400)
            page.locator('.sheet button', has_text='Color').click(); page.wait_for_timeout(500)
            page.screenshot(path=f'/tmp/look_colors_{name}_{theme}.png')
            page.locator('.swatch').nth(3).click(); page.wait_for_timeout(700)
            page.screenshot(path=f'/tmp/look_folder_{name}_{theme}.png')
            print(name, theme, 'errors:', errs[:3])
            page.close()
    b.close()
