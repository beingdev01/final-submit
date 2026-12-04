import { describe, expect, it } from 'vitest';
import type { ApplicationDto } from '../../../../shared/api.ts';
import { mergeApp } from './merge.ts';

const base: ApplicationDto = {
  applicationNo: 'FS-TEST-0001',
  epoch: 0,
  status: 'draft',
  currentStep: 3,
  deadline: { iso: '', full: '', time: '', passed: false },
  fields: { annualIncome: { value: '', version: 1 }, ifsc: { value: '', version: 1 } },
  documents: { photo: null, incomeCert: null, casteCert: null },
  receipt: null,
  conflicts: [],
  closedConflicts: [],
};

describe('mergeApp', () => {
  it('a stale GET cannot undo a field this device just saved', () => {
    const cur = { ...base, fields: { ...base.fields, annualIncome: { value: '180000', version: 2 } } };
    const staleGet = base; // read before the save committed
    expect(mergeApp(cur, staleGet).fields.annualIncome).toEqual({ value: '180000', version: 2 });
  });
  it('a newer server value wins', () => {
    const next = { ...base, fields: { ...base.fields, ifsc: { value: 'DEMO0004812', version: 5 } } };
    expect(mergeApp(base, next).fields.ifsc?.value).toBe('DEMO0004812');
  });
  it('a new epoch (demo reset) replaces everything', () => {
    const cur = { ...base, status: 'submitted' as const, fields: { ...base.fields, ifsc: { value: 'X', version: 9 } } };
    const next = { ...base, epoch: 1 };
    expect(mergeApp(cur, next)).toBe(next);
  });
  it('status never goes back to draft within an epoch, and documents are not lost', () => {
    const meta = { sha256: 'a', mime: 'image/png', size: 1 };
    const cur = { ...base, status: 'submitted' as const, documents: { ...base.documents, photo: meta } };
    const merged = mergeApp(cur, base);
    expect(merged.status).toBe('submitted');
    expect(merged.documents.photo).toEqual(meta);
  });
});

describe('mergeFields (pushes and sync replies)', () => {
  it('takes newer versions only', async () => {
    const { mergeFields } = await import('./merge.ts');
    const cur = { ...base, fields: { ...base.fields, ifsc: { value: 'DEMO0004812', version: 5 } } };
    const out = mergeFields(cur, { ifsc: { value: 'OLD', version: 4 }, annualIncome: { value: '180000', version: 2 } });
    expect(out.fields.ifsc).toEqual({ value: 'DEMO0004812', version: 5 });
    expect(out.fields.annualIncome).toEqual({ value: '180000', version: 2 });
    expect(mergeFields(cur, {})).toBe(cur);
  });
});
