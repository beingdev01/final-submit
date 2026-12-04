import { describe, expect, it } from 'vitest';
import type { AttemptStatus, Receipt, SubmitResult } from '../../../../shared/api.ts';
import { FIELDS, type FormSnapshot } from '../../../../shared/form.ts';
import { memoryStore, type LocalStore } from '../lib/idb.ts';
import { SubmitFlow, type FlowDeps, type SubmitView } from './flow.ts';

const snap = (over: Record<string, string> = {}): FormSnapshot => ({
  fields: { ...Object.fromEntries(FIELDS.map((f) => [f.id, `v-${f.id}`])), ...over },
  docs: { photo: 'p', incomeCert: 'i', casteCert: 'c' },
});

const receipt: Receipt = {
  receiptNo: 'SCH-26-004821',
  submittedAt: { iso: '2026-12-05T18:11:07.000Z', full: '05 Dec 2026, 23:41:07 IST', time: '23:41:07 IST' },
  deviceLabel: 'Phone',
  intentId: 'x',
};

type PostScript = (
  intentId: string,
  store: LocalStore,
) => Promise<{ kind: 'answer'; result: SubmitResult } | { kind: 'unknown' } | { kind: 'error'; status: number; message: string }>;

function harness(opts: { post: PostScript; status?: (id: string) => Promise<AttemptStatus>; store?: LocalStore; epoch?: number }) {
  const store = opts.store ?? memoryStore();
  const views: SubmitView[] = [];
  const posts: string[] = [];
  let n = 0;
  const deps: FlowDeps = {
    store,
    post: async (id) => {
      posts.push(id);
      return opts.post(id, store);
    },
    status: opts.status ?? (async () => ({ intent: 'unknown', epoch: 0, receipt: null })),
    online: () => true,
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    timeScale: 0.001,
  };
  const flow = new SubmitFlow(deps, 'FS-TEST-0001', opts.epoch ?? 0, (v) => views.push(v));
  return { flow, store, views, posts };
}

