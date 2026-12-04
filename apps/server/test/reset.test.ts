// Demo reset wipes a take completely: form, edit log, conflicts, café
// sessions, uploads, the photo draft, the submission and its attempts, the
// demo switches, the pairing lock and every device's screen state. Nothing of
// the old take reaches the next one, and no other sandbox is touched. Only
// the audit log keeps the history (it is append-only by design).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApplicationDto,
  AttemptStatus,
  CafeCreateResponse,
  CafeSession,
  DevicesResponse,
  HandoffPreview,
  HandoffSummary,
  OtpResponse,
  PhotoDraftMeta,
  SaveEditsResponse,
  ServerRecord,
  SubmitResult,
} from '../../../shared/api.ts';
import { DOCS, FIELDS, canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter } from '../src/routes/api.ts';
import { SEED_DOCS, SEED_FIELDS } from '../src/services/seed.ts';
import { sha256Hex } from '../src/services/submit.ts';
import { FILL, PHOTO_PNG, SECRET, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  const webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  const api = createApiRouter({ db, sessionSecret: SECRET, secureCookies: false, demoMode: true, notify: () => {}, dropDelayMs: 0 });
  server = createServer(createApp({ sha: 't', bootedAt: new Date(), checkDb: async () => {}, webDir, api }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
});

afterAll(async () => {
  server?.close();
  await maybeDb?.$disconnect();
});

class Client {
  cookie = '';
  bearer = '';
  async json<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': raw ? 'image/png' : 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.bearer ? { authorization: `Bearer ${this.bearer}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }
}

async function login(applicationNo: string, deviceLabel: string): Promise<Client> {
  const c = new Client();
  const otp = await c.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
  expect((await c.json('POST', '/api/auth/verify', { applicationNo, otp: otp.body.demoOtp, deviceLabel })).status).toBe(200);
  return c;
}

async function newSandbox(): Promise<string> {
  return (await new Client().json<{ applicationNo: string }>('POST', '/api/sandboxes', {})).body.applicationNo;
}

const edit = (c: Client, epoch: number, field: string, value: string, baseVersion: number) =>
  c.json<SaveEditsResponse>('POST', '/api/application/edits', {
    epoch,
    edits: [{ id: randomUUID(), field, value, baseVersion, madeAt: Date.now(), offline: false }],
  });

async function snapshotOf(c: Client): Promise<{ snapshot: FormSnapshot; hash: string }> {
  const app = (await c.json<ApplicationDto>('GET', '/api/application')).body;
  const snapshot: FormSnapshot = {
    fields: Object.fromEntries(FIELDS.map((f) => [f.id, app.fields[f.id]?.value ?? ''])),
    docs: Object.fromEntries(DOCS.map((x) => [x.kind, app.documents[x.kind]?.sha256 ?? ''])) as FormSnapshot['docs'],
  };
  return { snapshot, hash: sha256Hex(canonicalSnapshot(snapshot)) };
}

async function fillAndSubmit(c: Client): Promise<{ intentId: string; receiptNo: string }> {
  const app = (await c.json<ApplicationDto>('GET', '/api/application')).body;
  for (const [field, value] of Object.entries(FILL)) {
    expect((await edit(c, app.epoch, field, value, app.fields[field]!.version)).body.results[0]!.outcome).toBe('applied');
  }
  expect((await c.json('PUT', '/api/application/documents/photo', PHOTO_PNG)).status).toBe(200);
  const { snapshot, hash } = await snapshotOf(c);
  const intentId = randomUUID();
  const r = await c.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': intentId });
  expect(r.status).toBe(201);
  if (r.body.outcome !== 'reached') throw new Error(r.body.outcome);
  return { intentId, receiptNo: r.body.receipt.receiptNo };
}

/** Everything about one sandbox, as rows. */
async function rows(applicationNo: string) {
  const sb = await db.sandbox.findUniqueOrThrow({ where: { applicationNo }, include: { application: true } });
  const applicationId = sb.application!.id;
  return {
    sb,
    app: sb.application!,
    fields: Object.fromEntries((await db.fieldValue.findMany({ where: { applicationId } })).map((f) => [f.field, f])),
    documents: await db.document.findMany({ where: { applicationId }, select: { kind: true, sha256: true } }),
    submissions: await db.submission.count({ where: { applicationId } }),
    attempts: await db.submitAttempt.count({ where: { applicationId } }),
    edits: await db.edit.count({ where: { applicationId } }),
    conflicts: await db.conflict.count({ where: { applicationId } }),
    photoDrafts: await db.photoDraft.count({ where: { applicationId } }),
    liveHandoffs: await db.handoff.count({ where: { sandboxId: sb.id, status: { in: ['waiting', 'approved'] } } }),
    devices: await db.device.findMany({ where: { sandboxId: sb.id } }),
  };
}

d('demo reset: nothing of the old take leaks into the next one', () => {
  it('a take with everything in it (edits, an open conflict, café sessions, uploads, a photo crop, attempts, armed switches, a pairing lock, screen state) resets to the seed, row by row', async () => {
    const appNo = await newSandbox();
    const other = await newSandbox(); // a stranger's sandbox: must not change
    const stranger = await login(other, 'Laptop');
    await edit(stranger, 0, 'district', 'Lucknow', 1);
    const strangerBefore = await rows(other);

    const laptop = await login(appNo, 'Laptop');
    const tablet = await login(appNo, 'Tablet');
    const app0 = (await laptop.json<ApplicationDto>('GET', '/api/application')).body;
    const v0 = (f: string) => app0.fields[f]!.version;

    // Edits, then a held conflict: the tablet's IFSC was made on the old version.
    expect((await edit(laptop, 0, 'district', 'Lucknow', v0('district'))).body.results[0]!.outcome).toBe('applied');
    expect((await edit(laptop, 0, 'ifsc', 'DEMO0004821', v0('ifsc'))).body.results[0]!.outcome).toBe('applied');
    expect((await edit(tablet, 0, 'ifsc', 'DEMO0004812', v0('ifsc'))).body.results[0]!.outcome).toBe('conflict');

    // Uploads: a new income certificate, a photo working copy with a crop box.
    expect((await laptop.json('PUT', '/api/application/documents/incomeCert', PHOTO_PNG)).status).toBe(200);
    const working = await laptop.json<PhotoDraftMeta>('PUT', '/api/application/photo/working?w=100&h=120', PHOTO_PNG);
    expect(working.status).toBe(200);
    const crop = await laptop.json('PUT', '/api/application/photo/crop', { workingSha256: working.body.working!.sha256, crop: { x: 5, y: 5, w: 60, h: 77, zoom: 1.4 } });
    expect(crop.status).toBe(200);

    // Screen state and an unsynced report from the tablet.
    await tablet.json('POST', '/api/devices/heartbeat', { pending: 3, pendingSince: Date.now() - 5000, note: 'photo', screen: { step: 4, focus: 'ifsc', caret: 4, preview: null, panel: null }, screenAt: Date.now(), sentAt: Date.now() });

    // A Final Submit attempt (refused: the conflict is open) and both drop switches armed.
    const { snapshot, hash } = await snapshotOf(laptop);
    const oldIntent = randomUUID();
    expect((await laptop.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': oldIntent })).status).toBe(422);
    await laptop.json('PUT', '/api/demo/drops', { dropNextReply: true, loseNextRequest: true });

    // Café: one approved session, one PC still waiting for approval; then a pairing lock.
    const cafe = new Client();
    const c1 = await cafe.json<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName: 'Shree Cyber Point' });
    cafe.bearer = c1.body.token;
    const look = await laptop.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: c1.body.code });
    expect((await laptop.json<HandoffSummary>('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code: c1.body.code })).status).toBe(200);
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(200);
    const waitingCafe = new Client();
    const c2 = await waitingCafe.json<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName: 'Second PC' });
    waitingCafe.bearer = c2.body.token;
    // The tablet looked this one up but never approved it: a waiting PC belongs to no application yet.
    expect((await tablet.json('POST', '/api/handoffs/lookup', { code: c2.body.code })).status).toBe(200);
    for (let i = 0; i < 5; i++) await tablet.json('POST', '/api/handoffs/lookup', { code: String(100000 + i) });

    const before = await rows(appNo);
    expect(before).toMatchObject({ edits: 3, conflicts: 1, photoDrafts: 1, attempts: 1, liveHandoffs: 1 });
    expect(before.sb.pairLockedUntil).not.toBeNull();
    expect(before.sb.dropNextReply && before.sb.loseNextRequest).toBe(true);
    expect(before.devices.some((x) => x.screen !== null && x.pendingCount === 3)).toBe(true);

    // --- Reset -----------------------------------------------------------------
    const reset = await tablet.json<{ epoch: number }>('POST', '/api/demo/reset', {});
    expect(reset.status).toBe(200);
    expect(reset.body.epoch).toBe(1);

    const after = await rows(appNo);
    expect(after).toMatchObject({ submissions: 0, attempts: 0, edits: 0, conflicts: 0, photoDrafts: 0, liveHandoffs: 0 });
    // The form is the seed again; every version moved forward, so stale devices notice.
    for (const f of FIELDS) {
      expect(after.fields[f.id]!.value, f.id).toBe(SEED_FIELDS[f.id] ?? '');
      expect(after.fields[f.id]!.version, f.id).toBeGreaterThan(before.fields[f.id]!.version);
      expect(after.fields[f.id]!.updatedByDeviceId, f.id).toBeNull();
    }
    // Documents are exactly the seed's: the uploaded certificate is gone, no photo.
    const docs = (xs: { kind: string; sha256: string }[]) => xs.map((x) => `${x.kind}:${x.sha256}`).sort();
    expect(docs(after.documents)).toEqual(docs(SEED_DOCS.map((x) => ({ kind: x.kind, sha256: x.sha256 }))));
    expect(after.app).toMatchObject({ status: 'draft', submittedAt: null, currentStep: 1, epoch: 1 });
    expect(after.sb).toMatchObject({ dropNextReply: false, loseNextRequest: false, pairWrongTries: 0, pairLockedUntil: null });
    expect(Math.abs(after.sb.deadlineAt.getTime() - (Date.now() + 2 * 3600_000))).toBeLessThan(60_000);
    for (const dv of after.devices) expect(dv).toMatchObject({ screen: null, screenAt: null, pendingCount: 0, pendingSince: null, pendingNote: null });
    // Devices stay logged in (a take is not a logout).
    expect(after.devices).toHaveLength(2);

    // What the devices and the café now see.
    const app1 = (await laptop.json<ApplicationDto>('GET', '/api/application')).body;
    expect(app1).toMatchObject({ epoch: 1, status: 'draft', receipt: null, conflicts: [] });
    expect(app1.documents.photo).toBeNull();
    const rec = (await laptop.json<ServerRecord>('GET', '/api/application/server-record')).body;
    expect(rec).toMatchObject({ submission: null, attempts: [], demo: { dropNextReply: false, loseNextRequest: false } });
    expect((await laptop.json<PhotoDraftMeta>('GET', '/api/application/photo')).body).toEqual({ working: null, crop: null, readout: null, updatedAt: null });
    const devs = (await laptop.json<DevicesResponse>('GET', '/api/devices')).body;
    expect(devs.resume).toBeNull();
    expect(devs.devices.every((x) => x.pending === null)).toBe(true);
    const list = (await laptop.json<HandoffSummary[]>('GET', '/api/handoffs')).body;
    expect(list.every((h) => h.status === 'ended')).toBe(true);
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);
    expect((await cafe.json<CafeSession>('GET', '/api/cafe/session')).body).toMatchObject({ status: 'ended', reason: 'reset' });
    // The other café PC was never this application's: it still waits for its own student.
    expect((await waitingCafe.json<CafeSession>('GET', '/api/cafe/session')).body).toMatchObject({ status: 'waiting' });
    // The pairing lock is gone: the next take can pair at once.
    const fresh = new Client();
    const c3 = await fresh.json<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName: 'Next take' });
    expect((await tablet.json('POST', '/api/handoffs/lookup', { code: c3.body.code })).status).toBe(200);

    // Old-take messages cannot land in the new take.
    const stale = await edit(tablet, 0, 'district', 'Agra', 99);
    expect(stale.status).toBe(409);
    expect((stale.body as unknown as { error: string }).error).toBe('stale_epoch');
    const old = (await laptop.json<AttemptStatus>('GET', `/api/application/attempts/${oldIntent}`)).body;
    expect(old).toMatchObject({ intent: 'unknown', epoch: 1, receipt: null });

    // The audit log keeps the history and says what happened.
    const resets = await db.auditLog.count({ where: { sandboxId: after.sb.id, action: 'Sandbox reset to seed (demo)' } });
    expect(resets).toBe(1);

    // Nobody else's sandbox moved.
    const strangerAfter = await rows(other);
    expect(strangerAfter.fields.district!.value).toBe('Lucknow');
    expect({ ...strangerAfter, sb: null, devices: null }).toEqual({ ...strangerBefore, sb: null, devices: null });
  });

  it('a submitted take resets too: the receipt is gone, the old attempt is unknown, and the next Final Submit gets a new receipt', async () => {
    const appNo = await newSandbox();
    const phone = await login(appNo, 'Phone');
    const first = await fillAndSubmit(phone);
    expect((await rows(appNo)).submissions).toBe(1);

    expect((await phone.json('POST', '/api/demo/reset', {})).status).toBe(200);
    const after = await rows(appNo);
    expect(after).toMatchObject({ submissions: 0, attempts: 0, edits: 0 });
    expect(after.app.status).toBe('draft');
    expect((await phone.json<AttemptStatus>('GET', `/api/application/attempts/${first.intentId}`)).body).toMatchObject({ intent: 'unknown', receipt: null });

    const second = await fillAndSubmit(phone);
    expect(second.receiptNo).not.toBe(first.receiptNo);
    expect((await rows(appNo)).submissions).toBe(1);
  });
});
