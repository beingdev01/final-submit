// The outbox: this device's edits that the server has not acknowledged, as
// an ordered log of EditOps (id, field, value, base version, when, offline).
//
//   - Typing in one field updates the newest op instead of adding one per
//     keystroke, as long as that op has not been sent yet.
//   - Never more than OUTBOX_CAP ops. At the cap, unsent ops are compacted to
//     one per field: the latest value, made on the EARLIEST base version, so a
//     conflict with another device is still detected exactly as before.
//   - Ops that are in flight are never changed or merged (the server may
//     already have applied them under their id).

import type { EditOp } from '../../../../shared/api.ts';

export const OUTBOX_CAP = 500;

export interface NewEdit {
  field: string;
  value: string;
  /** The version this device knows for the field (its last server copy). */
  knownVersion: number;
  now: number;
  offline: boolean;
  newId: () => string;
}

/** One op per field for the unsent part of the log (in-flight ops kept as they are). */
export function compact(ops: readonly EditOp[], inFlight: ReadonlySet<string>): EditOp[] {
  const sent = ops.filter((o) => inFlight.has(o.id));
  const merged = new Map<string, EditOp>();
  for (const o of ops) {
    if (inFlight.has(o.id)) continue;
    const prev = merged.get(o.field);
    // Re-insert so the map keeps "last touched" order.
    if (prev) merged.delete(o.field);
    merged.set(o.field, prev ? { ...o, baseVersion: prev.baseVersion, offline: prev.offline || o.offline } : o);
  }
  return [...sent, ...merged.values()];
}

export function addEdit(ops: readonly EditOp[], e: NewEdit, inFlight: ReadonlySet<string>): EditOp[] {
  const tail = ops[ops.length - 1];
  if (tail && tail.field === e.field && !inFlight.has(tail.id)) {
    return [...ops.slice(0, -1), { ...tail, value: e.value, madeAt: e.now, offline: tail.offline || e.offline }];
  }
  // An earlier unsent edit of this field: the student never saw a newer
  // server value under it, so this edit is made on that same base version.
  const earlier = ops.find((o) => o.field === e.field);
  const op: EditOp = {
    id: e.newId(),
    field: e.field,
    value: e.value,
    baseVersion: earlier?.baseVersion ?? e.knownVersion,
    madeAt: e.now,
    offline: e.offline,
  };
  const next = [...ops, op];
  return next.length > OUTBOX_CAP ? compact(next, inFlight) : next;
}

/** What the form shows on top of the server's values: the newest value per field. */
export function pendingOf(ops: readonly EditOp[]): Record<string, { value: string }> {
  const out: Record<string, { value: string }> = {};
  for (const o of ops) out[o.field] = { value: o.value };
  return out;
}

export function oldestMadeAt(ops: readonly EditOp[]): number | null {
  return ops.length === 0 ? null : Math.min(...ops.map((o) => o.madeAt));
}

/** A draft saved by the M2 build: one { value, baseVersion } per field. */
export function fromLegacy(pending: Record<string, { value: string; baseVersion: number }>, madeAt: number, newId: () => string): EditOp[] {
  return Object.entries(pending).map(([field, p]) => ({ id: newId(), field, value: p.value, baseVersion: p.baseVersion, madeAt, offline: true }));
}
