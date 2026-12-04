import { describe, expect, it } from 'vitest';
import { FIELDS } from '../../../../shared/form.ts';
import { SECTIONS, sectionsFor } from './sections.ts';

describe('form sections (presentation only)', () => {
  it('every field of steps 1-4 is listed in exactly one section of its own step', () => {
    const seen = new Map<string, number>();
    for (const [step, sections] of Object.entries(SECTIONS)) {
      for (const s of sections) {
        for (const id of s.fields) {
          expect(FIELDS.find((f) => f.id === id)?.step, `${id} is on step ${step}`).toBe(Number(step));
          seen.set(id, (seen.get(id) ?? 0) + 1);
        }
      }
    }
    for (const f of FIELDS.filter((x) => x.step <= 4)) expect(seen.get(f.id), f.id).toBe(1);
  });

  it('no step needs the "Other details" fallback, and steps 5-6 have no sections', () => {
    for (const step of [1, 2, 3, 4] as const) {
      expect(sectionsFor(step).map((s) => s.title)).not.toContain('Other details');
      expect(sectionsFor(step).flatMap((s) => s.fields).length).toBe(FIELDS.filter((f) => f.step === step).length);
    }
    expect(sectionsFor(5)).toEqual([]);
    expect(sectionsFor(6)).toEqual([]);
  });
});
