import math, sys
from PIL import Image, ImageOps
src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGB')
# Horizontal stretch: the car looked squeezed from the sides in the header, so it is widened
# (user reports 2026-12-14; 0.94 made it worse). Below 1 narrows, above 1 widens.
SCALE_X = 1.06
im = im.resize((round(im.width * SCALE_X), im.height), Image.LANCZOS); w, h = im.size
FILL = (241, 245, 254); E = 330
canvas = Image.new('RGB', (w + E, h), FILL); canvas.paste(im, (0, 0))
# Skyline: mirrored tiles of the skyline strip.
sky = im.crop((round(1760 * SCALE_X), 0, w, h)); sw = sky.width
tiles = [ImageOps.mirror(sky), sky]
ext_sky = Image.new('RGB', (E, h)); x = 0; i = 0
while x < E: ext_sky.paste(tiles[i % 2], (x, 0)); x += sw; i += 1
# Wave: the last column, shifted up along a rising then levelling curve.
col = [im.getpixel((w - 1, y)) for y in range(h)]
k = 300; slope = 0.66 / SCALE_X
px = canvas.load(); sp = ext_sky.load()
for d in range(E):
    s = int(round(slope * k * (1 - math.exp(-d / k))))
    top = 370 - s
    for y in range(h):
        wave = col[min(h - 1, y + s)]
        a = max(0.0, min(1.0, (y - (top - 30)) / 30))  # skyline above the wave, wave in front
        sk = sp[d, y]
        px[w + d, y] = tuple(int(sk[c] * (1 - a) + wave[c] * a) for c in range(3))
W = canvas.width
fill = Image.new('RGB', canvas.size, FILL); m = Image.new('L', canvas.size); mp = m.load()
L, R = int(w * .30), 90
for x in range(W):
    a = min(1, x / L, (W - 1 - x) / R); a = a * a * (3 - 2 * a)
    for y in range(h): mp[x, y] = int(255 * a)
Image.composite(canvas, fill, m).save(out, optimize=True)
