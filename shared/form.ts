// The scholarship form, defined once for browser and server.
//
// shared/ may hold runtime code only if it is pure: no Node, DOM or React APIs.
// This file must be shared because the Final Submit fingerprint is a SHA-256
// of the form in a FIXED field order. Two copies of that order could drift and
// every honest submit would be "rejected: data mismatch".

export type StepNo = 1 | 2 | 3 | 4 | 5 | 6;

export const STEPS: readonly { n: StepNo; title: string }[] = [
  { n: 1, title: 'Personal' },
  { n: 2, title: 'Academic' },
  { n: 3, title: 'Income & Category' },
  { n: 4, title: 'Bank' },
  { n: 5, title: 'Documents' },
  { n: 6, title: 'Review & Final Submit' },
];

export type FieldKind =
  | 'text'
  | 'textarea'
  | 'date'
  | 'select'
  | 'aadhaar'
  | 'mobile'
  | 'pincode'
  | 'percent'
  | 'money'
  | 'account'
  | 'ifsc';

export interface FieldDef {
  id: string;
  step: StepNo;
  label: string;
  kind: FieldKind;
  required: boolean;
  readOnly?: boolean;
  options?: readonly string[];
  maxLength?: number;
  /** Shown under the field. Seeded-empty fields say what Rohit would type. */
  hint?: string;
  /** Rohit's demo value for a field the visitor fills in ("Use" button). */
  demoValue?: string;
}

/** Fingerprint order. Append only; never reorder (it would change every hash). */
export const FIELDS: readonly FieldDef[] = [
  { id: 'fullName', step: 1, label: 'Full name (as on Aadhaar)', kind: 'text', required: true, maxLength: 80 },
  { id: 'fatherName', step: 1, label: "Father's name", kind: 'text', required: true, maxLength: 80 },
  { id: 'dob', step: 1, label: 'Date of birth', kind: 'date', required: true },
  { id: 'gender', step: 1, label: 'Gender', kind: 'select', required: true, options: ['Male', 'Female', 'Other'] },
  {
    id: 'aadhaar', step: 1, label: 'Aadhaar number (demo)', kind: 'aadhaar', required: true,
    hint: 'Demo data: this number starts with 1, so it can never be a real Aadhaar. Shown in full only on this step.',
  },
  { id: 'mobile', step: 1, label: 'Mobile', kind: 'mobile', required: true, readOnly: true, hint: 'Demo number. No SMS is ever sent.' },
  { id: 'address', step: 1, label: 'Address', kind: 'textarea', required: true, maxLength: 200 },
  { id: 'district', step: 1, label: 'District', kind: 'text', required: true, maxLength: 40 },
  { id: 'pincode', step: 1, label: 'PIN code', kind: 'pincode', required: true },

  { id: 'institution', step: 2, label: 'Institution', kind: 'text', required: true, maxLength: 120 },
  { id: 'course', step: 2, label: 'Course', kind: 'text', required: true, maxLength: 80 },
  { id: 'yearOfStudy', step: 2, label: 'Year of study', kind: 'select', required: true, options: ['1', '2', '3', '4'] },
  { id: 'rollNo', step: 2, label: 'Roll number', kind: 'text', required: true, maxLength: 40 },
  {
    id: 'lastExamPercent', step: 2, label: 'Marks in last exam (%)', kind: 'percent', required: true,
    hint: "Rohit's value: 78.4", demoValue: '78.4',
  },

  { id: 'category', step: 3, label: 'Category', kind: 'select', required: true, options: ['General', 'OBC', 'SC', 'ST', 'EWS'] },
  {
    id: 'annualIncome', step: 3, label: 'Annual family income (₹)', kind: 'money', required: true,
    hint: "Rohit's value: 180000. The scheme limit is ₹2,50,000; enter more to see the server reject it.",
    demoValue: '180000',
  },
  { id: 'incomeCertNo', step: 3, label: 'Income certificate number', kind: 'text', required: true, maxLength: 40 },
  { id: 'casteCertNo', step: 3, label: 'Caste certificate number', kind: 'text', required: true, maxLength: 40 },

  { id: 'accountHolder', step: 4, label: 'Account holder name', kind: 'text', required: true, maxLength: 80 },
  { id: 'bankName', step: 4, label: 'Bank', kind: 'text', required: true, maxLength: 80 },
  {
    id: 'accountNo', step: 4, label: 'Account number', kind: 'account', required: true,
    hint: 'Shown in full only on this step.',
  },
  {
    id: 'ifsc', step: 4, label: 'IFSC', kind: 'ifsc', required: true,
    hint: "Rohit's value: DEMO0004821", demoValue: 'DEMO0004821',
  },
];

export type DocKind = 'photo' | 'incomeCert' | 'casteCert';

