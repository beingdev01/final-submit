#!/usr/bin/env python3
"""Builds docs/StateSync-Final-Submit-SNH26.pptx (brief 08).

Plain, editable shapes only (text boxes, rectangles, connectors, pictures, one
table), Arial throughout, 16:9: it opens in Google Slides and PowerPoint alike.
Screenshots are frames of the recorded demo (docs/deck/img/, made by
docs/deck/make_images.py from docs/video-raw/checks/). Every number on a slide
is a measured value from the build log; see docs/deck/number-trace.md.

  python3 -m venv /tmp/deckenv && /tmp/deckenv/bin/pip install python-pptx==1.0.2
  /tmp/deckenv/bin/python docs/deck/build_deck.py
"""
import os

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

HERE = os.path.dirname(os.path.abspath(__file__))
IMG = os.path.join(HERE, 'img')
OUT = os.path.join(HERE, '..', 'StateSync-Final-Submit-SNH26.pptx')
URL = 'https://final-submit.codescriet.dev'

# The app's own design tokens (apps/web/src/styles/tokens.css).
BRAND = RGBColor(0x1E, 0x4E, 0x9C)
BRAND_DARK = RGBColor(0x17, 0x3C, 0x7A)
BRAND_TINT = RGBColor(0xE8, 0xEF, 0xF9)
BRAND_LINE = RGBColor(0xA9, 0xBF, 0xE3)
INK = RGBColor(0x1F, 0x29, 0x37)
MUTED = RGBColor(0x4B, 0x55, 0x63)
LINE = RGBColor(0xD1, 0xD5, 0xDB)
SUNK = RGBColor(0xF1, 0xF3, 0xF6)
OK, OK_BG, OK_LINE = RGBColor(0x1B, 0x7F, 0x4D), RGBColor(0xF0, 0xF8, 0xF3), RGBColor(0x9C, 0xCF, 0xB1)
WARN, WARN_BG, WARN_LINE = RGBColor(0xB4, 0x53, 0x09), RGBColor(0xFE, 0xF6, 0xEA), RGBColor(0xF0, 0xC5, 0x8A)
ERR, ERR_BG, ERR_LINE = RGBColor(0xB4, 0x23, 0x18), RGBColor(0xFE, 0xF2, 0xF1), RGBColor(0xF1, 0xAA, 0xA3)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
FONT = 'Arial'

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
BLANK = prs.slide_layouts[6]
W, H = prs.slide_width, prs.slide_height


def text(slide, x, y, w, h, runs, size=16, color=INK, bold=False, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, spacing=1.1, link=None):
    """A text box. `runs`: a string, or a list of paragraphs; a paragraph is a
    string or a list of (text, {size, color, bold, link}) pieces."""
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    for side in ('margin_left', 'margin_right', 'margin_top', 'margin_bottom'):
        setattr(tf, side, Emu(0))
    paras = [runs] if isinstance(runs, str) else runs
    for i, para in enumerate(paras):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.line_spacing = spacing
        pieces = [(para, {})] if isinstance(para, str) else para
        for t, o in pieces:
            r = p.add_run()
            r.text = t
            f = r.font
            f.name = FONT
            f.size = Pt(o.get('size', size))
            f.bold = o.get('bold', bold)
            f.color.rgb = o.get('color', color)
            if o.get('link') or link:
                r.hyperlink.address = o.get('link') or link
        if isinstance(para, str) is False and not pieces:
            p.add_run().text = ''
    return box


def rect(slide, x, y, w, h, fill=None, line=None, radius=False, weight=1.0):
    shp = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE, x, y, w, h)
    if radius:
        shp.adjustments[0] = 0.08
    if fill is None:
        shp.fill.background()
    else:
        shp.fill.solid()
        shp.fill.fore_color.rgb = fill
    if line is None:
        shp.line.fill.background()
    else:
        shp.line.color.rgb = line
        shp.line.width = Pt(weight)
    shp.shadow.inherit = False
    shp.text_frame.text = ''
    return shp


