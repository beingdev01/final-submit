// The outbox: this device's edits that the server has not acknowledged, as
// an ordered log of EditOps (id, field, value, base version, when, offline).
//
//   - Typing in one field updates the newest op instead of adding one per
//     keystroke, as long as that op has not been sent yet.
//   - Never more than OUTBOX_CAP ops. At the cap, unsent ops are compacted to
//     one per field: the latest value, made on the EARLIEST base version, so a
//     conflict with another device is still detected exactly as before.
//   - An op that was ever sent is never changed under its id: a send that
//     got no answer may still have been applied, and the server answers a
//     known id with its first outcome. New typing starts a new op; at the
//     cap such ops may be merged, but only into an op with a fresh id.
//   - Ops that are in flight are never changed or merged at all.

import type { EditOp } from '../../../../shared/api.ts';

export const OUTBOX_CAP = 500;
/** One request carries at most this much JSON (the server takes 512 KB). */
export const BATCH_MAX_BYTES = 256 * 1024;

/** An outbox entry: an EditOp, plus whether it was ever sent. */
export type OutboxOp = EditOp & { sent?: boolean };

export interface NewEdit {
  field: string;
  value: string;
  /** The version this device knows for the field (its last server copy). */
  knownVersion: number;
  now: number;
  offline: boolean;
  newId: () => string;
}

/** One op per field for everything not in flight (in-flight ops kept as
 * they are). A merged group that held a sent op gets a fresh id. */
export function compact(ops: readonly OutboxOp[], inFlight: ReadonlySet<string>, newId: () => string): OutboxOp[] {
  const flying = ops.filter((o) => inFlight.has(o.id));
  const merged = new Map<string, OutboxOp>();
  for (const o of ops) {
    if (inFlight.has(o.id)) continue;
    const prev = merged.get(o.field);
    // Re-insert so the map keeps "last touched" order.
    if (prev) merged.delete(o.field);
    if (!prev) merged.set(o.field, o);
    else {
      const wasSent = prev.sent || o.sent;
      merged.set(o.field, {
        ...o,
        id: wasSent ? newId() : o.id,
        sent: false,
        baseVersion: prev.baseVersion,
        offline: prev.offline || o.offline,
      });
    }
  }
  return [...flying, ...merged.values()];
}

export function addEdit(ops: readonly OutboxOp[], e: NewEdit, inFlight: ReadonlySet<string>): OutboxOp[] {
  const tail = ops[ops.length - 1];
  if (tail && tail.field === e.field && !tail.sent && !inFlight.has(tail.id)) {
    return [...ops.slice(0, -1), { ...tail, value: e.value, madeAt: e.now, offline: tail.offline || e.offline }];
  }
  // An earlier unsent edit of this field: the student never saw a newer
  // server value under it, so this edit is made on that same base version.
  const earlier = ops.find((o) => o.field === e.field);
  const op: OutboxOp = {
    id: e.newId(),
    field: e.field,
    value: e.value,
    baseVersion: earlier?.baseVersion ?? e.knownVersion,
    madeAt: e.now,
    offline: e.offline,
  };
  const next = [...ops, op];
  return next.length > OUTBOX_CAP ? compact(next, inFlight, e.newId) : next;
}

/** The oldest ops that fit in one request (by count and JSON size; at least one). */
export function takeBatch(ops: readonly OutboxOp[], maxBytes = BATCH_MAX_BYTES, maxCount = OUTBOX_CAP): OutboxOp[] {
  const enc = new TextEncoder();
  const out: OutboxOp[] = [];
  let bytes = 0;
  for (const o of ops) {
    const size = enc.encode(JSON.stringify(o)).length + 1;
    if (out.length > 0 && (out.length >= maxCount || bytes + size > maxBytes)) break;
    out.push(o);
    bytes += size;
  }
  return out;
}

/** What goes on the wire: the EditOp without client bookkeeping. */
export const wire = (o: OutboxOp): EditOp => ({ id: o.id, field: o.field, value: o.value, baseVersion: o.baseVersion, madeAt: o.madeAt, offline: o.offline });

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
