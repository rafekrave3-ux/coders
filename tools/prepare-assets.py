#!/usr/bin/env python3
"""Prepare Coders image assets for the standalone build.

Reactions: the 7 animated reaction GIFs the user sent (128x128,
transparent, 8-16 frames each) are converted to animated WebP with
ffmpeg — same frames, ~60% smaller — and written into ../assets-src/.
The GIFs already have transparent backgrounds, so no background removal
(the old robot strip needed it; these do not).

Mascot: the NEW robot Rafiq made (2026-12-03) — background fully
removed with rembg (u2netp). The old Koby cutout (koby-nobg.png) is
superseded. Do NOT run it through any background removal — the alpha
channel must stay intact.

Run: python3 tools/prepare-assets.py
"""
import os
import subprocess
from PIL import Image

SRC = os.path.expanduser('~/workspace/dev-platform')
GIFS = os.path.expanduser('~/workspace/user/media_library/image')
DST = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets-src')
os.makedirs(DST, exist_ok=True)


# --- reactions: 7 animated GIFs from the user -> animated WebP.
# like / love / haha / wow / cry / care / angry. Output names keep the
# existing keys (reaction-heart = love, reaction-laughing = haha,
# reaction-sad = cry) so tools/inline-assets.js barely changes.
GIF_MAP = [
    ('like-128.gif', 'reaction-like.webp'),
    ('love-128.gif', 'reaction-heart.webp'),
    ('haha-128.gif', 'reaction-laughing.webp'),
    ('wow-128.gif', 'reaction-wow.webp'),
    ('cry-128.gif', 'reaction-sad.webp'),
    ('care-128.gif', 'reaction-care.webp'),
    ('angry-128.gif', 'reaction-angry.webp'),
]
for src, name in GIF_MAP:
    out = os.path.join(DST, name)
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', os.path.join(GIFS, src),
                    '-c:v', 'libwebp', '-loop', '0', '-pix_fmt', 'yuva420p', out], check=True)
    print(f'{name}: {os.path.getsize(out)} bytes')

# --- mascot: resized only, alpha kept intact (see docstring).
mascot = Image.open(os.path.join(SRC, 'koby-new.png')).convert('RGBA')
mascot.resize((320, 320), Image.LANCZOS).save(os.path.join(DST, 'mascot.webp'), 'WEBP', quality=85)
print(f"mascot.webp: {os.path.getsize(os.path.join(DST, 'mascot.webp'))} bytes")
# --- same robot, tiny, as a custom emoji for the composer picker (:koby:)
mascot.resize((64, 64), Image.LANCZOS).save(os.path.join(DST, 'koby-emoji.webp'), 'WEBP', quality=85)
print(f"koby-emoji.webp: {os.path.getsize(os.path.join(DST, 'koby-emoji.webp'))} bytes")
print('done')
