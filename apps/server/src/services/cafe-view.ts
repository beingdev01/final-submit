// The café's view of an application, built on the server from an ALLOWLIST.
//
// A field reaches a café only if it is listed here. A field added to the form
// later is therefore hidden from cafés until someone decides otherwise and
// adds it, never shown by default. Bank account, Aadhaar and mobile are cut to
// their last 4 digits before the response is built, so the real numbers never
// leave the server: the café cannot print or leak what it never receives.

import type { CafeProjection, IstTime } from '../../../../shared/api.ts';
import { DOCS, FIELDS, STEPS, type FormSnapshot } from '../../../../shared/form.ts';

type Rule = 'plain' | 'last4';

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
  accountNo: 'last4',
  aadhaar: 'last4',
  mobile: 'last4',
};

export const SCHEME_NAME = 'State Post-Matric Scholarship 2026–27 (demo)';

function last4(v: string): string {
  const digits = v.replace(/\D/g, '');
  return digits ? `XXXX XXXX ${digits.slice(-4).padStart(4, 'X')}` : '';
}

/** Defence in depth for "plain" fields: a long number typed into, say, the
 * name field is still cut to its last 4 digits. */
function scrubLongNumbers(v: string): string {
  return v.replace(/\d{6,}/g, (run) => `XXXX${run.slice(-4)}`);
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
    fields.push({ label: f.label, value: rule === 'last4' ? last4(raw) : scrubLongNumbers(raw) });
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
