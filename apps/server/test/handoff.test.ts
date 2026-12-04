// Café handoff over real HTTP and Socket.IO against the test database, with a
// controllable clock for the 2-minute code and the 15-minute session.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApplicationDto,
  PhotoDraftMeta,
  CafeCreateResponse,
  CafePrint,
  CafeSession,
  CafeViewResponse,
  HandoffPreview,
  HandoffSummary,
  OtpResponse,
} from '../../../shared/api.ts';
import { FIELDS, fieldDef, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter, type Notify } from '../src/routes/api.ts';
import type { NotifyHandoff } from '../src/routes/handoff.ts';
import { CAFE_ALLOWLIST, cafeProjection, scrubLongNumbers } from '../src/services/cafe-view.ts';
import { SEED_FIELDS } from '../src/services/seed.ts';
import { attachSocket } from '../src/socket.ts';
import { FILL, SECRET, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;
let closeSocket: () => Promise<void>;
let clock = new Date();
const tick = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

/** Every body the café PC received in this file, for the masking checks. */
const cafeBodies: string[] = [];

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  const webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  let notify: Notify = () => {};
  let notifyHandoff: NotifyHandoff = () => {};
  const api = createApiRouter({
    db,
    sessionSecret: SECRET,
    secureCookies: false,
    demoMode: true,
    notify: (...a) => notify(...a),
    notifyHandoff: (...a) => notifyHandoff(...a),
    now: () => clock,
    dropDelayMs: 0,
  });
  server = createServer(createApp({ sha: 't', bootedAt: new Date(), checkDb: async () => {}, webDir, api }));
  const sock = attachSocket(server, db, SECRET);
  notify = sock.notify;
  notifyHandoff = sock.notifyHandoff;
  closeSocket = sock.close;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
});

afterAll(async () => {
  await closeSocket?.();
  server?.close();
  await maybeDb?.$disconnect();
});

/** The student's phone: a cookie session. */
class Phone {
  cookie = '';
  async json<T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }
}

/** The café PC: no cookie, only its bearer token. Records every body it gets. */
class Cafe {
  token = '';
  code = '';
  async json<T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    cafeBodies.push(text);
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }
  async open(name = 'Shree Cyber Point'): Promise<CafeCreateResponse> {
    const r = await this.json<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName: name });
    expect(r.status).toBe(201);
    this.token = r.body.token;
    this.code = r.body.code;
    return r.body;
  }
  session() {
    return this.json<CafeSession>('GET', '/api/cafe/session');
  }
}

async function phoneWithFilledApp(): Promise<Phone> {
  const p = new Phone();
  const created = await p.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
  const applicationNo = created.body.applicationNo;
  const otp = await p.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
  await p.json('POST', '/api/auth/verify', { applicationNo, otp: otp.body.demoOtp, deviceLabel: 'Phone' });
  const app = await p.json<ApplicationDto>('GET', '/api/application');
  const edits = Object.entries(FILL).map(([field, value]) => ({ field, value, baseVersion: app.body.fields[field]!.version }));
  expect((await p.json('PATCH', '/api/application/fields', { edits })).status).toBe(200);
  return p;
}

async function pairAndApprove(phone: Phone, cafe: Cafe): Promise<HandoffPreview> {
  await cafe.open();
  const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: cafe.code });
  expect(look.status).toBe(200);
  const ok = await phone.json<HandoffSummary>('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code: cafe.code });
  expect(ok.status).toBe(200);
  return look.body;
}