def label_box(slide, x, y, w, h, title, sub, fill=WHITE, line=BRAND_LINE, title_color=BRAND_DARK, size=15):
    rect(slide, x, y, w, h, fill=fill, line=line, radius=True, weight=1.25)
    text(slide, x + Inches(0.15), y + Inches(0.1), w - Inches(0.3), h - Inches(0.2), [[(title, {'bold': True, 'size': size, 'color': title_color})], [(sub, {'size': size - 3, 'color': MUTED})]], anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)


def arrow(slide, x1, y1, x2, y2, color=BRAND, weight=2.0):
    c = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, x1, y1, x2, y2)
    c.line.color.rgb = color
    c.line.width = Pt(weight)
    ln = c.line._get_or_add_ln()
    tail = ln.makeelement(qn('a:tailEnd'), {'type': 'triangle', 'w': 'med', 'len': 'med'})
    ln.append(tail)
    return c


def picture(slide, name, x, y, w=None, h=None, border=True):
    path = os.path.join(IMG, name)
    pic = slide.shapes.add_picture(path, x, y, width=w, height=h)
    if border:
        pic.line.color.rgb = LINE
        pic.line.width = Pt(1)
    return pic


def bullets(slide, x, y, w, h, items, size=17, gap=8):
    paras = []
    for it in items:
        if isinstance(it, str):
            paras.append([('•  ', {'color': BRAND, 'bold': True, 'size': size}), (it, {'size': size})])
        else:
            paras.append([('•  ', {'color': BRAND, 'bold': True, 'size': size})] + it)
    box = text(slide, x, y, w, h, paras, size=size, spacing=1.12)
    for p in box.text_frame.paragraphs:
        p.space_after = Pt(gap)
    return box


def frame(title, kicker, n):
    """A content slide: kicker, title, a brand rule, footer with the URL and the slide number."""
    s = prs.slides.add_slide(BLANK)
    rect(s, 0, 0, W, Inches(0.12), fill=BRAND)
    text(s, Inches(0.6), Inches(0.38), Inches(10), Inches(0.3), kicker.upper(), size=12, color=BRAND, bold=True)
    text(s, Inches(0.6), Inches(0.66), Inches(12.1), Inches(0.75), title, size=30, color=INK, bold=True)
    rect(s, Inches(0.6), Inches(1.42), Inches(1.1), Inches(0.05), fill=BRAND)
    text(s, Inches(0.6), Inches(7.05), Inches(9), Inches(0.3), [[('Final Submit · SNH-WD-01 StateSync Web · ', {'size': 10, 'color': MUTED}), (URL, {'size': 10, 'color': BRAND, 'link': URL})]])
    text(s, Inches(11.9), Inches(7.05), Inches(0.83), Inches(0.3), str(n), size=10, color=MUTED, align=PP_ALIGN.RIGHT)
    return s


def notes(slide, t):
    slide.notes_slide.notes_text_frame.text = t


