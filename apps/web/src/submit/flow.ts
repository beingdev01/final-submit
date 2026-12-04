// The browser half of exactly-once Final Submit.
//
//   1. Fingerprint the snapshot the student is looking at (SHA-256, fixed order).
//   2. Save { intentId, hash, snapshot } to IndexedDB BEFORE sending anything.
//   3. POST with Idempotency-Key = intentId. Every retry reuses that key.
//   4. No clear answer (timeout, cut connection, proxy error, offline)?
//      Never say "try again". Ask the server what it received for that intent:
//        known    -> Reached / Already submitted / Rejected (the recorded answer)
//        unknown  -> Never arrived (asked twice, 2 s apart): "Submit now" reuses
//                    the same intentId, so even a late arrival can't duplicate.
//   5. A reload mid-flight finds the pending intent and resumes at step 4.

import type { AttemptStatus, Receipt, SubmitResult } from '../../../../shared/api.ts';
import type { FormSnapshot, StepNo } from '../../../../shared/form.ts';
import { ApiError, NetworkError, call } from '../lib/api.ts';
import { fingerprint } from '../lib/hash.ts';
import type { LocalStore, StoredIntent } from '../lib/idb.ts';

export type SubmitView =
  | { phase: 'idle'; error?: string }
  | { phase: 'sending' }
  | { phase: 'checking'; offline: boolean; note: string }
  | { phase: 'reached'; receipt: Receipt; already: boolean }
  | { phase: 'never_arrived' }
  | { phase: 'rejected'; reason: string; step: StepNo | null; field: string | null };

type PostResult =
  | { kind: 'answer'; result: SubmitResult }
  | { kind: 'unknown' }
  | { kind: 'error'; status: number; message: string };

export interface FlowDeps {
  store: LocalStore;
  post(intentId: string, body: { hash: string; snapshot: FormSnapshot }): Promise<PostResult>;
  status(intentId: string): Promise<AttemptStatus>;
  online(): boolean;
  newId(): string;
  /** Multiplies every wait (tests use a tiny value). Default 1. */
  timeScale?: number;
}

export const CHECKING = 'Checking what the server received…';

export function browserFlowDeps(store: LocalStore, socketId: () => string | undefined): FlowDeps {
  return {
    store,
    async post(intentId, body) {
      const sid = socketId();
      let r;
      try {
        r = await call('POST', '/api/application/submit', body, {
          timeoutMs: 15_000,
          headers: { 'Idempotency-Key': intentId, ...(sid ? { 'X-Socket-Id': sid } : {}) },
        });
      } catch (err) {
        if (err instanceof ApiError) return { kind: 'error', status: err.status, message: err.message };
        return { kind: 'unknown' }; // timeout, cut connection, cut body, proxy error page
      }
      const data = (r.data ?? {}) as Partial<SubmitResult & { message: string }>;
      if ([200, 201, 409, 422].includes(r.status) && typeof data.outcome === 'string') {
        return { kind: 'answer', result: data as SubmitResult };
      }
      return { kind: 'error', status: r.status, message: data.message ?? `Request failed (${r.status}).` };
    },
    async status(intentId) {
      const r = await call('GET', `/api/application/attempts/${intentId}`, undefined, { timeoutMs: 8_000 });
      if (r.status !== 200) {
        const body = (r.data ?? {}) as { error?: string; message?: string };
        throw new ApiError(r.status, body.error ?? 'error', body.message ?? 'Status check failed.');
      }
      return r.data as AttemptStatus;
    },
    online: () => navigator.onLine,
    newId: () => crypto.randomUUID(),
  };
}

export class SubmitFlow {
  private view: SubmitView = { phase: 'idle' };
  private busy = false;
  private disposed = false;
  /** Bumped to stop a running check loop (a receipt arrived, or the flow was disposed). */
  private gen = 0;
  private wakeUp: (() => void) | null = null;
  private readonly onOnline = () => this.wake();
  private readonly deps: FlowDeps;
  private readonly applicationNo: string;
  private readonly epoch: number;
  private readonly onChange: (v: SubmitView) => void;

