"""Builds public/brand/wm-tile.png: the logo repeated on a staggered (diamond) grid, alpha only.
The site tints it with the theme colour (see tokens.css, body::before), so only the SHAPE matters.
Usage: python scripts/make-watermark.py [path/to/logo.png]   (transparent PNG; default: public/logo-light.png)"""
import sys
from PIL import Image
src = sys.argv[1] if len(sys.argv) > 1 else 'public/logo-light.png'
logo = Image.open(src).convert('RGBA')
alpha = logo.getchannel('A').crop(logo.getchannel('A').getbbox())
W = 200; w = 72; h = round(alpha.height * w / alpha.width)
mark = alpha.resize((w, h), Image.LANCZOS)
tile = Image.new('L', (W, W), 0)
for cx, cy in [(W // 4, W // 4), (3 * W // 4, 3 * W // 4)]:   # two marks per tile = staggered grid
    tile.paste(mark, (cx - w // 2, cy - h // 2), mark)
out = Image.new('RGBA', (W, W), (0, 0, 0, 0)); out.putalpha(tile)
out.save('public/brand/wm-tile.png', optimize=True)
print('wrote public/brand/wm-tile.png from', src)
