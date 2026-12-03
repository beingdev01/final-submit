// Fitting an image under a byte limit. Pure (the encoder is passed in), so it
// is unit-tested without a browser.
//
//   1. Try JPEG quality 0.92. Fits? Done.
//   2. Else search 0.40–0.92 by halving the interval: at most 8 encodes in all,
//      keeping the highest quality that fits.
//   3. Even 0.40 too big? Shrink the output 10% and search again.

export const Q_MIN = 0.4;
export const Q_MAX = 0.92;
export const MAX_TRIES = 8;

export interface Encoded {
  size: number;
}

export interface QualityResult<B extends Encoded> {
  ok: boolean;
  quality: number;
  best: B;
  /** Size at Q_MAX: what you would get without fitting ("23 KB → …"). */
  first: B;
  tries: number;
}

export async function searchQuality<B extends Encoded>(
  encode: (q: number) => Promise<B>,
  maxBytes: number,
  lo = Q_MIN,
  hi = Q_MAX,
  maxTries = MAX_TRIES,
): Promise<QualityResult<B>> {
  const first = await encode(hi);
  if (first.size <= maxBytes) return { ok: true, quality: hi, best: first, first, tries: 1 };
  const low = await encode(lo);
  let tries = 2;
  if (low.size > maxBytes) return { ok: false, quality: lo, best: low, first, tries };
  let best = { q: lo, b: low };
  let a = lo;
  let b = hi;
  while (tries < maxTries) {
    const m = Math.round(((a + b) / 2) * 1000) / 1000;
    const out = await encode(m);
    tries += 1;
    if (out.size <= maxBytes) {
      best = { q: m, b: out };
      a = m;
    } else {
      b = m;
    }
  }
  return { ok: true, quality: best.q, best: best.b, first, tries };
}

export interface FitResult<B extends Encoded> {
  best: B;
  quality: number;
  /** 1 unless the image had to be shrunk. */
  scale: number;
  /** Size at Q_MAX and full scale. */
  firstBytes: number;
  encodes: number;
}

export async function fitUnder<B extends Encoded>(
  encodeAt: (scale: number, q: number) => Promise<B>,
  maxBytes: number,
  maxShrinks = 8,
): Promise<FitResult<B>> {
  let scale = 1;
  let firstBytes: number | null = null;
  let encodes = 0;
  for (let i = 0; i <= maxShrinks; i++) {
    const s = scale;
    const r = await searchQuality((q) => encodeAt(s, q), maxBytes);
    encodes += r.tries;
    firstBytes ??= r.first.size;
    if (r.ok) return { best: r.best, quality: r.quality, scale: s, firstBytes, encodes };
    scale = Math.round(scale * 0.9 * 1000) / 1000;
  }
  throw new Error('This image cannot be made small enough. Try a simpler photo.');
}

/** "19.6 KB" (one decimal under 100 KB). */
export function kb(bytes: number): string {
  const k = bytes / 1024;
  return k < 100 ? `${k.toFixed(1)} KB` : `${Math.round(k)} KB`;
}
