from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':412,'height':860}); page=ctx.new_page()
    page.goto('http://localhost:4173/')
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('home@example.com'); page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('homeuser'); page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea'); page.wait_for_timeout(1200)
    box=page.locator('.composer textarea'); box.fill('#ideas'); box.press('Enter'); page.wait_for_timeout(1500)
    def menu(n):
        page.evaluate("document.activeElement && document.activeElement.blur()"); page.get_by_role('button', name='Open menu').click(); page.locator('.nav-menu button', has_text=n).click(); page.wait_for_timeout(400)
    menu('Settings'); page.select_option('#autoopen', label='ideas'); page.wait_for_timeout(2500)
    print('select value after save:', page.locator('#autoopen').input_value() != '')
    menu('Chat'); print('home label:', page.locator('.mode-label span').first.inner_text())
    page.reload(); page.wait_for_selector('.composer textarea'); page.wait_for_timeout(2000)
    print('after reload label:', page.locator('.mode-label span').first.inner_text())
    box=page.locator('.composer textarea'); box.fill('hello home'); box.press('Enter'); page.wait_for_timeout(800)
    print('after send screen:', page.locator('.top h1').all_inner_texts(), '| reply:', page.locator('.reply').last.inner_text() if page.locator('.reply').count() else None)
    b.close()
