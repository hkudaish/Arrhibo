"""Generates demo-assets.js (base64 images / video / audio used by the admin "demo data" tool).
Run once: python scripts/gen-demo-assets.py   (needs Pillow + ffmpeg on PATH). The output is committed."""
import base64, io, json, math, os, random, subprocess, tempfile
from PIL import Image, ImageDraw, ImageFilter

W, H = 900, 675


def hexc(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def grad(c1, c2, vertical=True):
    im = Image.new('RGB', (W, H))
    px = im.load()
    for y in range(H):
        for x in range(W):
            t = (y / H) if vertical else (x / W)
            px[x, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
    return im


def scene(kind, seed, pal):
    r = random.Random(seed)
    a, b, c = map(hexc, pal)
    im = grad(a, b, seed % 2 == 0)
    d = ImageDraw.Draw(im, 'RGBA')
    if kind == 'zaffat':  # stage lights: fans of rays + arcs
        for i in range(14):
            ang = -math.pi / 2 + (i - 7) * 0.16
            x2 = W / 2 + math.cos(ang) * 900
            y2 = H + math.sin(ang) * 900
            d.polygon([(W / 2, H + 20), (x2 - 30, y2), (x2 + 30, y2)], fill=c + (38,))
        for k in range(5):
            d.ellipse([W / 2 - 80 - k * 70, H - 120 - k * 50, W / 2 + 80 + k * 70, H + 120 + k * 50], outline=c + (120,), width=3)
    elif kind == 'wedding-prep':  # bokeh lights + arch
        for _ in range(70):
            x, y, s = r.randint(0, W), r.randint(0, H), r.randint(10, 60)
            d.ellipse([x - s, y - s, x + s, y + s], fill=c + (r.randint(30, 110),))
        d.arc([W * .15, H * .1, W * .85, H * 1.3], 180, 360, fill=c + (230,), width=14)
    elif kind == 'wedding-cards':  # ornate nested frames
        for k in range(6):
            d.rounded_rectangle([60 + k * 26, 50 + k * 22, W - 60 - k * 26, H - 50 - k * 22], radius=30, outline=c + (230 - k * 25,), width=4)
        d.ellipse([W / 2 - 60, H / 2 - 60, W / 2 + 60, H / 2 + 60], outline=c + (255,), width=5)
    elif kind == 'e-invitations':  # phone + qr-like blocks
        d.rounded_rectangle([W / 2 - 150, 50, W / 2 + 150, H - 50], radius=40, fill=(255, 255, 255, 235), outline=c + (255,), width=6)
        for i in range(9):
            for j in range(9):
                if r.random() > .45:
                    x0, y0 = W / 2 - 108 + i * 24, 210 + j * 24
                    d.rectangle([x0, y0, x0 + 20, y0 + 20], fill=a + (255,))
        d.rounded_rectangle([W / 2 - 100, 100, W / 2 + 100, 160], radius=14, fill=c + (255,))
    elif kind == 'flowers':  # petals
        for cx, cy, R in [(W * .3, H * .5, 150), (W * .68, H * .42, 120), (W * .55, H * .72, 90)]:
            for k in range(9):
                ang = math.radians(k * 40)
                px, py = cx + math.cos(ang) * R * .55, cy + math.sin(ang) * R * .55
                d.ellipse([px - R * .38, py - R * .38, px + R * .38, py + R * .38], fill=c + (170,))
            d.ellipse([cx - R * .22, cy - R * .22, cx + R * .22, cy + R * .22], fill=(250, 210, 90, 255))
        d.line([(W * .3, H * .5), (W * .3, H)], fill=(40, 110, 70, 255), width=8)
    elif kind == 'chocolate':  # truffles in rows
        for row in range(4):
            for col in range(7):
                x, y, s = 70 + col * 125 + (row % 2) * 60, 90 + row * 150, 48
                d.ellipse([x - s, y - s, x + s, y + s], fill=c + (255,))
                d.ellipse([x - s * .6, y - s * .7, x - s * .1, y - s * .2], fill=(255, 255, 255, 70))
    elif kind == 'dresses':  # flowing silk curves
        for k in range(16):
            pts = [(x, H * .5 + math.sin(x / 90 + k * .4 + seed) * (60 + k * 9) + k * 8) for x in range(0, W + 20, 20)]
            d.line(pts, fill=c + (90,), width=5)
    return im.filter(ImageFilter.GaussianBlur(0.6))


PAL = {  # (bg1, bg2, accent)
    'zaffat': [('#0b2a3a', '#14566b', '#f3cf7a'), ('#2a0f3a', '#6b2a6b', '#ffd9a0'), ('#0f2a22', '#1f6b52', '#f1e2a3')],
    'wedding-prep': [('#3a1230', '#a0456b', '#ffe3b5'), ('#14203f', '#3d5a9e', '#f7d9ff'), ('#2f1d12', '#9b6b3d', '#ffeccc')],
    'wedding-cards': [('#f6ecd9', '#e6d2a8', '#8a6a2b'), ('#eef3fb', '#c7d8f2', '#2b4f8a'), ('#faeee9', '#f0c9bd', '#9b3d4a')],
    'e-invitations': [('#123a74', '#3d7bd6', '#ffd36b'), ('#0f3d2e', '#2a8a66', '#f3d98a'), ('#4a1a66', '#8a4fd6', '#ffe08a')],
    'flowers': [('#e9f4ea', '#c6e3cf', '#e0507a'), ('#fdf1ea', '#f2cdbd', '#c93f5b'), ('#eef2fb', '#c9d6f2', '#8a5fd6')],
    'chocolate': [('#f4e4cc', '#d9b98a', '#4a2c1a'), ('#2b1a12', '#5e3a22', '#c9893f'), ('#f7e9ee', '#e8c3d0', '#6b2f2f')],
    'dresses': [('#fbf4ee', '#ecd9cc', '#b88a6a'), ('#f3e9f6', '#d9c3e6', '#7a4f9b'), ('#eef3f6', '#cfdde6', '#4f7a9b')],
}
out = {'images': {}}
for kind, pals in PAL.items():
    out['images'][kind] = []
    for i, pal in enumerate(pals):
        buf = io.BytesIO()
        scene(kind, i + 3, pal).save(buf, 'WEBP', quality=62, method=6)
        out['images'][kind].append(base64.b64encode(buf.getvalue()).decode())

# a stand-alone "invitation card" design used by the demo events
card = Image.new('RGB', (800, 1100), hexc('#fbf6ea'))
d = ImageDraw.Draw(card, 'RGBA')
for k in range(5):
    d.rounded_rectangle([40 + k * 16, 40 + k * 16, 760 - k * 16, 1060 - k * 16], radius=24, outline=hexc('#b08a3e') + (255 - k * 40,), width=3)
for cx, cy in [(130, 130), (670, 130), (130, 970), (670, 970)]:
    for k in range(8):
        a = math.radians(k * 45)
        x, y = cx + math.cos(a) * 34, cy + math.sin(a) * 34
        d.ellipse([x - 20, y - 20, x + 20, y + 20], fill=hexc('#d9b565') + (160,))
d.ellipse([300, 380, 500, 580], outline=hexc('#b08a3e') + (255,), width=6)
d.ellipse([340, 420, 540, 620], outline=hexc('#b08a3e') + (255,), width=6)
buf = io.BytesIO()
card.save(buf, 'WEBP', quality=70)
out['card'] = base64.b64encode(buf.getvalue()).decode()

tmp = tempfile.mkdtemp()


def ff(*args):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *args], check=True)


