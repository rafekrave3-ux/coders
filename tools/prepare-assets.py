#!/usr/bin/env python3
"""Prepare Coders image assets for the standalone build.

Crops the 4-robot reactions strip into 4 squares, resizes the like robot
and the mascot, and writes small WebP files (like the artifact's ~6KB
robots / ~18KB mascot) into ../assets-src/.

Run: python3 tools/prepare-assets.py
"""
import os
from PIL import Image

SRC = os.path.expanduser('~/workspace/dev-platform')
DST = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets-src')
os.makedirs(DST, exist_ok=True)

def save(im, name, size, quality=82):
    im = im.convert('RGB').resize((size, size), Image.LANCZOS)
    path = os.path.join(DST, name)
    im.save(path, 'WEBP', quality=quality)
    print(f'{name}: {os.path.getsize(path)} bytes')

# --- reactions strip: 2736x912, 4 robots side by side (heart, sad, laughing, angry)
strip = Image.open(os.path.join(SRC, 'media-generation-coders-robot-reactions-strip-0-76dcec5e-17bf-4a66-b3bd-695d2b144790.webp'))
W, H = strip.size
quarter = W // 4
names = ['reaction-heart', 'reaction-sad', 'reaction-laughing', 'reaction-angry']
for i, name in enumerate(names):
    # each robot cell is quarter wide x H tall; take a square from its vertical centre
    cell = strip.crop((i * quarter, 0, (i + 1) * quarter, H))
    side = quarter
    top = (H - side) // 2
    sq = cell.crop((0, top, side, top + side))
    save(sq, f'{name}.webp', 160)

# --- like robot: 1600x1600 square already
like = Image.open(os.path.join(SRC, 'media-generation-coders-robot-like-0-203f61b0-265a-4676-830c-188c92f255ca.webp'))
save(like, 'reaction-like.webp', 160)

# --- mascot Koby: 1600x1600, keep bigger for login/admin screens
mascot = Image.open(os.path.join(SRC, 'media-generation-coders-mascot-3d-0-6ae6db27-93a2-4599-9772-b5850387bafa.webp'))
save(mascot, 'mascot.webp', 320, quality=85)
print('done')