d('café handoff: pair, approve, view, print once, end', () => {
  it('golden path: code → approve → masked view → print data once → afterprint ends it; phone log shows the print', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    const created = await cafe.open();
    expect(created.code).toMatch(/^\d{6}$/);
    expect(created.codeSecondsLeft).toBe(120);
    expect((await cafe.session()).body).toMatchObject({ status: 'waiting', cafeName: 'Shree Cyber Point' });

    // Not approved yet: no data.
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);

    const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(look.status).toBe(200);
    expect(look.body.cafeName).toBe('Shree Cyber Point');
    expect(look.body.scopeText).toBe('Print only · Bank and Aadhaar hidden · 15 minutes');
    expect(look.body.preview.fields).toContainEqual({ label: 'Account number', value: 'XXXX XXXX 4821' });

    await phone.json('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code: cafe.code });
    const s = await cafe.session();
    expect(s.body).toMatchObject({ status: 'approved', approvedBy: 'Phone', secondsLeft: 900, printUsed: false });

    const view = await cafe.json<CafeViewResponse>('GET', '/api/cafe/view');
    expect(view.status).toBe(200);
    expect(view.body.view.steps).toHaveLength(6);
    expect(view.body.view.fields).toContainEqual({ label: 'Account number', value: 'XXXX XXXX 4821' });
    expect(view.body.view.fields).toContainEqual({ label: 'Aadhaar number (demo)', value: 'XXXX XXXX 7316' });
    expect(view.body.view.fields).toContainEqual({ label: 'Mobile', value: 'XXXXX X0001' });

    tick(60_000);
    const print = await cafe.json<CafePrint>('POST', '/api/cafe/print', {});
    expect(print.status).toBe(200);
    expect(print.body.view.applicationNo).toMatch(/^FS-/);
    const again = await cafe.json('POST', '/api/cafe/print', {});
    expect(again.status).toBe(410); // fetch-once

    const end = await cafe.json<CafeSession>('POST', '/api/cafe/end', { printed: true });
    expect(end.body).toMatchObject({ status: 'ended', reason: 'printed' });
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);

    const log = await phone.json<HandoffSummary[]>('GET', '/api/handoffs');
    expect(log.body[0]!.status).toBe('ended');
    const texts = log.body[0]!.events.map((e) => e.text);
    expect(texts.some((t) => /^Printed at \d{2}:\d{2} IST$/.test(t))).toBe(true);
    expect(texts).toContain('Print data sent to the café (once)');
    expect(texts).toContain('Café opened the masked view');

    // Every handoff step is in the append-only audit log.
    const sandbox = await db.sandbox.findFirstOrThrow({ where: { handoffs: { some: { id: look.body.handoffId } } } });
    const actions = (await db.auditLog.findMany({ where: { sandboxId: sandbox.id }, orderBy: { id: 'asc' } })).map((a) => a.action);
    for (const want of [/^Café pairing code entered/, /^Approved café "Shree Cyber Point"/, /^Café opened the masked view$/, /^Café fetched the print data \(once\)$/, /^Printed at the café at \d{2}:\d{2} IST; session ended$/]) {
      expect(actions.some((a) => want.test(a))).toBe(true);
    }
  });

  it('revoke: the café is refused at once, and its socket gets the push within a second', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    const look = await pairAndApprove(phone, cafe);
    const sock = ioClient(base, { transports: ['polling'], auth: { cafeToken: cafe.token }, reconnection: false });
    await new Promise<void>((resolve, reject) => {
      sock.on('connect', () => resolve());
      sock.on('connect_error', reject);
    });
    const pushed = new Promise<{ msg: CafeSession; at: number }>((resolve) =>
      sock.on('handoff:session', (msg: CafeSession) => resolve({ msg, at: performance.now() })),
    );
    const t0 = performance.now();
    const r = await phone.json<HandoffSummary>('POST', `/api/handoffs/${look.handoffId}/revoke`, {});
    expect(r.body.status).toBe('ended');
    const { msg, at } = await pushed;
    expect(msg).toMatchObject({ status: 'ended', reason: 'revoked' });
    expect(at - t0).toBeLessThan(1000);
    sock.close();

    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);
    expect((await cafe.json('POST', '/api/cafe/print', {})).status).toBe(401);
    expect((await cafe.session()).body).toMatchObject({ status: 'ended', reason: 'revoked' });
  });

  it('hard 15-minute expiry is enforced by the server, even with a valid token', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await pairAndApprove(phone, cafe);
    tick(15 * 60_000 - 1000);
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(200);
    tick(1000);
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);
    expect((await cafe.session()).body).toMatchObject({ status: 'ended', reason: 'expired' });
    const log = await phone.json<HandoffSummary[]>('GET', '/api/handoffs');
    expect(log.body[0]!.events.map((e) => e.text)).toContain('Ended: 15 minutes are over');
  });

  it('a café socket with an ended or unknown token is refused', async () => {
    const sock = ioClient(base, { transports: ['polling'], auth: { cafeToken: 'not-a-real-token' }, reconnection: false });
    const err = await new Promise<Error>((resolve) => sock.on('connect_error', resolve));
    expect(err.message).toBe('handoff_ended');
    sock.close();
  });
});

