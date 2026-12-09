import json, urllib.request, subprocess
from playwright.sync_api import sync_playwright
URL='http://localhost:4173/'
ANON=open('/tmp/stack/gateway.log').read().split('ANON_KEY=')[1].split()[0]
def api(path, method='GET', body=None, token=ANON):
    req=urllib.request.Request('http://localhost:54321'+path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={'apikey':ANON,'Authorization':'Bearer '+token,'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'null')

def login(page, email, pw='password123', signup=None):
    page.goto(URL)
    if signup:
        page.get_by_role('button', name='Create account').first.click()
    page.get_by_placeholder('Email').fill(email)
    page.get_by_placeholder('Password').fill(pw)
    if signup:
        page.get_by_placeholder('Username (friends add you by this)').fill(signup)
    page.locator('form button.primary').click()
    page.wait_for_selector('.composer textarea', timeout=15000)
    page.wait_for_timeout(1500)

def send(page, t):
    b=page.locator('.composer textarea'); b.fill(t); b.press('Enter'); page.wait_for_timeout(300)

with sync_playwright() as p:
    br=p.chromium.launch()
    A=br.new_context(viewport={'width':412,'height':860},device_scale_factor=2); pa=A.new_page()
    B=br.new_context(viewport={'width':412,'height':860},device_scale_factor=2); pb=B.new_page()
    login(pa,'carol@example.com',signup='carol')
    login(pb,'carol@example.com')
    A.set_offline(True); pa.evaluate("dispatchEvent(new Event('offline'))")
    send(pa,'#trip\npack bags')
    send(pb,'#Trip\nfrom phone B')
    pb.wait_for_timeout(1500)
    A.set_offline(False); pa.evaluate("dispatchEvent(new Event('online'))")
    pa.wait_for_timeout(3000)
    print('A reply:', pa.locator('.reply').last.inner_text())
    pa.screenshot(path='/tmp/stack/shots/20-conflict.png')
    pa.evaluate("document.activeElement.blur()"); pa.get_by_role('button',name='Open menu').click(); pa.locator('.nav-menu button',has_text='Folders').click(); pa.wait_for_timeout(800)
    print('A folders:', pa.locator('.row-title').all_inner_texts())
    # bob tries to read carol's data through the real API
    st, s = api('/auth/v1/signup','POST',{'email':'bob@example.com','password':'password123','data':{'username':'bob'}})
    bob=s['access_token']
    st, carol = api('/auth/v1/token?grant_type=password','POST',{'email':'carol@example.com','password':'password123'})
    ctok=carol['access_token']
    print('bob sees folders:', [f['name'] for f in api('/rest/v1/folders?select=name',token=bob)[1]])
    print('carol sees folders:', sorted(f['name'] for f in api('/rest/v1/folders?select=name',token=ctok)[1]))
    print('bob sees entries:', len(api('/rest/v1/entries?select=id',token=bob)[1]))
    cf=[f for f in api('/rest/v1/folders?select=id,name',token=ctok)[1] if f['name']=='Trip'][0]
    print('bob rename carol folder:', api('/rest/v1/rpc/apply_batch','POST',{'ops':[{'t':'folders','op':'update','row':{'id':cf['id'],'name':'pwned'}}]},token=bob))
    print('bob delete carol folder via REST:', api('/rest/v1/folders?id=eq.'+cf['id'],'DELETE',token=bob))
    print('carol folder now:', api('/rest/v1/folders?select=name&id=eq.'+cf['id'],token=ctok)[1])
    print('anon apply_batch:', api('/rest/v1/rpc/apply_batch','POST',{'ops':[]})[0])
    print('bob insert member row:', api('/rest/v1/folder_members','POST',{'folder_id':cf['id'],'user_id':s['user']['id']},token=bob)[0])
    br.close()
