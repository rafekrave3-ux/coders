#!/usr/bin/env python3
"""Prepare Coders image assets for the standalone build.

Crops the 4-robot reactions strip into 4 squares, resizes the like robot
and the mascot, removes the dark-navy background the generator baked into
the images (it would otherwise show as a black disc behind each robot in
the light theme — invisible in dark mode, ugly in light mode), and writes
small transparent WebP files into ../assets-src/.

Run: python3 tools/prepare-assets.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SRC = os.path.expanduser('~/workspace/dev-platform')
DST = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets-src')
os.makedirs(DST, exist_ok=True)


def remove_dark_bg(im, thresh=30):
    """Make the dark background transparent.

    The generated images have a near-uniform very dark navy background
    (corners ~ (12, 17, 43)) with the robot centred. Pixels close to the
    corner colour AND connected to the image border through such pixels
    become transparent; dark parts of the robot itself (e.g. the sad
    robot's face) are enclosed by the robot, so the flood never reaches
    them. A 1px blur on the alpha edge avoids a hard halo.
    """
    rgba = im.convert('RGBA')
    arr = np.asarray(rgba).astype(np.int16)
    h, w, _ = arr.shape
    corners = np.array([arr[0, 0, :3], arr[0, -1, :3], arr[-1, 0, :3], arr[-1, -1, :3]])
    bg = np.median(corners, axis=0)
    dist = np.sqrt(np.sum((arr[:, :, :3] - bg) ** 2, axis=2))
    # mask: 0 = background-like, 255 = anything else
    # NOTE: Image.fromarray images reject ImageDraw.floodfill (Pillow
    # quirk) — .copy() turns it into a normal writable image first.
    mask = Image.fromarray(np.where(dist < thresh, 0, 255).astype(np.uint8), 'L').copy()
    px = mask.load()
    for x in range(w):
        for y in (0, h - 1):
            if px[x, y] == 0:
                ImageDraw.floodfill(mask, (x, y), 128, thresh=0)
    for y in range(h):
        for x in (0, w - 1):
            if px[x, y] == 0:
                ImageDraw.floodfill(mask, (x, y), 128, thresh=0)
    alpha = mask.point(lambda v: 0 if v == 128 else 255).filter(ImageFilter.GaussianBlur(1))
    rgba.putalpha(alpha)
    return rgba


def save(im, name, size, quality=82):
    im = remove_dark_bg(im).resize((size, size), Image.LANCZOS)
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

# --- mascot: the NEW robot Rafiq made (2026-12-03) — background fully
# removed with rembg (u2netp). The old Koby cutout (koby-nobg.png) is
# superseded. Do NOT run it through save() — remove_dark_bg discards the
# alpha channel and any glow would come back opaque.
mascot = Image.open(os.path.join(SRC, 'koby-new.png')).convert('RGBA')
mascot.resize((320, 320), Image.LANCZOS).save(os.path.join(DST, 'mascot.webp'), 'WEBP', quality=85)
print(f"mascot.webp: {os.path.getsize(os.path.join(DST, 'mascot.webp'))} bytes")
# --- same robot, tiny, as a custom emoji for the composer picker (:koby:)
mascot.resize((64, 64), Image.LANCZOS).save(os.path.join(DST, 'koby-emoji.webp'), 'WEBP', quality=85)
print(f"koby-emoji.webp: {os.path.getsize(os.path.join(DST, 'koby-emoji.webp'))} bytes")
print('done')
