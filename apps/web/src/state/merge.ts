import type { ApplicationDto, FieldState } from '../../../../shared/api.ts';

/** Field states only ever move FORWARD in version: a late reply or a stale
 * push can never undo a newer value this device already has. */
export function mergeFields(app: ApplicationDto, incoming: Record<string, FieldState>): ApplicationDto {
  let fields: ApplicationDto['fields'] | null = null;
  for (const [k, v] of Object.entries(incoming)) {
    const cur = app.fields[k];
    if (cur && cur.version >= v.version) continue;
    fields ??= { ...app.fields };
    fields[k] = { value: v.value, version: v.version };
  }
  return fields ? { ...app, fields } : app;
}

/**
 * Apply a freshly fetched application on top of what this device knows.
 * A GET can be read before a save commits and arrive after it, so a field
 * only moves FORWARD in version. Within one demo take (same epoch) the
 * status only moves forward too, and documents are never removed.
 * Conflicts are the server's list as fetched.
 */
export function mergeApp(cur: ApplicationDto | null, next: ApplicationDto): ApplicationDto {
  // A copy cached by an M2 build has no conflicts list.
  const fetched = next.conflicts ? next : { ...next, conflicts: [] };
  if (!cur || cur.applicationNo !== next.applicationNo || cur.epoch !== next.epoch) return fetched;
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
    ...fetched,
    fields,
    documents,
    status: submitted ? 'submitted' : 'draft',
    receipt: next.receipt ?? cur.receipt,
  };
}
