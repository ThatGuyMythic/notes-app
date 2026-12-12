# Builder tool: time the transcript reader on files (needs `npx vite --port 5179` running).
import sys, json, os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch()
    for f in sys.argv[1:]:
        pg = b.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:300])); pg.on('console', lambda m: m.type == 'error' and errs.append(m.text[:300]))
        pg.goto('http://localhost:5179/tools/local-stack/ocr-harness.html' + ('?chat' if os.environ.get('CHAT') else ''))
        pg.set_input_files('#f', f)
        pg.wait_for_function('window.__result', timeout=1800000, polling=1000)
        r = pg.evaluate('window.__result')
        print(f"== {f.split('/')[-1]}: {r['ms']/1000:.1f}s  stats={r['stats']}  kind={r['result']['kind']} title={r['result'].get('title')}")
        for m in r['result']['messages']: print(f"   {m['side']:6} {('['+m['kind']+'] ') if m.get('kind') else ''}{m['text']}  ({round(m.get('confidence') or 0)})")
        if r.get('labels'): print('labels:', r['labels'])
        if r.get('odd'): print('odd:', r['odd'])
        if errs: print('errors:', errs[:3])
