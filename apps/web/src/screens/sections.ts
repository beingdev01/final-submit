// How the form steps are laid out on screen: sections with a heading, like a
// printed government form. Presentation only. The field schema, its order (the
// Final Submit fingerprint) and validation all stay in shared/form.ts.

import { FIELDS, type FieldDef, type StepNo } from '../../../../shared/form.ts';

export interface Section {
  title: string;
  /** Field ids in this section, in screen order. */
  fields: readonly string[];
}

export const SECTIONS: Readonly<Record<1 | 2 | 3 | 4, readonly Section[]>> = {
  1: [
    { title: 'Identity', fields: ['fullName', 'fatherName', 'dob', 'gender'] },
    { title: 'Aadhaar and mobile', fields: ['aadhaar', 'mobile'] },
    { title: 'Address', fields: ['address', 'district', 'pincode'] },
  ],
  2: [
    { title: 'Institution and course', fields: ['institution', 'course', 'yearOfStudy', 'rollNo'] },
    { title: 'Last examination', fields: ['lastExamPercent'] },
  ],
  3: [
    { title: 'Category and family income', fields: ['category', 'annualIncome'] },
    { title: 'Certificates', fields: ['incomeCertNo', 'casteCertNo'] },
  ],
  4: [{ title: 'Bank account for the scholarship', fields: ['accountHolder', 'bankName', 'accountNo', 'ifsc'] }],
};

/** Fields that take the full row on wide screens (long text). */
export const WIDE_FIELDS: ReadonlySet<string> = new Set(['fullName', 'address', 'institution']);

/** A step's sections with their field definitions. A field of the step that no
 * section lists still shows, in a last "Other details" section, so a field
 * added to the schema can never silently disappear from the form. */
export function sectionsFor(step: StepNo): { title: string; fields: FieldDef[] }[] {
  if (step > 4) return [];
  const own = FIELDS.filter((f) => f.step === step);
  const listed = new Set<string>();
  const out = SECTIONS[step as 1 | 2 | 3 | 4].map((s) => ({
    title: s.title,
    fields: s.fields.flatMap((id) => {
      const def = own.find((f) => f.id === id);
      if (def) listed.add(id);
      return def ? [def] : [];
    }),
  }));
  const rest = own.filter((f) => !listed.has(f.id));
  if (rest.length > 0) out.push({ title: 'Other details', fields: rest });
  return out.filter((s) => s.fields.length > 0);
}