# 1 · Title (Basic Info) ---------------------------------------------------------
s = prs.slides.add_slide(BLANK)
rect(s, 0, 0, W, H, fill=BRAND)
rect(s, 0, Inches(5.55), W, Inches(1.95), fill=BRAND_DARK)
text(s, Inches(0.8), Inches(0.75), Inches(11), Inches(0.4), "SNH'26 · WEB DEVELOPMENT · SNH-WD-01 STATESYNC WEB: WEBSITES THAT RESUME THEMSELVES", size=13, color=BRAND_LINE, bold=True)
text(s, Inches(0.8), Inches(1.35), Inches(11), Inches(1.2), 'Final Submit', size=66, color=WHITE, bold=True)
text(s, Inches(0.8), Inches(2.6), Inches(12.0), Inches(1.3), ['Submit once and know it reached the server, even when the network drops.', 'Let a cyber café print your form without ever receiving your Aadhaar or bank number.'], size=22, color=WHITE, spacing=1.2)
# Plain text on the dark slides: a hyperlink takes the theme's link blue in Slides/LibreOffice, unreadable on brand blue.
text(s, Inches(0.8), Inches(4.25), Inches(11), Inches(0.7), [[('Live demo  ', {'size': 18, 'color': BRAND_LINE, 'bold': True}), (URL, {'size': 26, 'color': WHITE, 'bold': True})]])
text(s, Inches(0.8), Inches(5.85), Inches(6.2), Inches(1.3), [[('Participant  ', {'color': BRAND_LINE, 'bold': True}), ('[name — fill before upload]', {'color': WHITE})], [('College  ', {'color': BRAND_LINE, 'bold': True}), ('[college — fill before upload]', {'color': WHITE})], [('Project ID  ', {'color': BRAND_LINE, 'bold': True}), ('[from the SNH dashboard — fill before upload]', {'color': WHITE})]], size=16, spacing=1.3)
text(s, Inches(7.4), Inches(5.85), Inches(5.2), Inches(1.3), ['Individual entry · Web Development track', 'Problem SNH-WD-01 · built 3–5 Dec 2026', 'All demo data is fictional'], size=14, color=BRAND_LINE, align=PP_ALIGN.RIGHT, spacing=1.3)
notes(s, 'Maps to the portal section "Basic Info". The participant name, college and Project ID are placeholders: the Project ID was not in the confirmation mail (fallback: the registered phone number). Fill them before uploading.')

# 2 · Problem & context ------------------------------------------------------------
s = frame('11:40 pm. Final Submit. The signal drops.', 'Problem & context', 2)
bullets(s, Inches(0.6), Inches(1.8), Inches(7.0), Inches(4.9), [
    [('Rohit, 20, ', {'bold': True}), ('BTech 2nd year from Sitapur, on patchy Jio signal. The State Post-Matric Scholarship (demo) closes at 23:59.', {})],
    [('He taps Final Submit and the page spins. ', {'bold': True}), ('Tap again: he risks a duplicate. Wait: he risks the deadline.', {})],
    [('No receipt, no truth. ', {'bold': True}), ('Nothing on the page can tell him whether the server got it.', {})],
    [('Next morning, the cyber café: ', {'bold': True}), ('"Password aur OTP de do" (give me your password and OTP). That hands over his whole account, Aadhaar and bank details included.', {})],
], size=18, gap=14)
rect(s, Inches(8.0), Inches(1.8), Inches(4.75), Inches(4.85), fill=BRAND_TINT, line=BRAND_LINE, radius=True)
text(s, Inches(8.3), Inches(2.0), Inches(4.2), Inches(0.4), 'SNH-WD-01 asks for', size=14, color=BRAND_DARK, bold=True)
bullets(s, Inches(8.3), Inches(2.45), Inches(4.25), Inches(2.6), ['State capture and synchronization', 'Conflict resolution', 'Cross-device recovery', 'Offline/online transition', 'Restoring unfinished workflows'], size=14, gap=3)
text(s, Inches(8.3), Inches(4.75), Inches(4.25), Inches(1.8), [[('Our angle: ', {'bold': True, 'color': BRAND_DARK}), ('the hardest unfinished workflow is a Final Submit whose answer was lost; and "permissions" are part of the state when a café is allowed to act for you.', {})]], size=14, spacing=1.15)
notes(s, 'Maps to "Problem & Context". No survey statistic is quoted: the planned pain-check survey was not run.')

