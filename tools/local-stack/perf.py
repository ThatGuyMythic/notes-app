import time, json
from playwright.sync_api import sync_playwright
URL='http://localhost:4173/'
with sync_playwright() as p:
    b=p.chromium.launch()
    ctx=b.new_context(viewport={'width':412,'height':860},device_scale_factor=2,is_mobile=True,has_touch=True)
    page=ctx.new_page()
    cdp=ctx.new_cdp_session(page)
    page.add_init_script("""
      window.__long=[]; new PerformanceObserver(l=>{for(const e of l.getEntries()) window.__long.push(Math.round(e.duration))}).observe({type:'longtask',buffered:true});
    """)
    page.goto(URL)
    page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill('perf@example.com')
    page.get_by_placeholder('Password').fill('password123')
    page.get_by_placeholder('Username (friends add you by this)').fill('perf')
    page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea', timeout=20000)
    box=page.locator('.composer textarea')
    def send(t):
        if page.get_by_role('tab', name='Chat').count() and not page.locator('.composer textarea').count():
            page.get_by_role('tab', name='Chat').click()
        box.fill(t); box.press('Enter')
    send('#work'); page.wait_for_timeout(300)
    for i in range(25):
        send(f'work *note {i}\nfirst line of note {i}')
    page.wait_for_timeout(3000)
    for i in range(60):
        send(f'work\nmessage number {i} with some text')
        page.wait_for_timeout(30)
    page.wait_for_timeout(6000)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 6})
    cdp.send('Network.enable'); cdp.send('Network.emulateNetworkConditions', {'offline':False,'latency':200,'downloadThroughput':200000,'uploadThroughput':100000})
    page.evaluate('window.__long=[]')
    # we are in folder work (switched by last message). time typing + send
    if page.get_by_role('tab', name='Chat').count(): page.get_by_role('tab', name='Chat').click()
    page.wait_for_timeout(1000)
    t=time.time(); send('timing test A'); page.locator('.bubble', has_text='timing test A').wait_for(); print('send->bubble', round(time.time()-t,2))
    page.wait_for_timeout(4000)
    t=time.time(); page.get_by_role('tab', name='Notes').click(); page.locator('.sticky').first.wait_for(); print('switch notes', round(time.time()-t,2))
    t=time.time(); page.locator('.sticky', has_text='note 3').first.click(); page.locator('.top h1', has_text='note 3').wait_for(); print('open note', round(time.time()-t,2))
    t=time.time(); send('timing test B'); page.locator('.bubble', has_text='timing test B').wait_for(); print('send in note', round(time.time()-t,2))
    t=time.time(); page.locator('.bubble', has_text='timing test B').dispatch_event('contextmenu'); page.locator('.sheet').wait_for(); print('hold menu', round(time.time()-t,2))
    page.wait_for_timeout(5000)
    print('long tasks ms:', page.evaluate('window.__long'))
    print('outbox:', page.evaluate("new Promise(r=>{const q=indexedDB.open('notes-app');q.onsuccess=()=>{const t=q.result.transaction('outbox').objectStore('outbox').count();t.onsuccess=()=>r(t.result)}})"))
    b.close()
