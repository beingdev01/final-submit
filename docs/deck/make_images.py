#!/usr/bin/env python3
"""Deck screenshots (docs/deck/img/), cropped from the screenshots the recorder took
of the deployed app during the demo take (docs/video-raw/checks-live/), plus one
screenshot of the landing page (docs/deck/src-landing.png). Needs Pillow.

  python3 docs/deck/make_images.py
"""
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
LIVE = os.path.join(HERE, '..', 'video-raw', 'checks-live')
OUT = os.path.join(HERE, 'img')
os.makedirs(OUT, exist_ok=True)

THUMB = (160, 64, 1280, 764)  # the app's content column on a 1440×900 screen, 16:10

CROPS = {
    # name: (source, crop box or None for the whole screenshot)
    'try-login.png': (os.path.join(HERE, 'src-landing.png'), (380, 95, 1060, 520)),
    'server-record.png': (os.path.join(LIVE, 's06-server-record-reply-lost-1.png'), THUMB),
    'receipt-laptop.png': (os.path.join(LIVE, 's05-laptop-same-receipt-1.png'), THUMB),
    'conflict.png': (os.path.join(LIVE, 's21-conflict-prompt-1.png'), (425, 185, 1285, 490)),
    'resume-tablet.png': (os.path.join(LIVE, 's18-tablet-resume-1.png'), (425, 160, 1285, 420)),
    # Slide 4: one focused 4:3 crop per step, so the five thumbnails line up.
    'thumb-1-start.png': (os.path.join(HERE, 'src-landing.png'), (380, 95, 1060, 605)),
    'thumb-2-server-record.png': (os.path.join(LIVE, 's06-server-record-reply-lost-1.png'), (400, 270, 1180, 855)),
    'thumb-3-receipt.png': (os.path.join(LIVE, 's05-laptop-same-receipt-1.png'), (400, 70, 1160, 640)),
    'thumb-4-cafe.png': (os.path.join(LIVE, 's11-cafe-locked-masked-2.png'), (160, 0, 1280, 840)),
    'thumb-5-conflict.png': (os.path.join(LIVE, 's21-conflict-prompt-1.png'), (425, 160, 1285, 805)),
    'receipt-phone.png': (os.path.join(LIVE, 's04-final-submit-reply-lost-3.png'), None),
    'cafe-approve.png': (os.path.join(LIVE, 's10-phone-approves-1.png'), None),
}

for name, (src, box) in CROPS.items():
    im = Image.open(src).convert('RGB')
    if box:
        im = im.crop(box)
    im.save(os.path.join(OUT, name), optimize=True)
    print(f'{name:20} {im.size[0]}×{im.size[1]}  from {os.path.relpath(src, HERE)}')

# 'cafe-masked.png' is stitched, not cropped: no single 1440x900 frame of the
# cafe page shows both the Application header and the masked account row -- the
# middle frame (s11-cafe-locked-masked-2.png) slices both. s11-...-1.png (top)
# and s11-...-3.png (bottom) overlap exactly at vertical offset 572 (mean abs
# diff 0.0), so stitch them, then crop to the content column with a small
# margin above the Shree Cyber Point banner and below the masked table.
_top = Image.open(os.path.join(LIVE, 's11-cafe-locked-masked-1.png')).convert('RGB')
_bot = Image.open(os.path.join(LIVE, 's11-cafe-locked-masked-3.png')).convert('RGB')
_stitched = Image.new('RGB', (1440, 572 + 900))
_stitched.paste(_top, (0, 0))
_stitched.paste(_bot, (0, 572))
_stitched.crop((160, 70, 1280, 1255)).save(os.path.join(OUT, 'cafe-masked.png'), optimize=True)
print('cafe-masked.png      1120x1185  stitched s11-1 + s11-3 at offset 572')