d('pairing codes: 2-minute validity, 5 wrong tries, single use', () => {
  it('an expired code (2 min) is rejected and cannot be approved', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await cafe.open();
    const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(look.status).toBe(200);
    tick(2 * 60_000);
    const late = await phone.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(late).toMatchObject({ status: 410, body: { error: 'code_expired' } });
    const approve = await phone.json('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code: cafe.code });
    expect(approve.status).toBe(410);
    expect((await cafe.session()).body).toMatchObject({ status: 'ended', reason: 'code_expired' });
  });

  it('5 wrong codes lock pairing: then even the right code is refused until the lock (= a code lifetime) ends', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await cafe.open();
    const wrong = cafe.code === '000000' ? '000001' : '000000';
    const msgs: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const r = await phone.json<{ error: string; message: string }>('POST', '/api/handoffs/lookup', { code: wrong });
      msgs.push(`${r.status} ${r.body.error}`);
    }
    expect(msgs).toEqual(['404 wrong_code', '404 wrong_code', '404 wrong_code', '404 wrong_code', '429 pair_locked']);
    const right = await phone.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(right).toMatchObject({ status: 429, body: { error: 'pair_locked' } });
    // By the time the lock lifts, the code it was guessing at is dead too.
    tick(2 * 60_000);
    const after = await phone.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(after).toMatchObject({ status: 410, body: { error: 'code_expired' } });
  });

  it('parallel wrong guesses cannot exceed 5 checks', async () => {
    const phone = await phoneWithFilledApp();
    const rs = await Promise.all(
      Array.from({ length: 12 }, (_, i) => phone.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: String(900000 + i) })),
    );
    expect(rs.filter((r) => r.body.error === 'wrong_code').length).toBeLessThanOrEqual(4);
    expect(rs.filter((r) => r.body.error === 'pair_locked').length).toBeGreaterThanOrEqual(8);
  });

  it('a code works once: a second phone cannot approve it again', async () => {
    const phone = await phoneWithFilledApp();
    const other = await phoneWithFilledApp();
    const cafe = new Cafe();
    const look = await pairAndApprove(phone, cafe);
    const r = await other.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect(r).toMatchObject({ status: 410, body: { error: 'code_used' } });
    const steal = await other.json('POST', `/api/handoffs/${look.handoffId}/approve`, { code: cafe.code });
    expect(steal.status).toBe(410);
  });

  it('approve needs the code, not just the pairing id', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await cafe.open();
    const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: cafe.code });
    const bad = await phone.json('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code: '123' });
    expect(bad.status).toBe(410);
    expect((await cafe.session()).body.status).toBe('waiting');
  });

  it('decline ends the pairing and tells the café', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await cafe.open();
    const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code: cafe.code });
    expect((await phone.json('POST', `/api/handoffs/${look.body.handoffId}/decline`, { code: cafe.code })).status).toBe(204);
    expect((await cafe.session()).body).toMatchObject({ status: 'ended', reason: 'declined' });
  });

  it('"printed" is only recorded if the print data was fetched (the café\'s word is not enough)', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await pairAndApprove(phone, cafe);
    const end = await cafe.json<CafeSession>('POST', '/api/cafe/end', { printed: true });
    expect(end.body).toMatchObject({ status: 'ended', reason: 'closed' });
    const log = await phone.json<HandoffSummary[]>('GET', '/api/handoffs');
    expect(log.body[0]!.events.map((e) => e.text)).not.toContainEqual(expect.stringMatching(/^Printed at/));
  });

  it('demo reset ends live café sessions', async () => {
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await pairAndApprove(phone, cafe);
    expect((await phone.json('POST', '/api/demo/reset', {})).status).toBe(200);
    expect((await cafe.json('GET', '/api/cafe/view')).status).toBe(401);
    expect((await cafe.session()).body).toMatchObject({ status: 'ended', reason: 'reset' });
  });
});