export const DOCS: readonly { kind: DocKind; label: string; hint: string }[] = [
  { kind: 'photo', label: 'Passport photo', hint: 'Cropped on this device to 240×300 px and at most 20 KB.' },
  { kind: 'incomeCert', label: 'Income certificate', hint: 'Sample document pre-attached. Images only: resized to 1600 px, at most 400 KB.' },
  { kind: 'casteCert', label: 'Caste certificate', hint: 'Sample document pre-attached. Images only: resized to 1600 px, at most 400 KB.' },
];

export const DOC_STEP: StepNo = 5;
export const KB = 1024;
/** What the server accepts per document. The browser resizes and compresses
 * to fit before uploading, so a phone photo of any size works. */
export const DOC_MAX_BYTES: Record<DocKind, number> = { photo: 20 * KB, incomeCert: 400 * KB, casteCert: 400 * KB };
/** The largest upload of any kind (the request body limit). */
export const MAX_DOC_BYTES = 400 * KB;
/** The photo's working copy: 1200 px on the long edge, about 150–300 KB. */
export const PHOTO_WORKING_MAX_BYTES = 400 * KB;
export const PHOTO_WORKING_EDGE = 1200;
export const PHOTO_OUT = { width: 240, height: 300 } as const;
export const DOC_EDGE = 1600;
export const DOC_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;

const FIELD_BY_ID = new Map(FIELDS.map((f) => [f.id, f]));
export function fieldDef(id: string): FieldDef | undefined {
  return FIELD_BY_ID.get(id);
}
export function isFieldId(id: string): boolean {
  return FIELD_BY_ID.has(id);
}

/** The snapshot a student confirms: every field value plus each document's SHA-256. */
export interface FormSnapshot {
  fields: Record<string, string>;
  docs: Record<DocKind, string>;
}

/**
 * Canonical text of a snapshot, hashed with SHA-256 on both sides.
 * Fixed order, JSON-escaped values, versioned prefix.
 */
export function canonicalSnapshot(s: FormSnapshot): string {
  const lines = ['final-submit/v1'];
  for (const f of FIELDS) lines.push(`${f.id}=${JSON.stringify(s.fields[f.id] ?? '')}`);
  for (const d of DOCS) lines.push(`doc.${d.kind}=${JSON.stringify(s.docs[d.kind] ?? '')}`);
  return lines.join('\n');
}

/** Field labels whose values differ between two snapshots (for "rejected: data mismatch"). */
export function snapshotDiff(a: FormSnapshot, b: FormSnapshot): { id: string; label: string; step: StepNo }[] {
  const out: { id: string; label: string; step: StepNo }[] = [];
  for (const f of FIELDS) {
    if ((a.fields[f.id] ?? '') !== (b.fields[f.id] ?? '')) out.push({ id: f.id, label: f.label, step: f.step });
  }
  for (const d of DOCS) {
    if ((a.docs[d.kind] ?? '') !== (b.docs[d.kind] ?? '')) out.push({ id: `doc.${d.kind}`, label: d.label, step: DOC_STEP });
  }
  return out;
}

/** Light normalisation applied on both sides before saving. */
export function normalizeValue(def: FieldDef, raw: string): string {
  const v = raw.replace(/\r\n/g, '\n');
  switch (def.kind) {
    case 'aadhaar':
    case 'account':
    case 'pincode':
    case 'mobile':
    case 'money':
      return v.replace(/[\s,]/g, '');
    case 'ifsc':
      return v.replace(/\s/g, '').toUpperCase();
    case 'percent':
      return v.trim();
    default:
      return v;
  }
}

/** Format and required checks. Eligibility rules (income limit, deadline) are server-only. */
export function validateField(def: FieldDef, value: string): string | null {
  const v = value.trim();
  if (v === '') return def.required ? 'Required.' : null;
  if (def.maxLength !== undefined && v.length > def.maxLength) return `At most ${def.maxLength} characters.`;
  switch (def.kind) {
    case 'aadhaar':
      if (!/^\d{12}$/.test(v)) return 'Enter 12 digits.';
      if (!v.startsWith('1')) return 'Demo rule: use a number starting with 1, so it can never be a real Aadhaar.';
      return null;
    case 'mobile':
      return /^\d{10}$/.test(v) ? null : 'Enter 10 digits.';
    case 'pincode':
      return /^[1-9]\d{5}$/.test(v) ? null : 'Enter a 6-digit PIN code.';
    case 'percent': {
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(v)) return 'Enter a number like 78.4.';
      const n = Number(v);
      return n >= 0 && n <= 100 ? null : 'Must be between 0 and 100.';
    }
    case 'money':
      return /^\d{1,9}$/.test(v) ? null : 'Enter the amount in rupees, digits only.';
    case 'account':
      return /^\d{9,18}$/.test(v) ? null : 'Enter 9 to 18 digits.';
    case 'ifsc':
      return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? null : 'IFSC is 11 characters, like DEMO0004821.';
    case 'date':
      return isRealDate(v) ? null : 'Enter a real date between 1900 and today.';
    case 'select':
      return def.options?.includes(v) ? null : 'Choose an option.';
    default:
      return null;
  }
}

