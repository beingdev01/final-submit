#!/usr/bin/env python3
"""Cut the raw demo recordings into one clip per shot (brief 08).

Reads docs/video-raw/marks.json (written by record-demo.ts) and writes:
  full/<device>.mp4      each device's whole recording, H.264 (the .webm is removed)
  shots/<shot>.mp4       one clip per shot (0.5 s of padding each side), H.264, no audio
  shots/<still>.mp4      title/end cards and the café's network response, from stills/
  checks/<shot>-<n>.png  the video frame matching each "check" screenshot (what the
                         script claims is on screen), found by image difference

The video timeline lags the recorder's clock by a varying amount (frames queue
when the machine is busy). Each check's live screenshot is matched against the
frames around its mark; the median lag per device shifts that device's clips.

  python3 docs/video-raw/cut-shots.py        # needs ffmpeg and Pillow
"""
import json
import os
import statistics
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
PAD = 0.5


def run(args):
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"ffmpeg failed: {' '.join(args)}\n{r.stderr[-2000:]}")


def duration(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True).stdout.strip()
    return float(out)


def small(img):
    return img.convert('L').resize((240, int(240 * img.height / img.width)))


def match(video, at, screenshot):
    """The frame in [at - 1, at + 8] s closest to the screenshot: (time, difference 0-255)."""
    ref = small(Image.open(screenshot))
    with tempfile.TemporaryDirectory() as tmp:
        t0 = max(0.0, at - 1.0)
        run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{t0:.2f}', '-t', '9', '-i', video, '-vf', 'fps=5', os.path.join(tmp, 'f%04d.png')])
        best = (None, 999.0)
        for name in sorted(os.listdir(tmp)):
            i = int(name[1:5]) - 1
            fr = Image.open(os.path.join(tmp, name))
            if fr.size != Image.open(screenshot).size:
                fr = fr.resize(Image.open(screenshot).size)
            diff = ImageStat.Stat(ImageChops.difference(small(fr), ref)).mean[0]
            if diff < best[1]:
                best = (t0 + i / 5, diff)
        return best


def main():
    meta = json.load(open(os.path.join(HERE, 'marks.json')))
    for d in ('shots', 'checks'):
        os.makedirs(os.path.join(HERE, d), exist_ok=True)
        for f in os.listdir(os.path.join(HERE, d)):
            os.remove(os.path.join(HERE, d, f))

    # Whole recordings: webm -> mp4 (editors take H.264 more happily than VP8).
    for device, rel in meta['files'].items():
        src = os.path.join(HERE, rel)
        mp4 = src[:-5] + '.mp4'
        if os.path.exists(src):
            run(['ffmpeg', '-y', '-loglevel', 'error', '-i', src, '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p', '-an', mp4])
            os.remove(src)
        meta['files'][device] = rel[:-5] + '.mp4'

    shots = {}
    for m in meta['marks']:
        s = shots.setdefault(m['shot'], {'device': m['device'], 'start': None, 'end': None, 'checks': []})
        if m['kind'] == 'start':
            s['start'] = m['at']
        elif m['kind'] == 'end':
            s['end'] = m['at']
        else:
            s['checks'].append(m)

    # Match every check that has a live screenshot; measure the lag per device.
    lags = {}
    for name, sh in shots.items():
        src = os.path.join(HERE, meta['files'][sh['device']])
        for c in sh['checks']:
            if c.get('screenshot') and os.path.exists(os.path.join(HERE, c['screenshot'])):
                t, diff = match(src, c['at'], os.path.join(HERE, c['screenshot']))
                c['matched_at'], c['diff'] = round(t, 2), round(diff, 2)
                lags.setdefault(sh['device'], []).append(t - c['at'])
    lag = {d: round(statistics.median(v), 2) for d, v in lags.items()}
    print('video lag behind the clock, per device (s):', lag)

    inventory = []
    for name, sh in sorted(shots.items()):
        src = os.path.join(HERE, meta['files'][sh['device']])
        total = duration(src)
        dl = lag.get(sh['device'], 0.0)
        start = max(0.0, sh['start'] + dl - PAD)
        end = min(total, sh['end'] + dl + PAD)
        out = os.path.join(HERE, 'shots', f'{name}.mp4')
        run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{start:.2f}', '-to', f'{end:.2f}', '-i', src, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-an', out])
        checks = []
        limit = 9.0 if sh['device'] == 'phone' else 4.0  # phone: 374 px video vs a 375 px screenshot
        for i, c in enumerate(sh['checks'], 1):
            last = i == len(sh['checks'])
            if 'matched_at' in c and (c['diff'] <= limit or not last):
                at, how = c['matched_at'], f"matched to the live screenshot (difference {c['diff']}/255)"
            elif 'matched_at' in c:
                # Taken mid-scroll: no frame lines up pixel for pixel. Every shot ends on a
                # pause on its final state, so its last frame shows the claim.
                at, how = end - 0.2, f"the clip's final frame (best match {c['diff']}/255: the screenshot was taken mid-scroll)"
            else:
                at, how = min(total - 0.1, c['at'] + dl + 0.2), 'mark + device lag (no screenshot: a state seen from inside the page)'
            png = os.path.join(HERE, 'checks', f'{name}-{i}.png')
            run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{at:.2f}', '-i', src, '-frames:v', '1', png])
            checks.append({'at_in_clip': round(at - start, 1), 'frame': f'checks/{name}-{i}.png', 'live_screenshot': c.get('screenshot'), 'how': how, 'claim': c.get('note', '')})
        inventory.append({'shot': name, 'device': sh['device'], 'clip': f'shots/{name}.mp4', 'seconds': round(end - start, 1), 'from': f"{meta['files'][sh['device']]} @ {start:.1f}–{end:.1f} s", 'checks': checks})

    for st in meta.get('stills', []):
        png = os.path.join(HERE, 'stills', f"{st['name']}.png")
        out = os.path.join(HERE, 'shots', f"{st['name']}.mp4")
        run(['ffmpeg', '-y', '-loglevel', 'error', '-loop', '1', '-t', str(st['seconds']), '-i', png, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-an', out])
        inventory.append({'shot': st['name'], 'device': 'still', 'clip': f"shots/{st['name']}.mp4", 'seconds': st['seconds'], 'from': f"stills/{st['name']}.png", 'checks': [{'at_in_clip': 0, 'frame': f"stills/{st['name']}.png", 'claim': st['note']}]})

    inventory.sort(key=lambda x: x['shot'])
    json.dump({'base': meta['base'], 'videoLagSeconds': lag, 'recordedAt': meta['recordedAt'], 'application': meta['application'], 'receipt': meta['receipt'], 'syncApplication': meta['syncApplication'], 'shots': inventory}, open(os.path.join(HERE, 'inventory.json'), 'w'), indent=2, ensure_ascii=False)
    json.dump(meta, open(os.path.join(HERE, 'marks.json'), 'w'), indent=2, ensure_ascii=False)
    for x in inventory:
        print(f"{x['shot']:34} {x['seconds']:5.1f} s  {len(x['checks'])} check(s)")


main()
