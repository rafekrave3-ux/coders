#!/usr/bin/env python3
"""Generate the Coders pet pack and embed it as base64 in lib/pet-pack.js
(the repo stays text-only — the GitHub push tool rejects binary files).

Sources: assets-src/pets/*.webp — the four round, chubby pets:
  - cat.webp: orange cat, green eyes, blue collar
  - dog.webp: brown dog, blue collar with bone tag
  - fox.webp: orange fox, white chest
  - turtle.webp: green turtle, spotted shell, sprout on head
  - bear.webp: brown bear, cream muzzle and belly
  - robot.webp: mini Koby — teal robot, orange accents
All 512x512, white background, under 200KB each (they are ~9-18KB).

Output: ../lib/pet-pack.js with PET_PACK_MIME + PET_PACK
  [{ id, ar, en, b64 }] — served by the app at GET /api/pets (list)
  and GET /api/pet/:id (bytes, image/webp, immutable cache).

Run: python3 tools/prepare-pet-pack.py
"""
import base64
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.join(ROOT, '..', 'assets-src', 'pets')
OUT = os.path.join(ROOT, '..', 'lib', 'pet-pack.js')

# id, source file, Arabic label, English label
PETS = [
    ('cat', 'cat.webp', 'قطة', 'Cat'),
    ('dog', 'dog.webp', 'كلب', 'Dog'),
    ('fox', 'fox.webp', 'ثعلب', 'Fox'),
    ('turtle', 'turtle.webp', 'سلحفاة', 'Turtle'),
    ('bear', 'bear.webp', 'دب', 'Bear'),
    ('robot', 'robot.webp', 'روبي الروبوت', 'Ruby the Robot'),
]

MAX_BYTES = 200 * 1024  # task cap: each pet image under ~200KB


def main():
    entries = []
    total = 0
    for pid, fname, ar, en in PETS:
        path = os.path.join(SRC_DIR, fname)
        if not os.path.exists(path):
            print(f'MISSING: {path}', file=sys.stderr)
            return 1
        data = open(path, 'rb').read()
        if data[:4] != b'RIFF' or data[8:12] != b'WEBP':
            print(f'NOT A WEBP: {path}', file=sys.stderr)
            return 1
        if len(data) > MAX_BYTES:
            print(f'TOO BIG ({len(data)} bytes > 200KB): {path}', file=sys.stderr)
            return 1
        total += len(data)
        entries.append((pid, ar, en, base64.b64encode(data).decode('ascii')))
        print(f'{pid}: {fname} {len(data)} bytes')

    lines = []
    lines.append('// GENERATED — do not edit by hand. Run: python3 tools/prepare-pet-pack.py')
    lines.append('// Coders pet pack: the six round pets (see tools/prepare-pet-pack.py')
    lines.append('// for the sources). Served at GET /api/pets (list) and GET /api/pet/:id (bytes).')
    lines.append("export const PET_PACK_MIME = 'image/webp';")
    lines.append('export const PET_PACK = [')
    for pid, ar, en, b64 in entries:
        lines.append(f"  {{ id: '{pid}', ar: '{ar}', en: '{en}', b64: '{b64}' }},")
    lines.append('];')
    lines.append('')
    open(OUT, 'w').write('\n'.join(lines))
    print(f'wrote {OUT} ({total} bytes of images)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