/** The longest value each kind can ever have once normalised (text kinds use maxLength). */
const KIND_MAX: Partial<Record<FieldKind, number>> = {
  aadhaar: 12,
  mobile: 10,
  pincode: 6,
  percent: 6,
  money: 9,
  account: 18,
  ifsc: 11,
  date: 10,
};

// Control characters (tab, NUL, escapes...) are never part of a form value.
// A textarea may hold line breaks.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_NEWLINE = /[\u0000-\u001f\u007f]/;

/**
 * Server-side check for a value while it is still being typed (the edit log
 * saves drafts): it must be a possible START of a valid value, so "1492" is
 * fine in the Aadhaar field but "14a" or 13 digits are not. Full format and
 * required checks run at Final Submit (validateField). Expects a normalised value.
 */
export function validateDraft(def: FieldDef, value: string): string | null {
  const max = def.maxLength ?? KIND_MAX[def.kind];
  if (max !== undefined && value.trim().length > max) return `At most ${max} characters.`;
  if ((def.kind === 'textarea' ? CONTROL : CONTROL_OR_NEWLINE).test(value)) return 'Contains characters a form value cannot have.';
  if (value === '') return null;
  switch (def.kind) {
    case 'aadhaar':
    case 'mobile':
    case 'pincode':
    case 'money':
    case 'account':
      return /^\d+$/.test(value) ? null : 'Digits only.';
    case 'percent':
      return /^\d{1,3}(\.\d{0,2})?$/.test(value.trim()) ? null : 'Enter a number like 78.4.';
    case 'ifsc':
      return /^[A-Z0-9]+$/.test(value) ? null : 'Letters and digits only.';
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : 'Use a date like 2006-03-14.';
    case 'select':
      return def.options?.includes(value) ? null : 'Choose one of the options.';
    default:
      return null;
  }
}

/** YYYY-MM-DD that exists on the calendar (no 31 Feb), from 1900 up to today. */
export function isRealDate(v: string, now: Date = new Date()): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return false;
  return y >= 1900 && t <= now.getTime();
}

export interface Problem {
  field: string;
  label: string;
  step: StepNo;
  message: string;
}

export function validateSnapshot(s: FormSnapshot): Problem[] {
  const out: Problem[] = [];
  for (const f of FIELDS) {
    const msg = validateField(f, s.fields[f.id] ?? '');
    if (msg) out.push({ field: f.id, label: f.label, step: f.step, message: msg });
  }
  for (const d of DOCS) {
    if (!s.docs[d.kind]) out.push({ field: `doc.${d.kind}`, label: d.label, step: DOC_STEP, message: 'Attach this document.' });
  }
  return out;
}

// --- Masking: last 4 only. Used on Review, receipts, the server record and logs.

function last4(v: string): string {
  const digits = v.replace(/\D/g, '');
  return digits.slice(-4).padStart(4, 'X');
}
/** "XXXX XXXX 7316" */
export function maskAadhaar(v: string): string {
  return v ? `XXXX XXXX ${last4(v)}` : '';
}
/** "XXXX XXXX 4821" (the length of the real number is hidden too) */
export function maskAccount(v: string): string {
  return v.replace(/\D/g, '') ? `XXXX XXXX ${last4(v)}` : '';
}
/** "XXXXX X0001" */
export function maskMobile(v: string): string {
  return v ? `XXXXX X${last4(v)}` : '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2006-03-14" -> "14 Mar 2006", like the app's other dates. Display only:
 * the value is stored and hashed as ISO. Anything else is shown as typed. */
export function formatDate(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return v;
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  return month && day >= 1 && day <= 31 ? `${m[3]} ${month} ${m[1]}` : v;
}

/** How a field is displayed anywhere except its own editing step. */
export function displayValue(def: FieldDef, value: string): string {
  switch (def.kind) {
    case 'date':
      return formatDate(value);
    case 'aadhaar':
      return maskAadhaar(value);
    case 'account':
      return maskAccount(value);
    case 'mobile':
      return maskMobile(value);
    case 'money':
      return value ? `₹${Number(value).toLocaleString('en-IN')}` : '';
    default:
      return value;
  }
}

/** "SCH-26-004821" */
export function formatReceiptNo(seq: number): string {
  return `SCH-26-${String(seq).padStart(6, '0')}`;
}
