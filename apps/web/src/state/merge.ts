import type { ApplicationDto } from '../../../../shared/api.ts';

/**
 * Apply a freshly fetched application on top of what this device knows.
 * A GET can be read before a save commits and arrive after it, so a field
 * only moves FORWARD in version. Within one demo take (same epoch) the
 * status only moves forward too, and documents are never removed.
 */
export function mergeApp(cur: ApplicationDto | null, next: ApplicationDto): ApplicationDto {
  if (!cur || cur.applicationNo !== next.applicationNo || cur.epoch !== next.epoch) return next;
  const fields = { ...next.fields };
  for (const [k, v] of Object.entries(cur.fields)) {
    const n = next.fields[k];
    if (!n || v.version > n.version) fields[k] = v;
  }
  const documents = { ...next.documents };
  for (const k of Object.keys(cur.documents) as (keyof typeof documents)[]) {
    if (!documents[k] && cur.documents[k]) documents[k] = cur.documents[k];
  }
  const submitted = cur.status === 'submitted' || next.status === 'submitted';
  return {
    ...next,
    fields,
    documents,
    status: submitted ? 'submitted' : 'draft',
    receipt: next.receipt ?? cur.receipt,
  };
}
