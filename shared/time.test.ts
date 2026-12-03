import { describe, expect, it } from 'vitest';
import { formatIst, formatIstTime } from './time.ts';

describe('IST formatting', () => {
  it('converts UTC to IST and labels it', () => {
    expect(formatIst(new Date('2026-12-03T12:30:00Z'))).toBe('03 Dec 2026, 18:00:00 IST');
  });

  it('rolls the date over at IST midnight, with 00 not 24', () => {
    expect(formatIst(new Date('2026-12-05T18:30:00Z'))).toBe('06 Dec 2026, 00:00:00 IST');
  });

  it('formats the receipt time from the demo script', () => {
    expect(formatIstTime(new Date('2026-12-05T18:11:07Z'))).toBe('23:41:07 IST');
  });
});
