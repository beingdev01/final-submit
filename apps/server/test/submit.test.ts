import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attemptStatus, submitApplication, type SubmitArgs } from '../src/services/submit.ts';
import { randomUUID } from 'node:crypto';
import { saveEdits } from '../src/services/sync.ts';
import { resetSandbox } from '../src/services/sandbox.ts';
import { hashOf, newIntent, readySandbox, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;

beforeAll(() => {
  if (maybeDb) db = maybeDb;
});
afterAll(async () => {
  await maybeDb?.$disconnect();
});

async function args(over: Partial<SubmitArgs> = {}): Promise<SubmitArgs> {
  const sb = await readySandbox(db);
  return {
    sandboxId: sb.sandboxId,
    applicationId: sb.applicationId,
    deviceId: sb.deviceId,
    deviceLabel: 'Phone',
    intentId: newIntent(),
    hash: sb.hash,
    snapshot: sb.snapshot,
    now: new Date(),
    ...over,
  };
}

const count = (applicationId: string) => db.submission.count({ where: { applicationId } });

d('exactly-once Final Submit', () => {
  it('accepts a valid submit and issues a receipt from the sequence', async () => {
    const a = await args();
    const out = await submitApplication(db, a);
    expect(out.status).toBe(201);
    expect(out.created).toBe(true);
    if (out.result.outcome !== 'reached') throw new Error('expected reached');
    expect(out.result.receipt.receiptNo).toMatch(/^SCH-26-\d{6}$/);
    expect(out.result.receipt.submittedAt.time).toMatch(/^\d{2}:\d{2}:\d{2} IST$/);
    expect(await count(a.applicationId)).toBe(1);
    const app = await db.application.findUniqueOrThrow({ where: { id: a.applicationId } });
    expect(app.status).toBe('submitted');
  });

  it('replays the same receipt for the same intent (retry after a lost reply)', async () => {
    const a = await args();
    const first = await submitApplication(db, a);
    const again = await submitApplication(db, a);
    expect(again.status).toBe(200);
    expect(again.created).toBe(false);
    expect(again.result).toEqual(first.result);
    expect(await count(a.applicationId)).toBe(1);
  });

  it('3 concurrent submits with the same intent: 1 row, 3 identical receipts', async () => {
    const a = await args();
    const outs = await Promise.all([submitApplication(db, a), submitApplication(db, a), submitApplication(db, a)]);
    expect(outs.filter((o) => o.created)).toHaveLength(1);
    const receipts = outs.map((o) => (o.result.outcome === 'reached' ? o.result.receipt.receiptNo : o.result.outcome));
    expect(new Set(receipts).size).toBe(1);
    expect(await count(a.applicationId)).toBe(1);
  });

  it('5 concurrent submits with DIFFERENT intents (double-tap on two devices): exactly 1 accepted', async () => {
    const a = await args();
    const outs = await Promise.all(Array.from({ length: 5 }, () => submitApplication(db, { ...a, intentId: newIntent() })));
    expect(outs.filter((o) => o.created)).toHaveLength(1);
    expect(outs.filter((o) => o.status === 409)).toHaveLength(4);
    const nos = outs.map((o) => ('receipt' in o.result ? o.result.receipt.receiptNo : 'none'));
    expect(new Set(nos).size).toBe(1);
    expect(await count(a.applicationId)).toBe(1);
  });

  it('a new intent after submission gets 409 with the ORIGINAL receipt', async () => {
    const a = await args();
    const first = await submitApplication(db, a);
    const other = await submitApplication(db, { ...a, intentId: newIntent(), deviceLabel: 'Laptop' });
    expect(other.status).toBe(409);
    if (first.result.outcome !== 'reached' || other.result.outcome !== 'already_submitted') throw new Error('shape');
    expect(other.result.receipt).toEqual(first.result.receipt);
    expect(other.result.receipt.deviceLabel).toBe('Phone');
  });

  it('rejects income above the scheme limit, with the step to fix, and records it', async () => {
    const a = await args();
    await db.fieldValue.update({
      where: { applicationId_field: { applicationId: a.applicationId, field: 'annualIncome' } },
      data: { value: '320000' },
    });
    const snapshot = { ...a.snapshot, fields: { ...a.snapshot.fields, annualIncome: '320000' } };
    const out = await submitApplication(db, { ...a, snapshot, hash: hashOf(snapshot) });
    expect(out.status).toBe(422);
    if (out.result.outcome !== 'rejected') throw new Error('expected rejected');
    expect(out.result.step).toBe(3);
    expect(out.result.reason).toContain('₹3,20,000');
    expect(await count(a.applicationId)).toBe(0);
    const st = await attemptStatus(db, a.applicationId, a.intentId);
    expect(st).toMatchObject({ intent: 'known', outcome: 'rejected', step: 3 });
  });

  it('rejects when the server copy differs from what the device showed, naming the field', async () => {
    const a = await args();
    await db.fieldValue.update({
      where: { applicationId_field: { applicationId: a.applicationId, field: 'ifsc' } },
      data: { value: 'DEMO0004812' },
    });
    const out = await submitApplication(db, a);
    if (out.result.outcome !== 'rejected') throw new Error('expected rejected');
    expect(out.result.reason).toContain('IFSC');
    expect(out.result.step).toBe(4);
    expect(out.result.field).toBe('ifsc');
  });

  it('rejects after the deadline', async () => {
    const a = await args();
    const out = await submitApplication(db, { ...a, now: new Date(Date.now() + 3 * 3600_000) });
    if (out.result.outcome !== 'rejected') throw new Error('expected rejected');
    expect(out.result.reason).toMatch(/deadline .* has passed/);
  });

  it('refuses an Idempotency-Key reused for different data', async () => {
    const a = await args();
    await submitApplication(db, a);
    await expect(submitApplication(db, { ...a, hash: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'idempotency_key_reused' });
  });

  it('status of an unknown intent says unknown, and shows the receipt if another attempt submitted', async () => {
    const a = await args();
    expect(await attemptStatus(db, a.applicationId, newIntent())).toMatchObject({ intent: 'unknown', receipt: null });
    await submitApplication(db, a);
    const st = await attemptStatus(db, a.applicationId, newIntent());
    expect(st.intent).toBe('unknown');
    expect(st.intent === 'unknown' && st.receipt?.receiptNo).toMatch(/^SCH-26-/);
  });

  it('locks the form after submission', async () => {
    const a = await args();
    await submitApplication(db, a);
    const id = randomUUID();
    await expect(
      saveEdits(db, a, 0, [{ id, field: 'ifsc', value: 'DEMO0004812', baseVersion: 1, madeAt: Date.now(), offline: true }], new Date()),
    ).rejects.toMatchObject({ status: 423, message: expect.stringMatching(/^Application submitted at \d{2}:\d{2}:\d{2} IST, now locked\.$/) });
    // Not applied, but not silently dropped either: the edit is in the log as "locked".
    const row = await db.edit.findUniqueOrThrow({ where: { id } });
    expect(row.outcome).toBe('locked');
    expect(row.value).toBe('DEMO0004812');
  });

  it('demo reset restores the seed, clears the submission and bumps field versions', async () => {
    const a = await args();
    await submitApplication(db, a);
    const before = await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId: a.applicationId, field: 'ifsc' } } });
    const { epoch } = await resetSandbox(db, a.sandboxId, new Date(), 'test');
    expect(epoch).toBe(1);
    expect(await count(a.applicationId)).toBe(0);
    const after = await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId: a.applicationId, field: 'ifsc' } } });
    expect(after.value).toBe('');
    expect(after.version).toBe(before.version + 1);
    expect(await db.document.count({ where: { applicationId: a.applicationId, kind: 'photo' } })).toBe(0);
  });
});
