# Makes test pictures for transcripts: phone texting screenshots (light and dark), a page of
# text, and a screen recording that scrolls through a long conversation.
import subprocess, sys
from PIL import Image, ImageDraw, ImageFont
F = '/usr/share/fonts/opentype/inter/Inter-Regular.otf'
FB = '/usr/share/fonts/opentype/inter/Inter-SemiBold.otf'
W = 1170
font = ImageFont.truetype(F, 50); small = ImageFont.truetype(F, 34); bold = ImageFont.truetype(FB, 46)
CONVO = [
    ('left', 'Hey are you still coming to the cabin this weekend?'),
    ('right', 'Yes! I can leave Friday after work'),
    ('left', 'Perfect. Can you bring the cooler and some firewood'),
    ('right', 'Sure thing. Should I grab ice too?'),
    ('left', 'Yes please, two bags'),
    ('right', 'Got it. See you around 7'),
    ('left', 'Drive safe, the road is icy near the bridge'),
    ('right', 'Thanks for the heads up'),
    ('left', 'Also the door code is 4471'),
    ('right', 'Saved it. Can not wait'),
]

def wrap(text, maxw, f):
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if f.getlength(t) <= maxw: cur = t
        else: lines.append(cur); cur = w
    lines.append(cur); return lines

def draw_convo(msgs, dark, height=None, status=True):
    bg = (0, 0, 0) if dark else (255, 255, 255)
    grey = (38, 38, 41) if dark else (233, 233, 235)
    ink = (255, 255, 255) if dark else (0, 0, 0)
    blue = (11, 132, 255)
    blocks = []
    y = 360
    for side, text in msgs:
        lines = wrap(text, 640, font)
        h = len(lines) * 62 + 44
        blocks.append((side, lines, y, h)); y += h + 26
    total = height or max(2532, y + 260)
    im = Image.new('RGB', (W, total), bg); d = ImageDraw.Draw(im)
    if status:
        d.text((90, 40), '9:41', font=bold, fill=ink); d.text((W - 230, 40), '87%', font=bold, fill=ink)
        d.text((W // 2 - 50, 160), 'Sam', font=bold, fill=ink)
        d.text((W // 2 - 150, 270), 'Today 3:02 PM', font=small, fill=(140, 140, 145))
    for side, lines, y0, h in blocks:
        tw = max(font.getlength(l) for l in lines) + 64
        x0 = 40 if side == 'left' else W - 40 - tw
        d.rounded_rectangle([x0, y0, x0 + tw, y0 + h], radius=44, fill=grey if side == 'left' else blue)
        for i, l in enumerate(lines):
            d.text((x0 + 32, y0 + 20 + i * 62), l, font=font, fill=(ink if side == 'left' else (255, 255, 255)))
    last = blocks[-1]
    if last[0] == 'right': d.text((W - 210, last[2] + last[3] + 8), 'Delivered', font=small, fill=(140, 140, 145))
    if status:
        d.rounded_rectangle([40, total - 150, W - 40, total - 60], radius=45, outline=(120, 120, 125), width=3)
        d.text((90, total - 130), 'iMessage', font=small, fill=(140, 140, 145))
    return im

out = sys.argv[1]
draw_convo(CONVO[:6], False).save(f'{out}/chat_light.png')
draw_convo(CONVO[:6], True).save(f'{out}/chat_dark.png')
# a page of text
page = Image.new('RGB', (1200, 1600), (250, 248, 240)); d = ImageDraw.Draw(page)
d.text((100, 120), 'Packing list for the cabin', font=bold, fill=(20, 20, 20))
y = 230
for para in ['Bring warm boots, two blankets and the big flashlight.', 'Firewood and ice are covered by Alex.', 'Leave the spare key under the blue pot by the door.']:
    for l in wrap(para, 1000, font): d.text((100, y), l, font=font, fill=(30, 30, 30)); y += 66
    y += 50
page.save(f'{out}/page.jpg', quality=90)
# a long conversation, scrolled through like a screen recording
long = draw_convo(CONVO, False, status=False)
long.save('/tmp/long_convo.png')
H = 1500
dist = long.height - H
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-loop', '1', '-i', '/tmp/long_convo.png', '-t', '7', '-r', '30',
    '-vf', f"crop={W}:{H}:0:'min({dist},max(0,(t-1)*{dist}/5))',format=yuv420p", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', f'{out}/scroll.mp4'], check=True)
print('made', long.height)
