#!/usr/bin/env python3
"""Generate the Koby tech GIF pack for the composer GIF picker and embed
it as base64 in lib/gif-pack.js (the repo stays text-only — the GitHub
push tool rejects binary files).

Sources: assets-src/gif-pack/*.gif — all Koby, all tech-themed:
  - typing.gif + wave.gif: built 2026-12-09 from stills + ffmpeg
    (typing: fixed keyboard, moving hands, code typing on screen;
    wave: transparent background, no-finger mitten hand).
  - think / celebrate / rocket / coffee / idea / dance / loading /
    facepalm: built 2026-12-09 from generated stills + ffmpeg, white
    background removed so they are transparent like the wave GIF.

Rules for sources: real GIF (GIF87a/GIF89a), animated (2+ frames),
square-ish, under 2MB each (server cap for post images) — target
under 500KB each so the picker stays light. The script refuses to
write the pack if a source is missing or over the 2MB cap.

Output: ../lib/gif-pack.js with GIF_PACK_MIME + GIF_PACK
  [{ id, ar, en, b64 }] — served by the app at GET /api/gifs (list)
  and GET /api/gif/:id (bytes, image/gif, immutable cache).

Run: python3 tools/prepare-gif-pack.py
"""
import base64
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.join(ROOT, '..', 'assets-src', 'gif-pack')
OUT = os.path.join(ROOT, '..', 'lib', 'gif-pack.js')

# id, source file, Arabic label, English label
TOPICS = [
    ('typing', 'typing.gif', 'يكتب كود', 'Typing code'),
    ('wave', 'wave.gif', 'يلوّح باي', 'Waving bye'),
    ('think', 'think.gif', 'يفكّر', 'Thinking'),
    ('celebrate', 'celebrate.gif', 'يحتفل', 'Celebrating'),
    ('rocket', 'rocket.gif', 'انطلاق', 'Launch'),
    ('coffee', 'coffee.gif', 'قهوة وكود', 'Coffee & code'),
    ('idea', 'idea.gif', 'فكرة!', 'Idea!'),
    ('dance', 'dance.gif', 'يرقص', 'Dancing'),
    ('loading', 'loading.gif', 'بيستنى التحميل', 'Loading...'),
    ('facepalm', 'facepalm.gif', 'يا للخطأ!', 'Facepalm'),
]

MAX_BYTES = 2 * 1024 * 1024  # server cap for a post image
WARN_BYTES = 500 * 1024      # target: picker stays light


def main():
    entries = []
    total = 0
    for gid, fname, ar, en in TOPICS:
        path = os.path.join(SRC_DIR, fname)
        if not os.path.exists(path):
            print(f'MISSING: {path}', file=sys.stderr)
            return 1
        data = open(path, 'rb').read()
        if data[:6] not in (b'GIF87a', b'GIF89a'):
            print(f'NOT A GIF: {path}', file=sys.stderr)
            return 1
        if len(data) > MAX_BYTES:
            print(f'TOO BIG ({len(data)} bytes > 2MB): {path}', file=sys.stderr)
            return 1
        if len(data) > WARN_BYTES:
            print(f'warning: {fname} is {len(data)} bytes (target < 500KB)')
        total += len(data)
        entries.append((gid, ar, en, base64.b64encode(data).decode('ascii')))
        print(f'{gid}: {fname} {len(data)} bytes')

    lines = []
    lines.append('// GENERATED — do not edit by hand. Run: python3 tools/prepare-gif-pack.py')
    lines.append('// Koby tech GIF pack for the composer GIF picker (see tools/prepare-gif-pack.py')
    lines.append('// for the sources). Served at GET /api/gifs (list) and GET /api/gif/:id (bytes).')
    lines.append('// A picked GIF is attached to the post as a normal post image (data URI), so it')
    lines.append('// follows the same rules as uploaded images: max 4 per post, public, and the')
    lines.append('// feed renders it in a plain <img> so it really animates.')
    lines.append("export const GIF_PACK_MIME = 'image/gif';")
    lines.append('export const GIF_PACK = [')
    for gid, ar, en, b64 in entries:
        lines.append(f"  {{ id: '{gid}', ar: '{ar}', en: '{en}', b64: '{b64}' }},")
    lines.append('];')
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'wrote {OUT}: {len(entries)} GIFs, {total} bytes total')
    return 0


if __name__ == '__main__':
    sys.exit(main())