# 3 · Solution overview --------------------------------------------------------------
s = frame('Final Submit tells the truth about your submission', 'Solution overview', 3)
cards = [
    ('Reached', 'Your submission reached the server at 00:06:38 IST. Receipt SCH-26-004898. Don\'t submit again.', OK, OK_BG, OK_LINE),
    ('Never arrived', 'Your submission never reached the server. Your form is intact. Submit now; it can\'t create a duplicate.', WARN, WARN_BG, WARN_LINE),
    ('Arrived but rejected', 'The server received your submission but did not accept it: the reason, and the step to fix.', ERR, ERR_BG, ERR_LINE),
]
cw, gap = Inches(3.0), Inches(0.22)
for i, (t, body, c, bg, ln) in enumerate(cards):
    x = Inches(0.6) + i * (cw + gap)
    rect(s, x, Inches(1.8), cw, Inches(2.35), fill=bg, line=ln, radius=True, weight=1.5)
    text(s, x + Inches(0.2), Inches(1.95), cw - Inches(0.4), Inches(0.45), t, size=19, color=c, bold=True)
    text(s, x + Inches(0.2), Inches(2.45), cw - Inches(0.4), Inches(1.6), body, size=13.5, color=INK, spacing=1.15)
text(s, Inches(0.6), Inches(4.3), Inches(9.4), Inches(0.5), 'After a drop, any device asks the server and shows one of three answers. Never just "try again".', size=14, color=MUTED)
pillars = [
    ('Exactly-once submit', 'An attempt id + SHA-256 fingerprint saved on the device before sending; one DB transaction; a receipt from a DB sequence.'),
    ('Café handoff', 'Print only, 15 minutes, revocable from the phone. The server masks Aadhaar and bank numbers before sending.'),
    ('Resume anywhere', 'Step, field, open document and photo crop restored on another device; works offline; asks on conflicts.'),
]
for i, (t, body) in enumerate(pillars):
    x = Inches(0.6) + i * (cw + gap)
    rect(s, x, Inches(4.95), cw, Inches(1.85), fill=WHITE, line=BRAND_LINE, radius=True, weight=1.25)
    text(s, x + Inches(0.2), Inches(5.08), cw - Inches(0.4), Inches(0.4), t, size=16, color=BRAND_DARK, bold=True)
    text(s, x + Inches(0.2), Inches(5.5), cw - Inches(0.4), Inches(1.3), body, size=12.5, color=INK, spacing=1.12)
picture(s, 'receipt-phone.png', Inches(10.35), Inches(1.8), h=Inches(5.0))
text(s, Inches(10.35), Inches(6.82), Inches(2.4), Inches(0.25), 'Phone, after a lost reply', size=10, color=MUTED)
notes(s, 'Maps to "Solution Overview". The card texts are the app\'s own wording; the Reached card quotes the real receipt from the recorded demo (the screenshot beside it).')

