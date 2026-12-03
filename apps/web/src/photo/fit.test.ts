import { describe, expect, it } from 'vitest';
import { fitUnder, kb, searchQuality } from './fit.ts';

/** A fake JPEG encoder: size grows with quality and with scale². */
const fake = (bytesAtFull: number) => (scale: number, q: number) => Promise.resolve({ size: Math.round(bytesAtFull * q * scale * scale), q, scale });

describe('quality search', () => {
  it('takes 0.92 when it already fits (1 encode)', async () => {
    const r = await searchQuality((q) => fake(10_000)(1, q), 20_480);
    expect(r).toMatchObject({ ok: true, quality: 0.92, tries: 1 });
  });

  it('halves the interval, never more than 8 encodes, and keeps the best that fits', async () => {
    const calls: number[] = [];
    const r = await searchQuality((q) => {
      calls.push(q);
      return fake(40_000)(1, q);
    }, 20_480);
    expect(calls.length).toBeLessThanOrEqual(8);
    expect(calls[0]).toBe(0.92);
    expect(calls[1]).toBe(0.4);
    expect(r.ok).toBe(true);
    expect(r.best.size).toBeLessThanOrEqual(20_480);
    expect(r.quality).toBeGreaterThan(0.45); // 0.512 is the true limit
    expect(r.quality).toBeLessThanOrEqual(0.512);
    expect(r.first.size).toBe(36_800); // "36 KB → …"
  });

  it('reports not ok when even 0.40 is too big', async () => {
    const r = await searchQuality((q) => fake(100_000)(1, q), 20_480);
    expect(r).toMatchObject({ ok: false, quality: 0.4, tries: 2 });
  });
});

describe('fit with shrink', () => {
  it('shrinks 10% at a time until 0.40 fits', async () => {
    const r = await fitUnder(fake(100_000), 20_480);
    expect(r.scale).toBe(0.656); // 0.9^4: 100000·0.4·0.43 = 17.2 KB fits; 0.9^3 = 29 KB does not
    expect(r.best.size).toBeLessThanOrEqual(20_480);
    expect(r.firstBytes).toBe(92_000);
  });

  it('does not shrink when quality alone is enough', async () => {
    const r = await fitUnder(fake(30_000), 20_480);
    expect(r.scale).toBe(1);
  });

  it('formats sizes', () => {
    expect(kb(20_070)).toBe('19.6 KB');
    expect(kb(250_000)).toBe('244 KB');
  });
});
