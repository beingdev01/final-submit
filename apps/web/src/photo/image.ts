// Image work in the browser, with canvas only (no image library): working
// copies, document resizing, the 240×300 crop and its size search.

import type { CropBox, CropReadout } from '../../../../shared/api.ts';
import { DOC_EDGE, DOC_MAX_BYTES, PHOTO_OUT, PHOTO_WORKING_EDGE } from '../../../../shared/form.ts';
import { fitUnder } from './fit.ts';

/** Aim for a working copy of about 150–300 KB (the server accepts up to 400). */
export const WORKING_TARGET_BYTES = 300 * 1024;
export const PHOTO_MAX_BYTES = 20 * 1024;
export const ASPECT = PHOTO_OUT.width / PHOTO_OUT.height; // 0.8

export async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob);
  } catch {
    throw new Error('This file is not an image this browser can open. Choose a JPEG, PNG or WebP photo.');
  }
}

type AnyCanvas = HTMLCanvasElement;

function canvas(w: number, h: number): AnyCanvas {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/**
 * JPEG-encode a canvas, synchronously, then yield so the page can paint.
 * Not toBlob()/convertToBlob(): Chrome runs those encoders in idle time, and
 * after pointer input (dragging the crop box) they were seen to stall for
 * seconds, leaving the size readout on "Measuring…". A 240×300 encode takes
 * a few milliseconds this way.
 */
async function toBlob(c: AnyCanvas, q: number): Promise<Blob> {
  const url = c.toDataURL('image/jpeg', q);
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await new Promise((r) => setTimeout(r, 0));
  return new Blob([bytes], { type: 'image/jpeg' });
}

function ctx2d(c: AnyCanvas): CanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (!g) throw new Error('This browser cannot edit images.');
  return g;
}

/** JPEG has no transparency: flatten onto the surface colour, not black. */
function matte(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--color-surface').trim() || 'white';
}

function draw(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, w: number, h: number): AnyCanvas {
  const c = canvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.fillStyle = matte();
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

/** Resize to `edge` px on the long side (never up), then fit under `maxBytes`. */
async function resizeAndFit(bmp: ImageBitmap, edge: number, maxBytes: number): Promise<{ blob: Blob; width: number; height: number }> {
  const base = Math.min(1, edge / Math.max(bmp.width, bmp.height));
  const drawn = new Map<number, AnyCanvas>();
  const at = (scale: number) => {
    let c = drawn.get(scale);
    if (!c) {
      c = draw(bmp, 0, 0, bmp.width, bmp.height, bmp.width * base * scale, bmp.height * base * scale);
      drawn.set(scale, c);
    }
    return c;
  };
  const r = await fitUnder(async (scale, q) => toBlob(at(scale), q), maxBytes);
  const c = at(r.scale);
  return { blob: r.best, width: c.width, height: c.height };
}

/** The photo's working copy: 1200 px long edge, about 150–300 KB. */
export async function makeWorkingCopy(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await decode(file);
  try {
    return await resizeAndFit(bmp, PHOTO_WORKING_EDGE, WORKING_TARGET_BYTES);
  } finally {
    bmp.close();
  }
}

/** A certificate image: 1600 px long edge, at most 400 KB. */
export async function compressDocument(file: Blob): Promise<Blob> {
  const bmp = await decode(file);
  try {
    return (await resizeAndFit(bmp, DOC_EDGE, DOC_MAX_BYTES.incomeCert)).blob;
  } finally {
    bmp.close();
  }
}

/** The final photo: the crop box drawn at 240×300, at most 20 KB. */
export async function renderCrop(src: ImageBitmap, box: CropBox): Promise<{ blob: Blob; readout: CropReadout }> {
  const drawn = new Map<number, AnyCanvas>();
  const at = (scale: number) => {
    let c = drawn.get(scale);
    if (!c) {
      c = draw(src, box.x, box.y, box.w, box.h, PHOTO_OUT.width * scale, PHOTO_OUT.height * scale);
      drawn.set(scale, c);
    }
    return c;
  };
  const r = await fitUnder(async (scale, q) => toBlob(at(scale), q), PHOTO_MAX_BYTES);
  return {
    blob: r.best,
    readout: { firstBytes: r.firstBytes, finalBytes: r.best.size, quality: r.quality, scale: r.scale },
  };
}

export async function sha256OfBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- Crop box geometry (working-copy pixels, always 4:5) ---------------------

/** The largest 4:5 box that fits, centred. Zoom 1. */
export function defaultBox(w: number, h: number): CropBox {
  const bw = Math.min(w, h * ASPECT);
  const bh = bw / ASPECT;
  return { x: Math.round((w - bw) / 2), y: Math.round((h - bh) / 2), w: Math.round(bw), h: Math.round(bh), zoom: 1 };
}

export function clampBox(b: CropBox, w: number, h: number): CropBox {
  const bw = Math.min(b.w, w);
  const bh = Math.min(b.h, h);
  return {
    x: Math.round(Math.min(Math.max(0, b.x), w - bw)),
    y: Math.round(Math.min(Math.max(0, b.y), h - bh)),
    w: Math.round(bw),
    h: Math.round(bh),
    zoom: Math.round(b.zoom * 100) / 100,
  };
}

/** Zoom keeps the box centre where it is. */
export function zoomBox(b: CropBox, w: number, h: number, zoom: number): CropBox {
  const full = defaultBox(w, h);
  const bw = full.w / zoom;
  const bh = full.h / zoom;
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return clampBox({ x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, zoom }, w, h);
}

/** A stand-in portrait (900×1200) for judges without a photo to hand. Has
 * texture, so the 20 KB search has real work to do. */
export async function samplePhoto(colors: { bg: string; figure: string; text: string; font: string }): Promise<Blob> {
  const c = canvas(900, 1200);
  const g = ctx2d(c);
  const grad = g.createLinearGradient(0, 0, 900, 1200);
  grad.addColorStop(0, colors.bg);
  grad.addColorStop(1, colors.figure);
  g.fillStyle = grad;
  g.fillRect(0, 0, 900, 1200);
  // Fabric-like texture (deterministic).
  let seed = 4821;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  g.globalAlpha = 0.08;
  for (let i = 0; i < 2500; i++) {
    g.fillStyle = rnd() > 0.5 ? colors.figure : colors.bg;
    g.fillRect(rnd() * 900, rnd() * 1200, 2 + rnd() * 6, 2 + rnd() * 6);
  }
  g.globalAlpha = 1;
  g.fillStyle = colors.figure;
  g.beginPath();
  g.arc(450, 470, 190, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(450, 1200, 380, 420, 0, Math.PI, 0);
  g.fill();
  g.fillStyle = colors.text;
  g.font = `bold 64px ${colors.font}`;
  g.textAlign = 'center';
  g.fillText('SAMPLE PHOTO', 450, 120);
  g.font = `32px ${colors.font}`;
  g.fillText('Demo only · not a real person', 450, 170);
  return toBlob(c, 0.9);
}
