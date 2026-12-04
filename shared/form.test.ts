import { createHash, webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FIELDS,
  canonicalSnapshot,
  displayValue,
  fieldDef,
  formatDate,
  formatReceiptNo,
  maskAadhaar,
  maskAccount,
  maskMobile,
  normalizeValue,
  validateDraft,
  snapshotDiff,
  validateField,
  validateSnapshot,
  type FormSnapshot,
} from './form.ts';

const snap: FormSnapshot = {
  fields: Object.fromEntries(FIELDS.map((f) => [f.id, `v-${f.id}`])),
  docs: { photo: 'a'.repeat(64), incomeCert: 'b'.repeat(64), casteCert: 'c'.repeat(64) },
};

describe('canonical snapshot + hash', () => {
  it('is independent of object key order', () => {
    const reversed: FormSnapshot = {
      fields: Object.fromEntries(Object.entries(snap.fields).reverse()),
      docs: { casteCert: snap.docs.casteCert, incomeCert: snap.docs.incomeCert, photo: snap.docs.photo },
    };
    expect(canonicalSnapshot(reversed)).toBe(canonicalSnapshot(snap));
  });

  it('escapes values so a newline cannot forge another field', () => {
    const a = { ...snap, fields: { ...snap.fields, address: 'x\nifsc="EVIL"' } };
    expect(canonicalSnapshot(a).split('\n')).toHaveLength(1 + FIELDS.length + 3);
  });

  it('WebCrypto (browser) and node:crypto (server) agree', async () => {
    const text = canonicalSnapshot(snap);
    const web = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
    expect(web).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });

  it('names the fields that differ', () => {
    const b = { ...snap, fields: { ...snap.fields, ifsc: 'DEMO0004812' } };
    expect(snapshotDiff(snap, b)).toEqual([{ id: 'ifsc', label: 'IFSC', step: 4 }]);
  });
});

describe('validation', () => {
  const def = (id: string) => fieldDef(id)!;
  it('enforces the demo Aadhaar rule', () => {
    expect(validateField(def('aadhaar'), '123456789012')).toBeNull();
    expect(validateField(def('aadhaar'), '234567890123')).toMatch(/starting with 1/);
    expect(validateField(def('aadhaar'), '12345')).toMatch(/12 digits/);
  });
  it('checks IFSC, percent and PIN', () => {
    expect(validateField(def('ifsc'), 'DEMO0004821')).toBeNull();
    expect(validateField(def('ifsc'), 'DEMO1004821')).not.toBeNull();
    expect(validateField(def('lastExamPercent'), '78.4')).toBeNull();
    expect(validateField(def('lastExamPercent'), '101')).not.toBeNull();
    expect(validateField(def('pincode'), '261001')).toBeNull();
  });
  it('rejects impossible or out-of-range dates', () => {
    expect(validateField(def('dob'), '2006-03-14')).toBeNull();
    expect(validateField(def('dob'), '2006-02-31')).not.toBeNull();
    expect(validateField(def('dob'), '2006-13-01')).not.toBeNull();
    expect(validateField(def('dob'), '9999-12-31')).not.toBeNull();
    expect(validateField(def('dob'), '1899-12-31')).not.toBeNull();
    expect(validateField(def('dob'), '2024-02-29')).toBeNull();
  });
  it('normalises spaces, commas and IFSC case', () => {
    expect(normalizeValue(def('aadhaar'), '1234 5678 9012')).toBe('123456789012');
    expect(normalizeValue(def('annualIncome'), '1,80,000')).toBe('180000');
    expect(normalizeValue(def('ifsc'), 'demo0004821 ')).toBe('DEMO0004821');
  });
  it('reports missing documents on step 5', () => {
    const p = validateSnapshot({ ...snap, docs: { ...snap.docs, photo: '' } });
    expect(p.find((x) => x.field === 'doc.photo')?.step).toBe(5);
  });
});

describe('masking', () => {
  it('keeps only the last 4 digits', () => {
    expect(maskAadhaar('149273657316')).toBe('XXXX XXXX 7316');
    expect(maskAccount('30210004821')).toBe('XXXX XXXX 4821');
    expect(maskMobile('9000000001')).toBe('XXXXX X0001');
    expect(displayValue(fieldDef('annualIncome')!, '180000')).toBe('₹1,80,000');
  });
  it('formats receipt numbers', () => {
    expect(formatReceiptNo(4821)).toBe('SCH-26-004821');
  });
});

describe('display and draft checks (M4)', () => {
  it('formatDate: ISO to "14 Mar 2006"; anything else is shown as typed', () => {
    expect(formatDate('2006-03-14')).toBe('14 Mar 2006');
    expect(formatDate('2006-12-04')).toBe('04 Dec 2006');
    expect(formatDate('2006-13-01')).toBe('2006-13-01');
    expect(formatDate('14/03/2006')).toBe('14/03/2006');
    expect(formatDate('')).toBe('');
    expect(displayValue(fieldDef('dob')!, '2006-03-14')).toBe('14 Mar 2006');
  });

  it('validateDraft: a possible start of a valid value passes; what can never become valid does not', () => {
    const ok = (id: string, v: string) => expect(validateDraft(fieldDef(id)!, v), `${id}=${JSON.stringify(v)}`).toBeNull();
    const bad = (id: string, v: string) => expect(validateDraft(fieldDef(id)!, v), `${id}=${JSON.stringify(v)}`).not.toBeNull();
    ok('aadhaar', '');
    ok('aadhaar', '1492');
    ok('aadhaar', '149273657316');
    bad('aadhaar', '1492736573160');
    bad('aadhaar', '1492a');
    ok('ifsc', 'DEMO0');
    bad('ifsc', 'DEMO-0');
    ok('lastExamPercent', '78.');
    bad('lastExamPercent', '78.456');
    ok('dob', '2006-03-14');
    bad('dob', '14-03-2006');
    ok('gender', 'Female');
    bad('gender', 'female');
    ok('address', 'Line 1\nLine 2');
    bad('fullName', 'Rohit\nVerma');
    bad('fullName', 'Rohit\u0000');
    bad('fullName', 'x'.repeat(81));
    ok('fullName', `${'x'.repeat(80)}  `);
  });
});
