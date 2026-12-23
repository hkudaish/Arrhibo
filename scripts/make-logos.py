"""Builds public/logo-light.png and public/logo-dark.png (white lockup on transparent background)
from the two supplied logo images. Usage: python scripts/make-logos.py <light-source.png> <dark-source.png>"""
import sys
import numpy as np
from PIL import Image

for src, out in [(sys.argv[1], 'public/logo-light.png'), (sys.argv[2], 'public/logo-dark.png')]:
    im = Image.open(src).convert('RGB')
    a = np.asarray(im).astype(float)
    lum = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
    alpha = np.clip((lum - 70) / (215 - 70), 0, 1)  # dark/blue background -> transparent, white artwork -> opaque
    ys, xs = np.where(alpha > 0.08)
    x0, y0, x1, y1 = xs.min() - 6, ys.min() - 6, xs.max() + 7, ys.max() + 7
    rgba = np.dstack([np.full(lum.shape, 255), np.full(lum.shape, 255), np.full(lum.shape, 255), alpha * 255]).astype('uint8')
    img = Image.fromarray(rgba, 'RGBA').crop((x0, y0, x1, y1))
    w, h = img.size
    img = img.resize((640, round(h * 640 / w)), Image.LANCZOS)
    img.save(out, optimize=True)
    print(out, im.size, (x0, y0, x1, y1), img.size)