v, a = os.path.join(tmp, 'v.mp4'), os.path.join(tmp, 'a.mp3')
ff('-f', 'lavfi', '-i', 'gradients=s=480x270:d=6:speed=0.04:c0=0f3d2e:c1=c9a24f:c2=123a74:nb_colors=3:rate=24',
   '-f', 'lavfi', '-i', 'aevalsrc=0.25*sin(2*PI*(392+196*floor(t*2))*t)*exp(-3*mod(t\,0.5)):d=6:s=44100',
   '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '32', '-preset', 'veryslow', '-c:a', 'aac', '-b:a', '40k', '-movflags', '+faststart', '-shortest', v)
ff('-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*(262+66*mod(floor(t*3)\,6))*t)*exp(-2.2*mod(t\,0.333)):d=12:s=44100', '-c:a', 'libmp3lame', '-b:a', '48k', a)
out['video'] = base64.b64encode(open(v, 'rb').read()).decode()
out['audio'] = base64.b64encode(open(a, 'rb').read()).decode()
kb = lambda s: len(s) * 3 // 4 // 1024
print('video KB', kb(out['video']), '| audio KB', kb(out['audio']), '| card KB', kb(out['card']), '| images KB', {k: [kb(x) for x in v] for k, v in out['images'].items()})
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'demo-assets.js'), 'w').write(
    "'use strict';\n// GENERATED by scripts/gen-demo-assets.py - synthetic placeholder media for the demo-data tool.\nmodule.exports = " + json.dumps(out) + ';\n')
