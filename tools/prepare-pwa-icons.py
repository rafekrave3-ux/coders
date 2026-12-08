#!/usr/bin/env python3
"""Generate Coders PWA icons from the Koby mascot and embed them as base64.

Source: the NEW robot Rafiq made (2026-12-03), ~/workspace/dev-platform/koby-new.png
(1024x1024, transparent background — do NOT run it through background removal).

Outputs (all embedded in ../lib/pwa-icons.js so the repo stays text-only —
the GitHub push tool rejects binary files):
  - icon-192.png / icon-512.png: the robot cropped to its alpha bbox (+6%
    padding), transparent background — used by the web manifest.
  - icon-512-maskable.png: same robot at ~72% of the canvas on a solid
    white background, so nothing important is cropped when Android masks
    the icon to a circle (maskable safe zone = center 80%).
  - apple-touch-icon.png: 180x180, same white-background treatment
    (iOS renders transparent areas as black, so no transparency here).

Run: python3 tools/prepare-pwa-icons.py
"""
import base64
import os
from PIL import Image

SRC = os.path.expanduser('~/workspace/dev-platform/koby-new.png')
ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, '..', 'lib', 'pwa-icons.js')

im = Image.open(SRC).convert('RGBA')
x0, y0, x1, y1 = im.getbbox()
w, h = x1 - x0, y1 - y0
pad = int(max(w, h) * 0.06)
box = (max(0, x0 - pad), max(0, y0 - pad), min(im.width, x1 + pad), min(im.height, y1 + pad))
crop = im.crop(box)
side = max(crop.size)
sq = Image.new('RGBA', (side, side), (0, 0, 0, 0))
sq.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2))


def png_bytes(img):
    import io
    buf = io.BytesIO()
    img.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


def on_white(size):
    bg = Image.new('RGBA', (size, size), (255, 255, 255, 255))
    inner = int(size * 0.72)
    small = sq.resize((inner, inner), Image.LANCZOS)
    bg.paste(small, ((size - inner) // 2, (size - inner) // 2), small)
    return bg


icons = {
    'ICON_192_B64': png_bytes(sq.resize((192, 192), Image.LANCZOS)),
    'ICON_512_B64': png_bytes(sq.resize((512, 512), Image.LANCZOS)),
    'ICON_512_MASKABLE_B64': png_bytes(on_white(512)),
    'ICON_180_B64': png_bytes(on_white(180)),
}

lines = [
    '// GENERATED — do not edit by hand. Run: python3 tools/prepare-pwa-icons.py',
    '// PWA icons from the Koby mascot (dev-platform/koby-new.png), embedded',
    '// as base64 so the server can serve them without any binary file in',
    '// the repo (the push tool is text-only). See tools/prepare-pwa-icons.py',
    '// for the crop/padding rules (maskable + apple-touch use a white',
    '// background: Android/iOS crop or blacken transparent areas).',
    "export const PWA_ICON_MIME = 'image/png';",
]
for name, data in icons.items():
    b64 = base64.b64encode(data).decode('ascii')
    lines.append(f'export const {name} = "{b64}";')
    print(f'{name}: {len(data)} bytes')

with open(OUT, 'w') as f:
    f.write('\n'.join(lines) + '\n')
print('wrote', OUT, os.path.getsize(OUT), 'bytes')
