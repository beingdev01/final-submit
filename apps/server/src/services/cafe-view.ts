// The café's view of an application, built on the server from an ALLOWLIST.
//
// A field reaches a café only if it is listed here. A field added to the form
// later is therefore hidden from cafés until someone decides otherwise and
// adds it, never shown by default. Bank account, Aadhaar and mobile are cut to
// their last 4 digits before the response is built, so the real numbers never
// leave the server: the café cannot print or leak what it never receives.

import type { CafeProjection, IstTime } from '../../../../shared/api.ts';
import { DOCS, FIELDS, STEPS, maskAadhaar, maskAccount, maskMobile, type FieldKind, type FormSnapshot } from '../../../../shared/form.ts';

/** 'plain' is sent as typed (long digit runs still cut); 'masked' is sent only
 * in its masked form, last 4 digits (the same masks the student sees). */
type Rule = 'plain' | 'masked';

export const CAFE_ALLOWLIST: Readonly<Record<string, Rule>> = {
  fullName: 'plain',
  fatherName: 'plain',
  gender: 'plain',
  district: 'plain',
  institution: 'plain',
  course: 'plain',
  yearOfStudy: 'plain',
  category: 'plain',
  bankName: 'plain',
  accountNo: 'masked',
  aadhaar: 'masked',
  mobile: 'masked',
};

export const SCHEME_NAME = 'State Post-Matric Scholarship 2026–27 (demo)';

function masked(kind: FieldKind, v: string): string {
  if (kind === 'aadhaar') return maskAadhaar(v);
  if (kind === 'mobile') return maskMobile(v);
  if (kind === 'account') return maskAccount(v);
  // A 'masked' rule on any other kind: last 4 digits only, never the value.
  const digits = v.replace(/\D/g, '');
  return digits ? `XXXX ${digits.slice(-4)}` : '';
}

/** Defence in depth for "plain" fields: a long number typed into, say, the
 * name field is still cut to its last 4 digits, even when it is written with
 * spaces, dashes, dots or slashes between the digits ("1492 7365 7316"). */
export function scrubLongNumbers(v: string): string {
  return v.replace(/\d(?:[\s\-./]*\d){5,}/g, (run) => `XXXX${run.replace(/\D/g, '').slice(-4)}`);
}

export function cafeProjection(args: {
  applicationNo: string;
  snapshot: FormSnapshot;
  status: 'draft' | 'submitted';
  receiptNo: string | null;
  submittedAt: IstTime | null;
}): CafeProjection {
  const fields: CafeProjection['fields'] = [];
  for (const f of FIELDS) {
    const rule = CAFE_ALLOWLIST[f.id];
    if (!rule) continue; // not allowlisted: never sent
    const raw = args.snapshot.fields[f.id] ?? '';
    fields.push({ label: f.label, value: rule === 'masked' ? masked(f.kind, raw) : scrubLongNumbers(raw) });
  }
  return {
    applicationNo: args.applicationNo,
    scheme: SCHEME_NAME,
    status: args.status,
    receiptNo: args.receiptNo,
    submittedAt: args.submittedAt,
    steps: STEPS.map((s) => ({ n: s.n, title: s.title })),
    fields,
    documents: DOCS.map((d) => ({ label: d.label, attached: Boolean(args.snapshot.docs[d.kind]) })),
  };
}
