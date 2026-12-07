# Builds the Perqon mark: the symbol of brand/perqon-original.png on a transparent ground, recoloured
# with an iridescent gradient (violet, indigo, cyan, emerald, lime) that follows the shape.
# Run: python brand/make_logo.py   (writes public/logo.png, public/logo-128.png, brand/perqon-mark-1024.png)
import numpy as np
from PIL import Image, ImageFilter

SRC = 'brand/perqon-original.png'
BOX = (163, 245, 622, 719)          # symbol bounding box in the original
PAD = 40

im = Image.open(SRC).convert('RGB')
a = np.asarray(im).astype(np.float64)
x0, y0, x1, y1 = BOX
crop = a[y0:y1, x0:x1]
h, w, _ = crop.shape

# colour-to-alpha against white, soft edge
d = (255 - crop).max(axis=2)
alpha = np.clip((d - 8) / 44.0, 0, 1)
# original luminance gives the weave its depth
lum = crop @ np.array([0.299, 0.587, 0.114])
inside = alpha > 0.98
lo, hi = np.percentile(lum[inside], [4, 96])
ln = np.clip((lum - lo) / (hi - lo), 0, 1)

# where the original was violet (0) and where it was green (1)
r, g, b = crop[..., 0], crop[..., 1], crop[..., 2]
t_orig = np.clip((g - r + 40) / 140.0, 0, 1)
t_orig = np.asarray(Image.fromarray((t_orig * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(5))) / 255.0

yy, xx = np.mgrid[0:h, 0:w]
xn, yn = xx / (w - 1), yy / (h - 1)
# position on the gradient: mostly left to right as in the original, bent along the diagonal so every
# petal shifts colour end to end
u = 0.50 * xn + 0.22 * yn + 0.28 * t_orig + 0.0
u = np.clip((u - 0.10) / 0.78, 0, 1)

stops = [
    (0.00, (112, 48, 232)),   # violet
    (0.24, (98, 84, 240)),    # indigo
    (0.48, (36, 168, 226)),   # cyan
    (0.72, (30, 196, 140)),   # emerald
    (1.00, (150, 222, 60)),   # lime
]
def ramp(u):
    out = np.zeros(u.shape + (3,))
    for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
        m = (u >= p0) & (u <= p1)
        f = ((u - p0) / (p1 - p0))[m, None]
        out[m] = np.array(c0) * (1 - f) + np.array(c1) * f
    return out
col = ramp(u)

# depth from the original shading, plus a soft sheen band across the mark
shade = 0.80 + 0.40 * ln
col = col * shade[..., None]
band = np.exp(-(((xn * 0.6 + (1 - yn) * 0.4) - 0.34) / 0.11) ** 2)
band2 = np.exp(-(((xn * 0.6 + (1 - yn) * 0.4) - 0.72) / 0.07) ** 2)
sheen = (0.30 * band + 0.16 * band2) * (0.4 + 0.6 * ln)
col = col + (255 - col) * sheen[..., None]
col = np.clip(col, 0, 255)

out = np.zeros((h, w, 4), np.uint8)
out[..., :3] = col.astype(np.uint8)
out[..., 3] = (alpha * 255).astype(np.uint8)
mark = Image.fromarray(out, 'RGBA')

# square canvas, upscaled 2x for a crisp 1024 mark
side = max(w, h) + 2 * PAD
canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
canvas.paste(mark, ((side - w) // 2, (side - h) // 2), mark)
big = canvas.resize((1024, 1024), Image.LANCZOS)
big.save('brand/perqon-mark-1024.png')
big.resize((512, 512), Image.LANCZOS).save('public/logo.png')
big.resize((128, 128), Image.LANCZOS).save('public/logo-128.png')
print('ok', side)
