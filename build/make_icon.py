# Genera build/icon.png (1024x1024) in stile icone macOS, con supersampling 2x.
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
import math

K = 2
S = 1024 * K

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def squircle(size, box, n=5.0):
    """Maschera superellisse (forma delle icone macOS)."""
    m = Image.new('L', (size, size), 0)
    x0, y0, x1, y1 = box
    cx, cy, rx, ry = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    pts = []
    for i in range(720):
        t = 2 * math.pi * i / 720
        c, s = math.cos(t), math.sin(t)
        pts.append((cx + rx * math.copysign(abs(c) ** (2 / n), c), cy + ry * math.copysign(abs(s) ** (2 / n), s)))
    ImageDraw.Draw(m).polygon(pts, fill=255)
    return m

def vgradient(size, top, bottom, box=None):
    g = Image.new('RGBA', size)
    d = ImageDraw.Draw(g)
    h = size[1]
    for y in range(h):
        d.line([(0, y), (size[0], y)], fill=lerp(top, bottom, y / max(1, h - 1)))
    return g

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
M = 100 * K
body = (M, M, S - M, S - M)
mask = squircle(S, body)

# Ombra esterna
sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
sh.putalpha(mask.point(lambda v: v * 0.45))
sh = sh.filter(ImageFilter.GaussianBlur(22 * K))
img.alpha_composite(sh, (0, 14 * K))

# Corpo: gradiente diagonale indaco -> blu -> teal
bg = Image.new('RGBA', (S, S))
px = bg.load()
stops = [(0.0, (88, 60, 214)), (0.55, (42, 104, 238)), (1.0, (24, 196, 200))]
for y in range(0, S, 2):
    for x in range(0, S, 2):
        t = min(1, max(0, (x * 0.35 + y * 0.65) / S))
        for i in range(len(stops) - 1):
            if stops[i][0] <= t <= stops[i + 1][0]:
                c = lerp(stops[i][1], stops[i + 1][1], (t - stops[i][0]) / (stops[i + 1][0] - stops[i][0]))
                break
        c = c + (255,)
        px[x, y] = c; px[x + 1, y] = c; px[x, y + 1] = c; px[x + 1, y + 1] = c
layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
layer.paste(bg, (0, 0), mask)

# Riflesso morbido in alto
gloss = Image.new('L', (S, S), 0)
ImageDraw.Draw(gloss).ellipse([-S * 0.3, -S * 0.9, S * 1.3, S * 0.45], fill=38)
gloss = gloss.filter(ImageFilter.GaussianBlur(140 * K))
gloss = ImageChops.multiply(gloss, mask)
layer.alpha_composite(Image.merge('RGBA', [Image.new('L', (S, S), 255)] * 3 + [gloss]))
img.alpha_composite(layer)

# Finestra terminale in vetro scuro
wx0, wy0, wx1, wy1 = 205 * K, 255 * K, 819 * K, 770 * K
r = 58 * K
wsh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(wsh).rounded_rectangle([wx0, wy0 + 18 * K, wx1, wy1 + 18 * K], r, fill=(10, 14, 40, 150))
img.alpha_composite(wsh.filter(ImageFilter.GaussianBlur(26 * K)))

win = Image.new('RGBA', (S, S), (0, 0, 0, 0))
wm = Image.new('L', (S, S), 0)
ImageDraw.Draw(wm).rounded_rectangle([wx0, wy0, wx1, wy1], r, fill=255)
wgrad = vgradient((S, S), (22, 26, 48, 255), (12, 14, 28, 255))
win.paste(wgrad, (0, 0), wm)
d = ImageDraw.Draw(win)
# barra del titolo
bar_h = 92 * K
barm = Image.new('L', (S, S), 0)
ImageDraw.Draw(barm).rectangle([wx0, wy0, wx1, wy0 + bar_h], fill=255)
barm = ImageChops.multiply(barm, wm)
win.paste(vgradient((S, S), (52, 58, 92, 255), (38, 42, 70, 255)), (0, 0), barm)
d.line([(wx0, wy0 + bar_h), (wx1, wy0 + bar_h)], fill=(70, 78, 120, 255), width=2 * K)
for i, c in enumerate([(255, 95, 87), (254, 188, 46), (40, 200, 64)]):
    cx, cy, rr = wx0 + 62 * K + i * 52 * K, wy0 + bar_h // 2, 15 * K
    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=c)
# bordo sottile luminoso
d.rounded_rectangle([wx0, wy0, wx1, wy1], r, outline=(255, 255, 255, 46), width=3 * K)
img.alpha_composite(win)

# Prompt ">_" con bagliore
font = ImageFont.truetype('/System/Library/Fonts/SFNSMono.ttf', 250 * K) if False else None
for path in ['/System/Library/Fonts/SFNSMono.ttf', '/System/Library/Fonts/Menlo.ttc']:
    try:
        font = ImageFont.truetype(path, 250 * K)
        break
    except Exception:
        pass
txt = Image.new('RGBA', (S, S), (0, 0, 0, 0))
td = ImageDraw.Draw(txt)
tx, ty = wx0 + 70 * K, wy0 + bar_h + 55 * K
# chevron disegnato a mano per un tratto più pulito
cw, chh, lw = 120 * K, 200 * K, 40 * K
cx0, cy0 = tx + 10 * K, ty + 40 * K
td.line([(cx0, cy0), (cx0 + cw, cy0 + chh / 2), (cx0, cy0 + chh)], fill=(94, 255, 176, 255), width=lw, joint='curve')
for p in [(cx0, cy0), (cx0, cy0 + chh), (cx0 + cw, cy0 + chh / 2)]:
    td.ellipse([p[0] - lw / 2, p[1] - lw / 2, p[0] + lw / 2, p[1] + lw / 2], fill=(94, 255, 176, 255))
# cursore
ux0 = cx0 + cw + 70 * K
td.rounded_rectangle([ux0, cy0 + chh - lw * 0.9, ux0 + 150 * K, cy0 + chh + lw * 0.1], 12 * K, fill=(94, 255, 176, 255))
glow = txt.filter(ImageFilter.GaussianBlur(30 * K))
img.alpha_composite(glow)
img.alpha_composite(glow)
img.alpha_composite(txt)

# righe di "output" sfumate
ov = Image.new('RGBA', (S, S), (0, 0, 0, 0))
od = ImageDraw.Draw(ov)
for i, (w, a) in enumerate([(420, 70), (300, 50), (360, 38)]):
    y = cy0 + chh + 70 * K + i * 44 * K
    if y + 16 * K < wy1 - 30 * K:
        od.rounded_rectangle([cx0, y, cx0 + w * K, y + 16 * K], 8 * K, fill=(150, 170, 255, a))

img.alpha_composite(ov)
img = img.resize((1024, 1024), Image.LANCZOS)
img.save('build/icon.png')
print('ok')