  constructor(deps: FlowDeps, applicationNo: string, epoch: number, onChange: (v: SubmitView) => void) {
    this.deps = deps;
    this.applicationNo = applicationNo;
    this.epoch = epoch;
    this.onChange = onChange;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
  }

  get current(): SubmitView {
    return this.view;
  }

  dispose(): void {
    this.disposed = true;
    this.gen += 1;
    this.wake();
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  }

  /** The student changed data after a rejection: the old verdict no longer applies. */
  dismissRejection(): void {
    if (this.view.phase === 'rejected') this.set({ phase: 'idle' });
  }

  /** "Check now": cut a waiting period short. */
  wake(): void {
    const w = this.wakeUp;
    this.wakeUp = null;
    w?.();
  }

  private set(v: SubmitView): void {
    this.view = v;
    if (!this.disposed) this.onChange(v);
  }

  private sleep(ms: number): Promise<void> {
    const scaled = ms * (this.deps.timeScale ?? 1);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.wakeUp = null;
        resolve();
      }, scaled);
      this.wakeUp = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }

  private async pending(): Promise<StoredIntent[]> {
    const all = await this.deps.store.intentsFor(this.applicationNo);
    return all.filter((i) => i.status === 'pending');
  }

  /** Final Submit (and "Submit now" after Never arrived). Re-entrant calls are ignored. */
  async submit(snapshot: FormSnapshot): Promise<void> {
    if (this.busy) return;
    const p = this.view.phase;
    if (p === 'sending' || p === 'checking' || p === 'reached') return;
    this.busy = true;
    this.gen += 1; // stop a background late-arrival watch, if any
    this.wake();
    try {
      const hash = await fingerprint(snapshot);
      const open = (await this.pending()).filter((i) => i.epoch === this.epoch);
      let intent = open.find((i) => i.hash === hash);
      // An older unresolved attempt for DIFFERENT data is superseded. If it
      // ever arrives late, the server's fingerprint check rejects it.
      for (const old of open) if (old !== intent) await this.deps.store.deleteIntent(old.intentId);
      if (!intent) {
        intent = {
          intentId: this.deps.newId(),
          applicationNo: this.applicationNo,
          epoch: this.epoch,
          hash,
          snapshot,
          createdAt: Date.now(),
          status: 'pending',
        };
        // Written BEFORE the request leaves the device.
        await this.deps.store.putIntent(intent);
      }

      this.set({ phase: 'sending' });
      const r = await this.deps.post(intent.intentId, { hash, snapshot });
      if (r.kind === 'answer') return await this.resolve(intent, r.result);
      if (r.kind === 'error' && r.status === 401) {
        return this.set({ phase: 'idle', error: 'Your session ended. Log in again; this attempt is saved and will be checked.' });
      }
      if (r.kind === 'error' && r.status === 429) {
        // A clear answer: refused before anything was processed (rate limit;
        // an attempt the server already has is never limited). So this one
        // is not pending: forget it, or a reload would ask about it and show
        // "Never arrived". The next Final Submit is a new attempt; the server
        // still allows only one submission per application.
        await this.deps.store.deleteIntent(intent.intentId);
        return this.set({ phase: 'idle', error: `${r.message} Nothing was processed.` });
      }
      await this.check(intent);
    } finally {
      this.busy = false;
    }
  }

  /** On page load: an attempt that was in flight when the tab died gets resolved. */
  async resume(): Promise<void> {
    if (this.busy) return;
    const open = await this.pending();
    for (const stale of open.filter((i) => i.epoch !== this.epoch)) await this.deps.store.deleteIntent(stale.intentId);
    const latest = open.filter((i) => i.epoch === this.epoch).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!latest) return;
    this.busy = true;
    try {
      await this.check(latest);
    } finally {
      this.busy = false;
    }
  }

  /** The server says the application is submitted (push, poll or page load). */
  async applyReceipt(receipt: Receipt): Promise<void> {
    const mine = (await this.deps.store.intentsFor(this.applicationNo)).some((i) => i.intentId === receipt.intentId);
    for (const i of await this.pending()) {
      await this.deps.store.putIntent({ ...i, status: 'resolved', outcome: i.intentId === receipt.intentId ? 'reached' : 'superseded' });
    }
    this.gen += 1; // stop any running check loop: the answer is known
    this.wake();
    this.set({ phase: 'reached', receipt, already: !mine });
  }

  private async resolve(intent: StoredIntent, r: SubmitResult): Promise<void> {
    await this.deps.store.putIntent({ ...intent, status: 'resolved', outcome: r.outcome });
    if (r.outcome === 'reached') this.set({ phase: 'reached', receipt: r.receipt, already: false });
    else if (r.outcome === 'already_submitted') this.set({ phase: 'reached', receipt: r.receipt, already: true });
    else this.set({ phase: 'rejected', reason: r.reason, step: r.step, field: r.field });
  }

  private async check(intent: StoredIntent): Promise<void> {
    const g = ++this.gen;
    const live = () => g === this.gen && !this.disposed;
    this.set({ phase: 'checking', offline: !this.deps.online(), note: CHECKING });
    let unknowns = 0;
    let failures = 0;
    while (live()) {
      if (!this.deps.online()) {
        this.set({
          phase: 'checking',
          offline: true,
          note: "You're offline. This attempt is saved on this device, and we'll check what the server received the moment you're back. Don't submit again.",
        });
        await this.sleep(15_000); // also woken by the 'online' event
        continue;
      }
      try {
        const st = await this.deps.status(intent.intentId);
        if (!live()) return;
        if (st.epoch !== intent.epoch) {
          await this.deps.store.deleteIntent(intent.intentId);
          return this.set({ phase: 'idle' });
        }
        if (st.intent === 'known') return await this.resolve(intent, st);
        if (st.receipt) return await this.resolve(intent, { outcome: 'already_submitted', receipt: st.receipt });
        unknowns += 1;
        if (unknowns >= 2) {
          // The intent stays pending, so "Submit now" reuses it. Keep checking
          // quietly in case a slow request still lands: this tab is left out
          // of the receipt push, so nobody else will tell it.
          this.set({ phase: 'never_arrived' });
          void this.watchLate(intent, g);
          return;
        }
        this.set({ phase: 'checking', offline: false, note: CHECKING });
        await this.sleep(2_000);
      } catch (err) {
        if (!live()) return;
        if (err instanceof ApiError && err.status === 401) {
          return this.set({ phase: 'idle', error: 'Your session ended. Log in again; this attempt is saved and will be checked.' });
        }
        failures += 1;
        const waitMs = Math.min(10_000, 1_000 * 2 ** Math.min(failures, 4));
        this.set({
          phase: 'checking',
          offline: err instanceof NetworkError && err.kind === 'offline',
          note:
            failures >= 3
              ? `We can't reach the server to check yet. This attempt is saved on this device. Don't submit again; checking again in ${Math.round(waitMs / 1000)} s.`
              : CHECKING,
        });
        await this.sleep(waitMs);
      }
    }
  }

  /** After "Never arrived": re-check every 5 s for 2 minutes, in case the request lands late. */
  private async watchLate(intent: StoredIntent, g: number): Promise<void> {
    const live = () => g === this.gen && !this.disposed && this.view.phase === 'never_arrived';
    for (let i = 0; i < 24 && live(); i++) {
      await this.sleep(5_000);
      if (!live() || !this.deps.online()) continue;
      try {
        const st = await this.deps.status(intent.intentId);
        if (!live()) return;
        if (st.intent === 'known') return await this.resolve(intent, st);
        if (st.receipt) return await this.resolve(intent, { outcome: 'already_submitted', receipt: st.receipt });
      } catch {
        // Keep watching; the student can also press "Submit now".
      }
    }
  }
}