describe('SubmitFlow (browser half of exactly-once)', () => {
  it('saves the intent to the local store BEFORE the request is sent', async () => {
    let storedAtSend: number | null = null;
    const h = harness({
      post: async (id, store) => {
        storedAtSend = (await store.intentsFor('FS-TEST-0001')).filter((i) => i.intentId === id).length;
        return { kind: 'answer', result: { outcome: 'reached', receipt } };
      },
    });
    await h.flow.submit(snap());
    expect(storedAtSend).toBe(1);
    expect(h.flow.current).toEqual({ phase: 'reached', receipt, already: false });
    const [intent] = await h.store.intentsFor('FS-TEST-0001');
    expect(intent?.status).toBe('resolved');
  });

  it('lost reply: asks the server, then shows the SAME receipt without resending', async () => {
    const h = harness({
      post: async () => ({ kind: 'unknown' }),
      status: async () => ({ intent: 'known', epoch: 0, outcome: 'reached', receipt }),
    });
    await h.flow.submit(snap());
    expect(h.views.map((v) => v.phase)).toEqual(['sending', 'checking', 'reached']);
    expect(h.posts).toHaveLength(1);
  });

  it('never arrived: only after two unknown answers; "Submit now" reuses the same intentId', async () => {
    let call = 0;
    const h = harness({
      post: async () => (++call === 1 ? { kind: 'unknown' } : { kind: 'answer', result: { outcome: 'reached', receipt } }),
    });
    await h.flow.submit(snap());
    expect(h.flow.current.phase).toBe('never_arrived');
    await h.flow.submit(snap());
    expect(h.posts).toHaveLength(2);
    expect(h.posts[0]).toBe(h.posts[1]);
    expect(h.flow.current.phase).toBe('reached');
  });

  it('after "never arrived", a request that lands late still turns into the receipt', async () => {
    let landed = false;
    const h = harness({
      post: async () => ({ kind: 'unknown' }),
      status: async (id) =>
        landed ? { intent: 'known', epoch: 0, outcome: 'reached', receipt: { ...receipt, intentId: id } } : { intent: 'unknown', epoch: 0, receipt: null },
    });
    await h.flow.submit(snap());
    expect(h.flow.current.phase).toBe('never_arrived');
    landed = true; // the slow request commits now
    await new Promise((r) => setTimeout(r, 50)); // background re-check (5 s, scaled)
    expect(h.flow.current.phase).toBe('reached');
    expect(h.posts).toHaveLength(1);
  });

  it('a double tap sends exactly one request', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({
      post: async () => {
        await gate;
        return { kind: 'answer', result: { outcome: 'reached', receipt } };
      },
    });
    const a = h.flow.submit(snap());
    const b = h.flow.submit(snap());
    release();
    await Promise.all([a, b]);
    expect(h.posts).toHaveLength(1);
  });

  it('after a reload, a pending attempt is resolved instead of resubmitted', async () => {
    const store = memoryStore();
    const first = harness({ store, post: async () => new Promise(() => {}) }); // tab dies mid-request
    void first.flow.submit(snap());
    // The tab dies once the intent is on the device (the request is on its way).
    // Polled, not a fixed sleep: under load the hash can take longer than 10 ms.
    while ((await store.intentsFor('FS-TEST-0001')).length === 0) await new Promise((r) => setTimeout(r, 5));
    first.flow.dispose();
    const second = harness({
      store,
      post: async () => {
        throw new Error('must not resend');
      },
      status: async () => ({ intent: 'known', epoch: 0, outcome: 'reached', receipt }),
    });
    await second.flow.resume();
    expect(second.flow.current.phase).toBe('reached');
    expect(second.posts).toHaveLength(0);
  });

  it('discards attempts from an earlier demo take (epoch changed)', async () => {
    const store = memoryStore();
    await store.putIntent({ intentId: 'old', applicationNo: 'FS-TEST-0001', epoch: 0, hash: 'h', snapshot: snap(), createdAt: 1, status: 'pending' });
    const h = harness({ store, epoch: 1, post: async () => ({ kind: 'unknown' }) });
    await h.flow.resume();
    expect(await store.intentsFor('FS-TEST-0001')).toHaveLength(0);
    expect(h.views).toHaveLength(0);
  });

  it('changed data after "never arrived" gets a NEW intent and drops the old one', async () => {
    const h = harness({ post: async () => ({ kind: 'unknown' }) });
    await h.flow.submit(snap());
    await h.flow.submit(snap({ ifsc: 'DEMO0004812' }));
    expect(h.posts[0]).not.toBe(h.posts[1]);
    const pending = (await h.store.intentsFor('FS-TEST-0001')).filter((i) => i.status === 'pending');
    expect(pending.map((i) => i.intentId)).toEqual([h.posts[1]]);
  });

  it('a pushed receipt stops the check loop and wins', async () => {
    const h = harness({
      post: async () => ({ kind: 'unknown' }),
      status: async () => {
        throw new Error('server unreachable');
      },
    });
    const run = h.flow.submit(snap());
    await new Promise((r) => setTimeout(r, 5));
    await h.flow.applyReceipt({ ...receipt, intentId: h.posts[0]! });
    await run;
    expect(h.flow.current).toMatchObject({ phase: 'reached', already: false });
  });

  it('rate limited (429): says so at once (no "Never arrived"); the refused attempt is forgotten, so a reload does not ask about it', async () => {
    let call = 0;
    const h = harness({
      post: async () =>
        ++call === 1
          ? { kind: 'error', status: 429, message: 'Too many Final Submit attempts for this application. Try again in 3 min.' }
          : { kind: 'answer', result: { outcome: 'reached', receipt } },
    });
    await h.flow.submit(snap());
    expect(h.flow.current).toEqual({ phase: 'idle', error: 'Too many Final Submit attempts for this application. Try again in 3 min. Nothing was processed.' });
    expect(h.views.map((v) => v.phase)).toEqual(['sending', 'idle']);
    expect((await h.store.intentsFor('FS-TEST-0001')).filter((i) => i.status === 'pending')).toEqual([]);
    await h.flow.resume(); // a reload: nothing to check, so no "Never arrived"
    expect(h.flow.current.phase).toBe('idle');
    await h.flow.submit(snap());
    expect(h.flow.current.phase).toBe('reached');
    expect(new Set(h.posts).size).toBe(2);
  });

  it('rejected: shows the reason and the step to fix', async () => {
    const h = harness({
      post: async () => ({ kind: 'answer', result: { outcome: 'rejected', reason: 'Too high', step: 3, field: 'annualIncome' } }),
    });
    await h.flow.submit(snap());
    expect(h.flow.current).toEqual({ phase: 'rejected', reason: 'Too high', step: 3, field: 'annualIncome' });
  });
});