d('masking: the café never receives a full number', () => {
  it('no café response contains a 12-digit run, the account number, the Aadhaar or the mobile (fails if one does)', async () => {
    // Every café response from the tests above, plus a full fresh session.
    const phone = await phoneWithFilledApp();
    const cafe = new Cafe();
    await pairAndApprove(phone, cafe);
    await cafe.session();
    await cafe.json('GET', '/api/cafe/view');
    await cafe.json('POST', '/api/cafe/print', {});
    await cafe.json('POST', '/api/cafe/end', { printed: true });

    expect(cafeBodies.length).toBeGreaterThan(20);
    const all = cafeBodies.join('\n');
    expect(all, 'a 12-digit run reached the café').not.toMatch(/\d{12}/);
    expect(all, 'the account number reached the café').not.toContain(SEED_FIELDS.accountNo); // 30210004821 (11 digits)
    expect(all, 'the Aadhaar reached the café').not.toContain(SEED_FIELDS.aadhaar);
    expect(all, 'the mobile reached the café').not.toContain(SEED_FIELDS.mobile);
    expect(all).toContain('XXXX XXXX 4821'); // the masked form IS there
    // Fields outside the allowlist never reach a café, masked or not.
    for (const id of ['address', 'pincode', 'dob', 'rollNo', 'incomeCertNo', 'casteCertNo', 'ifsc', 'annualIncome']) {
      const v = SEED_FIELDS[id] || FILL[id]!;
      expect(all, `${id} leaked`).not.toContain(JSON.stringify(v).slice(1, -1));
    }
  });

  it('numbers written with spaces, dashes or dots in a plain field are cut too', () => {
    expect(scrubLongNumbers('Ramesh 1492 7365 7316')).toBe('Ramesh XXXX7316');
    expect(scrubLongNumbers('A/c 3021-0004-821')).toBe('A/c XXXX4821');
    expect(scrubLongNumbers('B.Tech 2nd year, roll 117')).toBe('B.Tech 2nd year, roll 117');
    expect(scrubLongNumbers('PIN 261 001')).toBe('PIN XXXX1001');
  });

  it('the projection is an allowlist: a field added later stays hidden; long numbers in plain fields are cut', () => {
    const fields: Record<string, string> = Object.fromEntries(FIELDS.map((f) => [f.id, SEED_FIELDS[f.id] ?? '']));
    fields.panLikeNewField = 'ABCDE1234F';
    fields.fullName = 'Rohit 149273657316';
    const snapshot: FormSnapshot = { fields, docs: { photo: 'a', incomeCert: 'b', casteCert: '' } };
    const v = cafeProjection({ applicationNo: 'FS-AAAA-BBBB', snapshot, status: 'draft', receiptNo: null, submittedAt: null });
    const labels = new Set(v.fields.map((f) => f.label));
    const allowedLabels = new Set(FIELDS.filter((f) => f.id in CAFE_ALLOWLIST).map((f) => f.label));
    expect(labels).toEqual(allowedLabels);
    const text = JSON.stringify(v);
    expect(text).not.toContain('ABCDE1234F');
    expect(text).not.toMatch(/\d{12}/);
    expect(v.fields).toContainEqual({ label: 'Full name (as on Aadhaar)', value: 'Rohit XXXX7316' });
    expect(v.documents).toEqual([
      { label: 'Passport photo', attached: true },
      { label: 'Income certificate', attached: true },
      { label: 'Caste certificate', attached: false },
    ]);
  });

  it("the café print footer finds the masked Aadhaar and account by shared/form.ts labels", () => {
    // apps/web/src/cafe/PrintSheet.tsx looks these up by fieldDef(id).label.
    const fields: Record<string, string> = Object.fromEntries(FIELDS.map((f) => [f.id, SEED_FIELDS[f.id] ?? '']));
    const v = cafeProjection({ applicationNo: 'FS-AAAA-BBBB', snapshot: { fields, docs: { photo: '', incomeCert: '', casteCert: '' } }, status: 'draft', receiptNo: null, submittedAt: null });
    const byLabel = (id: string) => v.fields.find((f) => f.label === fieldDef(id)!.label)?.value;
    expect(byLabel('aadhaar')).toMatch(/^XXXX XXXX \d{4}$/);
    expect(byLabel('accountNo')).toMatch(/^XXXX XXXX \d{4}$/);
  });
});

