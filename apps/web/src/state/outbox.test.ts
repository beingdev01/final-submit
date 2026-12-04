import { describe, expect, it } from 'vitest';
import type { EditOp } from '../../../../shared/api.ts';
import { OUTBOX_CAP, addEdit, compact, fromLegacy, oldestMadeAt, pendingOf, takeBatch, type OutboxOp } from './outbox.ts';

let n = 0;
const newId = () => `id-${++n}`;
const none = new Set<string>();
const edit = (field: string, value: string, now: number, knownVersion = 3, offline = false) => ({ field, value, knownVersion, now, offline, newId });

describe('outbox', () => {
  it('typing in one field updates the newest op; another field starts a new op', () => {
    let ops: EditOp[] = [];
    for (const [i, v] of ['D', 'DE', 'DEM', 'DEMO'].entries()) ops = addEdit(ops, edit('ifsc', v, 100 + i), none);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ field: 'ifsc', value: 'DEMO', baseVersion: 3, madeAt: 103 });
    ops = addEdit(ops, edit('district', 'Lucknow', 200), none);
    ops = addEdit(ops, edit('ifsc', 'DEMO0', 300, 9), none);
    expect(ops.map((o) => o.field)).toEqual(['ifsc', 'district', 'ifsc']);
    // The later IFSC op keeps the base the student actually saw (3), even if
    // a push told this device about version 9 in between.
    expect(ops[2]!.baseVersion).toBe(3);
    expect(pendingOf(ops)).toEqual({ ifsc: { value: 'DEMO0' }, district: { value: 'Lucknow' } });
    expect(oldestMadeAt(ops)).toBe(103);
  });

  it('an op that is in flight is never changed: typing after a send starts a new op', () => {
    let ops = addEdit([], edit('ifsc', 'DEMO', 1), none);
    const flying = new Set([ops[0]!.id]);
    ops = addEdit(ops, edit('ifsc', 'DEMO0', 2), flying);
    expect(ops).toHaveLength(2);
    expect(ops[0]!.value).toBe('DEMO');
    expect(ops[1]!.value).toBe('DEMO0');
  });

  it(`never holds more than ${OUTBOX_CAP} ops: at the cap it compacts to one per field, keeping the earliest base`, () => {
    let ops: EditOp[] = [];
    for (let i = 0; i < 2 * OUTBOX_CAP + 7; i++) {
      ops = addEdit(ops, edit(i % 2 ? 'district' : 'address', `v${i}`, i, 3 + i, i === 0), none);
      expect(ops.length).toBeLessThanOrEqual(OUTBOX_CAP);
    }
    const last = pendingOf(ops);
    expect(last.address!.value).toBe(`v${2 * OUTBOX_CAP + 6}`);
    expect(last.district!.value).toBe(`v${2 * OUTBOX_CAP + 5}`);
    const addr = ops.filter((o) => o.field === 'address');
    expect(addr[0]!.baseVersion).toBe(3);
    expect(addr[0]!.offline).toBe(true);
  });

  it('compaction leaves in-flight ops alone', () => {
    const ops: EditOp[] = [
      { id: 'a', field: 'ifsc', value: '1', baseVersion: 1, madeAt: 1, offline: false },
      { id: 'b', field: 'ifsc', value: '2', baseVersion: 1, madeAt: 2, offline: false },
      { id: 'c', field: 'ifsc', value: '3', baseVersion: 1, madeAt: 3, offline: false },
    ];
    expect(compact(ops, new Set(['a']), newId).map((o) => o.id)).toEqual(['a', 'c']);
  });

  it('turns an M2 draft (one entry per field) into ops', () => {
    const ops = fromLegacy({ ifsc: { value: 'DEMO0004821', baseVersion: 4 } }, 50, newId);
    expect(ops).toEqual([{ id: expect.any(String), field: 'ifsc', value: 'DEMO0004821', baseVersion: 4, madeAt: 50, offline: true }]);
  });
});

describe('outbox: sent ops and batches', () => {
  it('an op that was sent (and got no answer) is never changed under its id: typing on starts a new op', () => {
    let ops: OutboxOp[] = addEdit([], edit('ifsc', 'DEMO', 1), none);
    ops = ops.map((o) => ({ ...o, sent: true })); // sent; the reply was lost
    ops = addEdit(ops, edit('ifsc', 'DEMO0', 2), none);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ value: 'DEMO', sent: true });
    expect(ops[1]).toMatchObject({ value: 'DEMO0', baseVersion: 3 });
    expect(ops[1]!.id).not.toBe(ops[0]!.id);
  });

  it('compaction may merge a sent op, but only into an op with a fresh id', () => {
    const ops: OutboxOp[] = [
      { id: 's', field: 'ifsc', value: '1', baseVersion: 2, madeAt: 1, offline: true, sent: true },
      { id: 't', field: 'ifsc', value: '2', baseVersion: 2, madeAt: 2, offline: false },
    ];
    const out = compact(ops, none, () => 'fresh');
    expect(out).toEqual([{ id: 'fresh', field: 'ifsc', value: '2', baseVersion: 2, madeAt: 2, offline: true, sent: false }]);
  });

  it('splits a big outbox into requests under 256 KB (multi-byte text counted in bytes)', () => {
    const ops: OutboxOp[] = Array.from({ length: 500 }, (_, i) => ({ id: `id-${i}`, field: 'address', value: 'पता'.repeat(160), baseVersion: 1, madeAt: i, offline: true }));
    const first = takeBatch(ops);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(500);
    expect(new TextEncoder().encode(JSON.stringify(first)).length).toBeLessThanOrEqual(256 * 1024);
    expect(takeBatch(ops.slice(0, 3))).toHaveLength(3);
  });
});