# 4 · Demo flow -------------------------------------------------------------------------
s = frame('The demo: one laptop, about three minutes', 'Solution overview · Impact & demo', 4)
steps = [
    ('1', 'Try it as Rohit', 'A private sandbox; the demo OTP is shown on screen', 'thumb-1-start.png'),
    ('2', 'Final Submit, reply lost', 'Switch labelled SIMULATION; the server log shows one submission and the lost reply', 'thumb-2-server-record.png'),
    ('3', 'Same receipt everywhere', 'The laptop shows the receipt the phone got', 'thumb-3-receipt.png'),
    ('4', 'Café: print only', 'The phone approves; the café receives only XXXX', 'thumb-4-cafe.png'),
    ('5', 'Resume + conflict', 'The tablet resumes; IFSC asks which one is right', 'thumb-5-conflict.png'),
]
sw = Inches(2.34)
for i, (n, t, sub, img) in enumerate(steps):
    x = Inches(0.6) + i * (sw + Inches(0.13))
    pic = picture(s, img, x, Inches(1.85), w=sw)
    y = Inches(1.85) + pic.height + Inches(0.15)
    rect(s, x, y, Inches(0.42), Inches(0.42), fill=BRAND, radius=True)
    text(s, x, y, Inches(0.42), Inches(0.42), n, size=16, color=WHITE, bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
    text(s, x + Inches(0.52), y - Inches(0.02), sw - Inches(0.52), Inches(0.5), t, size=14, color=INK, bold=True)
    text(s, x, y + Inches(0.6), sw, Inches(1.2), sub, size=12, color=MUTED)
text(s, Inches(0.6), Inches(6.35), Inches(12.1), Inches(0.5), [[('Try it: ', {'bold': True, 'color': BRAND_DARK}), (URL, {'color': BRAND, 'link': URL, 'bold': True}), ('  ·  the café is a private window at /cafe  ·  screenshots of the deployed app (steps 2–5 from the recorded demo)', {'color': MUTED})]], size=13)
notes(s, 'Maps to "Impact & Demo" (and illustrates the Solution Overview). The video follows the same order.')

# 5 · Architecture (live URL on this slide) ----------------------------------------------
s = frame('Architecture', 'Web Dev architecture', 5)
y0 = Inches(1.95)
label_box(s, Inches(0.6), y0, Inches(2.7), Inches(1.25), 'Phone · laptop · tablet', 'React 19 + Vite · browser')
rect(s, Inches(0.6), y0 + Inches(1.4), Inches(2.7), Inches(1.45), fill=SUNK, line=LINE, radius=True)
text(s, Inches(0.75), y0 + Inches(1.5), Inches(2.4), Inches(1.3), [[('On the device', {'bold': True, 'size': 13, 'color': INK})], 'IndexedDB: outbox, screen state, crop, submit intents, documents', 'Service worker: app shell offline'], size=11.5, color=MUTED, spacing=1.1)
label_box(s, Inches(0.6), y0 + Inches(3.05), Inches(2.7), Inches(0.95), 'Café PC browser', 'bearer token in its tab only', fill=WARN_BG, line=WARN_LINE, title_color=WARN)
label_box(s, Inches(4.0), y0, Inches(1.9), Inches(1.25), 'Cloudflare', 'TLS · edge')
label_box(s, Inches(6.55), y0, Inches(1.6), Inches(1.25), 'Caddy', ':80 reverse proxy')
label_box(s, Inches(8.8), y0, Inches(2.0), Inches(1.25), 'Express 5', '+ Socket.IO · Node 24 (TS) · 127.0.0.1:5090')
rect(s, Inches(11.3), y0, Inches(1.45), Inches(1.25), fill=BRAND, radius=True)
text(s, Inches(11.3), y0, Inches(1.45), Inches(1.25), [[('PostgreSQL 17', {'bold': True, 'color': WHITE, 'size': 14})], [('via Prisma 6', {'color': BRAND_LINE, 'size': 11})]], align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
mid = y0 + Inches(0.62)
arrow(s, Inches(3.3), mid, Inches(4.0), mid)
arrow(s, Inches(5.9), mid, Inches(6.55), mid)
arrow(s, Inches(8.15), mid, Inches(8.8), mid)
arrow(s, Inches(10.8), mid, Inches(11.3), mid)
arrow(s, Inches(3.3), y0 + Inches(3.5), Inches(4.4), y0 + Inches(1.25), color=WARN)
text(s, Inches(3.45), Inches(2.0), Inches(0.6), Inches(0.3), 'HTTPS', size=9, color=MUTED)
text(s, Inches(5.98), Inches(2.0), Inches(0.6), Inches(0.3), 'HTTP', size=9, color=MUTED)
lanes = [
    ('Submit path', 'Idempotency-Key + fingerprint → one transaction, row lock, attempt recorded, receipt from a sequence. No reply → GET /attempts/:id → Reached / Never arrived / Rejected.', BRAND_DARK),
    ('Café path', 'Pairing code → phone approves → print-only token, 15 min, checked on every request; allowlist projection masks on the server; revoke pushed live.', WARN),
    ('Sync path', 'Edit operations with device-made ids, per-field versions, conflicts held for a choice; Socket.IO push with a 3 s poll fallback; heartbeats for presence.', OK),
]
for i, (t, body, c) in enumerate(lanes):
    x = Inches(4.0) + i * Inches(2.95)
    rect(s, x, Inches(3.65), Inches(2.8), Inches(2.3), fill=WHITE, line=LINE, radius=True)
    rect(s, x, Inches(3.65), Inches(0.08), Inches(2.3), fill=c)
    text(s, x + Inches(0.22), Inches(3.75), Inches(2.45), Inches(0.35), t, size=14, color=c, bold=True)
    text(s, x + Inches(0.22), Inches(4.12), Inches(2.45), Inches(1.8), body, size=11.5, color=INK, spacing=1.12)
text(s, Inches(4.0), Inches(6.02), Inches(8.75), Inches(0.5), 'No state in server memory: sessions, presence, café sessions, submit attempts and rate-limit counters live in Postgres.', size=12, color=MUTED)
text(s, Inches(0.6), Inches(6.55), Inches(12.1), Inches(0.45), [[('Live: ', {'bold': True, 'color': BRAND_DARK}), (URL, {'bold': True, 'color': BRAND, 'link': URL}), ('   ·   Oracle Cloud VM (Mumbai), systemd, git SHA on /healthz', {'color': MUTED})]], size=15)
notes(s, 'Maps to "Web Dev architecture". The live URL is on this slide (and slide 1) as the submission rules ask.')

# 6 · Web Dev checklist ----------------------------------------------------------------------
s = frame('Web Dev checklist', 'Web Dev architecture · checklist', 6)
rows = [
    ('Frontend', 'React 19.3 + Vite 8.4, TypeScript 7.0; IndexedDB (idb 8); hand-written service worker; works at 375 px; system fonts, inline SVG icons'),
    ('Backend', 'Node 24.21 running TypeScript directly (no server build step); Express 5.3; Socket.IO 4.8 for live push'),
    ('Database', 'PostgreSQL 17 via Prisma 6.19; versioned migrations; unique constraints + a sequence for receipts'),
    ('APIs', 'REST/JSON: POST /api/application/submit (Idempotency-Key), GET /api/application/attempts/:id, POST /api/application/edits, /api/devices/*, /api/cafe/*; Socket.IO events for changes, conflicts, café sessions'),
    ('Auth', 'Demo OTP on screen (6 digits, 5 min, 5 tries) → HttpOnly session cookie per device; café: bearer token per tab, print-only scope, 15-min expiry checked per request'),
    ('Hosting & deploy', 'Oracle Cloud VM (Mumbai) → Cloudflare → Caddy → Express on 127.0.0.1:5090; systemd; deploy.sh runs migrations; git SHA on /healthz'),
    ('Performance', 'One transaction per submit, DB pool 20 / 10 s; per-IP rate limits; café and QR code split out; initial JS 117 KB gzipped'),
    ('Key libraries', 'React, Vite, Express, Socket.IO, Prisma, idb, qrcode; tested with Vitest and Playwright; linted with oxlint'),
]
tbl = s.shapes.add_table(len(rows), 2, Inches(0.6), Inches(1.8), Inches(12.1), Inches(4.9)).table
tbl.columns[0].width = Inches(2.1)
tbl.columns[1].width = Inches(10.0)
for r, (k, v) in enumerate(rows):
    for c, val in enumerate((k, v)):
        cell = tbl.cell(r, c)
        cell.fill.solid()
        cell.fill.fore_color.rgb = BRAND_TINT if c == 0 else (WHITE if r % 2 == 0 else SUNK)
        cell.margin_left = cell.margin_right = Inches(0.12)
        cell.margin_top = cell.margin_bottom = Inches(0.05)
        cell.vertical_anchor = MSO_ANCHOR.MIDDLE
        tf = cell.text_frame
        tf.word_wrap = True
        p = tf.paragraphs[0]
        p.text = ''
        run = p.add_run()
        run.text = val
        run.font.name = FONT
        run.font.size = Pt(13 if c == 0 else 12)
        run.font.bold = c == 0
        run.font.color.rgb = BRAND_DARK if c == 0 else INK
notes(s, 'Maps to the Web Dev checklist the portal asks for: frontend, backend, database, APIs, authentication and authorization, hosting and deployment, architecture (slide 5), performance, key libraries.')

# 7 · Sync, conflicts & resume ----------------------------------------------------------------
s = frame('Resume anywhere; ask, never guess', 'Solution · sync & conflicts', 7)
bullets(s, Inches(0.6), Inches(1.8), Inches(4.65), Inches(5.0), [
    'Every change is written to IndexedDB at once: outbox, step, field and caret, open document, crop box and zoom.',
    'Another device offers to resume exactly there, even mid photo-crop with a document open.',
    'Edits carry ids made on the device: a replayed request is never applied twice.',
    'Two devices changed the same field? It asks which one is right; the others merge on their own; the losing value stays in the log.',
    'Laptop keystroke on the tablet in about 0.5–0.7 s (incl. the 500 ms autosave pause); 2.7–2.9 s on the poll fallback.',
], size=14.5, gap=9)
text(s, Inches(5.5), Inches(1.75), Inches(7.2), Inches(0.3), 'Tablet: the offer to resume, while the laptop is offline', size=11, color=MUTED)
picture(s, 'resume-tablet.png', Inches(5.5), Inches(2.05), w=Inches(7.2))
text(s, Inches(5.5), Inches(4.3), Inches(7.2), Inches(0.3), 'Laptop back online: the conflict', size=11, color=MUTED)
picture(s, 'conflict.png', Inches(5.5), Inches(4.6), w=Inches(6.6))
notes(s, 'Screenshots from the recorded demo. Sync latency measured on the QA server (build log, round 03).')

# 8 · Café handoff & masking ---------------------------------------------------------------------
s = frame('A café can print. It never receives the numbers.', 'Solution · café handoff & masking', 8)
picture(s, 'cafe-approve.png', Inches(0.6), Inches(1.8), h=Inches(4.7))
text(s, Inches(0.6), Inches(6.58), Inches(2.6), Inches(0.25), 'Phone: approve', size=10, color=MUTED)
picture(s, 'cafe-masked.png', Inches(3.32), Inches(1.8), h=Inches(4.6))
text(s, Inches(3.0), Inches(6.48), Inches(5.0), Inches(0.25), 'Café PC: steps locked, numbers masked', size=10, color=MUTED)
bullets(s, Inches(8.55), Inches(1.8), Inches(4.2), Inches(5.0), [
    'Café shows a QR + 6-digit code (2 minutes, single use; 5 wrong codes lock pairing).',
    'The phone sees exactly what the café will see, then approves: Print only · Bank and Aadhaar hidden · 15 minutes.',
    'Allowlist projection on the server: numbers are masked before they are sent. A test fails if any café response holds 12 digits in a row.',
    'Print data fetched once; the session ends when the print dialog closes.',
    'Revoke from the phone: café blank in 15–104 ms (2.3–2.8 s on the poll fallback). Every step in an audit log.',
], size=13.5, gap=8)
notes(s, 'Revoke latency measured on the QA server (build log, round 02).')

# 9 · What we measured ---------------------------------------------------------------------------
s = frame('What we measured', 'Impact & demo · evidence', 9)
meas = [
    ('Exactly-once under load', '1,000 applications × 3 duplicate submits at once → 1,000 submissions, 0 duplicates (p95 6.8 s in waves of 750 simultaneous requests)'),
    ('Burst', '200 at once (50 × 3 duplicates + 1 rival) → 0 duplicates, p95 1.99 s; a single submit 28 ms'),
    ('Crash', 'kill -9 of the server mid-demo → back in 3.6 s; values, open conflict, café session and receipt intact'),
    ('Sync', 'laptop → tablet about 0.5–0.7 s (incl. the 500 ms autosave pause); 2.7–2.9 s with the socket blocked'),
    ('Café revoke', 'café screen blank 15–104 ms after the tap; 2.3–2.8 s on the 3 s poll'),
    ('Offline', 'form painted in 84–365 ms after an offline reload (service worker)'),
    ('Through Cloudflare', 'p50 42–47 ms, p95 62–78 ms (measured from the VM); the app itself ~2 ms'),
    ('Hostile input', '~980 malformed requests over 18 endpoints → 0 server errors'),
    ('Tests', '217 unit + integration tests on a real Postgres; browser tests at 375 px and 1440 px'),
]
tbl = s.shapes.add_table(len(meas), 2, Inches(0.6), Inches(1.75), Inches(12.1), Inches(5.0)).table
tbl.columns[0].width = Inches(2.7)
tbl.columns[1].width = Inches(9.4)
for r, (k, v) in enumerate(meas):
    for c, val in enumerate((k, v)):
        cell = tbl.cell(r, c)
        cell.fill.solid()
        cell.fill.fore_color.rgb = BRAND_TINT if c == 0 else (WHITE if r % 2 == 0 else SUNK)
        cell.margin_left = cell.margin_right = Inches(0.12)
        cell.margin_top = cell.margin_bottom = Inches(0.04)
        cell.vertical_anchor = MSO_ANCHOR.MIDDLE
        p = cell.text_frame.paragraphs[0]
        p.text = ''
        run = p.add_run()
        run.text = val
        run.font.name = FONT
        run.font.size = Pt(13 if c == 0 else 12.5)
        run.font.bold = c == 0
        run.font.color.rgb = BRAND_DARK if c == 0 else INK
        cell.text_frame.word_wrap = True
notes(s, 'Every number traces to a measured value in the build log; see docs/deck/number-trace.md. Load and restart on the QA copy of the deployed build on the same VM (2 ARM cores).')

# 10 · Limitations ------------------------------------------------------------------------------
s = frame('Honest limitations', 'Impact & demo · limits', 10)
bullets(s, Inches(0.6), Inches(1.8), Inches(5.9), Inches(5.0), [
    'No real OTP, Aadhaar, DigiLocker or SMS: the OTP is shown on screen and labelled as a demo.',
    'Demo data only: Aadhaar-style numbers start with 1, the phone is shown masked, certificates are watermarked SAMPLE.',
    'Network failures in the demo are simulations, switched on per sandbox and labelled SIMULATION.',
    'Rate limits protect the shared demo; at most 500 sandboxes at once, 48 hours each.',
], size=15, gap=12)
bullets(s, Inches(6.8), Inches(1.8), Inches(5.95), Inches(5.0), [
    'Response times measured from the VM through Cloudflare: not a visitor\'s own distance to the edge.',
    'Lid-close and signal loss tested by taking a browser offline or closing it, not on real hardware; café printing tested headless.',
    'One VM, one process: no server state in memory, but scale-out (Redis adapter for Socket.IO) is not built.',
    'Not done: an automated accessibility audit, a real Android/Firefox device matrix.',
], size=15, gap=12)
notes(s, 'Same list as the README.')

# 11 · Thank you ---------------------------------------------------------------------------------
s = prs.slides.add_slide(BLANK)
rect(s, 0, 0, W, H, fill=BRAND)
text(s, Inches(0.8), Inches(1.6), Inches(11.7), Inches(1.0), 'Thank you', size=54, color=WHITE, bold=True)
text(s, Inches(0.8), Inches(2.75), Inches(11.7), Inches(0.9), 'Websites shouldn\'t make you guess. Final Submit remembers what you did, and tells you the truth about it.', size=22, color=WHITE, spacing=1.2)
text(s, Inches(0.8), Inches(4.1), Inches(11.7), Inches(0.8), [[('Try it  ', {'size': 18, 'color': BRAND_LINE, 'bold': True}), (URL, {'size': 30, 'color': WHITE, 'bold': True})]])
text(s, Inches(0.8), Inches(5.0), Inches(11.7), Inches(0.5), '"Try it as Rohit" gives you a private sandbox; the café is a private window at /cafe.', size=16, color=BRAND_LINE)
text(s, Inches(0.8), Inches(6.55), Inches(11.7), Inches(0.5), 'Built with AI assistance (Claude Code), disclosed in the README. Open-source libraries credited there.', size=13, color=BRAND_LINE)

prs.save(OUT)
print('wrote', os.path.relpath(OUT, os.getcwd()), len(prs.slides), 'slides')