d('photo draft: working copy + crop box shared across devices', () => {
  // A tiny but real PNG header is enough: the server sniffs the type, it does not decode.
  const png = (tag: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag, 1, 2, 3]);
  async function putWorking(p: Phone, bytes: Uint8Array, w = 960, h = 1200) {
    const res = await fetch(`${base}/api/application/photo/working?w=${w}&h=${h}`, {
      method: 'PUT',
      headers: { 'content-type': 'image/png', cookie: p.cookie },
      body: bytes,
    });
    return { status: res.status, body: (await res.json()) as PhotoDraftMeta };
  }
  const box = { x: 180, y: 225, w: 600, h: 750, zoom: 1.6 };
  const readout = { firstBytes: 28_800, finalBytes: 20_200, quality: 0.83, scale: 1 };

  it('saves the box in working-copy pixels; another device reads it back exactly', async () => {
    const laptop = await phoneWithFilledApp();
    const w = await putWorking(laptop, png(1));
    expect(w.status).toBe(200);
    expect(w.body.working).toMatchObject({ width: 960, height: 1200 });
    const saved = await laptop.json<PhotoDraftMeta>('PUT', '/api/application/photo/crop', { workingSha256: w.body.working!.sha256, crop: box, readout });
    expect(saved.status).toBe(200);
    const again = await laptop.json<PhotoDraftMeta>('GET', '/api/application/photo');
    expect(again.body.crop).toEqual(box);
    expect(again.body.readout).toEqual(readout);
  });

  it('re-sending the same working copy keeps the crop; a new photo clears it; a stale crop is refused', async () => {
    const p = await phoneWithFilledApp();
    const w = await putWorking(p, png(1));
    await p.json('PUT', '/api/application/photo/crop', { workingSha256: w.body.working!.sha256, crop: box, readout });
    const retry = await putWorking(p, png(1));
    expect(retry.body.crop).toEqual(box); // a retried upload must not wipe the crop
    const fresh = await putWorking(p, png(2));
    expect(fresh.body.crop).toBeNull();
    const stale = await p.json<{ error: string }>('PUT', '/api/application/photo/crop', { workingSha256: w.body.working!.sha256, crop: box, readout });
    expect(stale).toMatchObject({ status: 409, body: { error: 'stale_working_copy' } });
  });

  it('refuses a box outside the photo, an oversized working copy, and a final photo over 20 KB', async () => {
    const p = await phoneWithFilledApp();
    const w = await putWorking(p, png(1));
    const out = await p.json('PUT', '/api/application/photo/crop', { workingSha256: w.body.working!.sha256, crop: { ...box, x: 900 } });
    expect(out.status).toBe(400);
    const big = new Uint8Array(401 * 1024);
    big.set(png(3));
    expect((await putWorking(p, big)).status).toBe(413);
    const photo = new Uint8Array(21 * 1024);
    photo.set(png(4));
    const r = await fetch(`${base}/api/application/documents/photo`, { method: 'PUT', headers: { 'content-type': 'image/png', cookie: p.cookie }, body: photo });
    expect(r.status).toBe(413);
  });
});
