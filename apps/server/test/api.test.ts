import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApplicationDto, AttemptStatus, OtpResponse, Receipt, SubmitResult } from '../../../shared/api.ts';
import { canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter, type Notify } from '../src/routes/api.ts';
import { attachSocket } from '../src/socket.ts';
import { sha256Hex } from '../src/services/submit.ts';
import { FILL, PHOTO_PNG, SECRET, newIntent, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;
let closeSocket: () => Promise<void>;

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  const webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  let notify: Notify = () => {};
  const api = createApiRouter({
    db,
    sessionSecret: SECRET,
    secureCookies: false,
    demoMode: true,
    notify: (...a) => notify(...a),
    dropDelayMs: 0,
  });
  server = createServer(createApp({ sha: 't', bootedAt: new Date(), checkDb: async () => {}, webDir, api }));
  const sock = attachSocket(server, db, SECRET);
  notify = sock.notify;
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

/** A tiny browser: one cookie jar, JSON in and out. */
class Client {
  cookie = '';
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return res;
  }
  async json<T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }> {
    const res = await this.req(method, url, body, headers);
    return { status: res.status, body: (await res.json()) as T };
  }
}

async function loggedIn(label = 'Phone', applicationNo?: string): Promise<{ c: Client; applicationNo: string }> {
  const c = new Client();
  if (!applicationNo) {
    const created = await c.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
    expect(created.status).toBe(201);
    applicationNo = created.body.applicationNo;
  }
  const otp = await c.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
  expect(otp.body.demoOtp).toMatch(/^\d{6}$/);
  const v = await c.req('POST', '/api/auth/verify', { applicationNo, otp: otp.body.demoOtp, deviceLabel: label });
  expect(v.status).toBe(200);
  expect(c.cookie).toMatch(/^fs_session=/);
  return { c, applicationNo };
}

async function fillAndSnapshot(c: Client): Promise<{ hash: string; snapshot: FormSnapshot }> {
  const app0 = await c.json<ApplicationDto>('GET', '/api/application');
  const edits = Object.entries(FILL).map(([field, value]) => ({ field, value, baseVersion: app0.body.fields[field]!.version }));
  expect((await c.req('PATCH', '/api/application/fields', { edits })).status).toBe(200);
  const up = await fetch(`${base}/api/application/documents/photo`, {
    method: 'PUT',
    headers: { 'content-type': 'image/png', cookie: c.cookie },
    body: PHOTO_PNG,
  });
  expect(up.status).toBe(200);
  const app = (await c.json<ApplicationDto>('GET', '/api/application')).body;
  const snapshot: FormSnapshot = {
    fields: Object.fromEntries(Object.entries(app.fields).map(([k, v]) => [k, v.value])),
    docs: {
      photo: app.documents.photo?.sha256 ?? '',
      incomeCert: app.documents.incomeCert?.sha256 ?? '',
      casteCert: app.documents.casteCert?.sha256 ?? '',
    },
  };
  return { snapshot, hash: sha256Hex(canonicalSnapshot(snapshot)) };
}

const submissions = async (applicationNo: string) =>
  db.submission.count({ where: { application: { sandbox: { applicationNo } } } });

d('HTTP: login, golden path, drops', () => {
  it('golden path: OTP login, fill, submit, receipt, form locked', async () => {
    const { c, applicationNo } = await loggedIn();
    const { hash, snapshot } = await fillAndSnapshot(c);
    const r = await c.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': newIntent() });
    expect(r.status).toBe(201);
    expect(r.body.outcome).toBe('reached');
    expect(await submissions(applicationNo)).toBe(1);
    const locked = await c.req('PATCH', '/api/application/fields', { edits: [{ field: 'ifsc', value: 'DEMO0004812', baseVersion: 9 }] });
    expect(locked.status).toBe(423);
    expect(((await locked.json()) as { message: string }).message).toMatch(/^Application submitted at \d{2}:\d{2}:\d{2} IST, now locked\.$/);
  });

  it('"Drop the reply": connection cut, but the row exists once and the status query returns the same receipt', async () => {
    const { c, applicationNo } = await loggedIn();
    const { hash, snapshot } = await fillAndSnapshot(c);
    expect((await c.json('PUT', '/api/demo/drops', { dropNextReply: true })).status).toBe(200);
    const intent = newIntent();
    // Headers arrive, then the body is cut: the reply cannot be read.
    const cut = await c.req('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': intent });
    await expect(cut.json()).rejects.toThrow();
    expect(await submissions(applicationNo)).toBe(1);

    const st = await c.json<AttemptStatus>('GET', `/api/application/attempts/${intent}`);
    expect(st.body).toMatchObject({ intent: 'known', outcome: 'reached' });

    // Re-tapping with the same intent returns the same receipt, no second row.
    const again = await c.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': intent });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ outcome: 'reached', receipt: (st.body as { receipt: Receipt }).receipt });
    expect(await submissions(applicationNo)).toBe(1);
  });

  it('"Lose the request": nothing recorded, status unknown, submit again succeeds once', async () => {
    const { c, applicationNo } = await loggedIn();
    const { hash, snapshot } = await fillAndSnapshot(c);
    await c.json('PUT', '/api/demo/drops', { loseNextRequest: true });
    const intent = newIntent();
    const lost = await c.req('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': intent });
    expect(lost.status).toBe(502); // what Cloudflare shows when the origin is never reached
    expect(lost.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await submissions(applicationNo)).toBe(0);
    const st = await c.json<AttemptStatus>('GET', `/api/application/attempts/${intent}`);
    expect(st.body).toMatchObject({ intent: 'unknown', receipt: null });
    const ok = await c.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': intent });
    expect(ok.status).toBe(201);
    expect(await submissions(applicationNo)).toBe(1);
  });

  it('a second device on the same sandbox gets the receipt pushed, even over polling only', async () => {
    const { c, applicationNo } = await loggedIn('Phone');
    const { c: laptop } = await loggedIn('Laptop', applicationNo);
    const { hash, snapshot } = await fillAndSnapshot(c);

    const sock = ioClient(base, { transports: ['polling'], extraHeaders: { cookie: laptop.cookie }, reconnection: false });
    await new Promise<void>((resolve, reject) => {
      sock.on('connect', () => resolve());
      sock.on('connect_error', reject);
    });
    expect(sock.io.engine.transport.name).toBe('polling');
    const pushed = new Promise<Receipt>((resolve) => sock.on('application:submitted', resolve));
    const r = await c.json<SubmitResult>('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': newIntent() });
    const receipt = await pushed;
    sock.close();
    expect(r.body.outcome === 'reached' && r.body.receipt.receiptNo).toBe(receipt.receiptNo);
    expect(receipt.deviceLabel).toBe('Phone');

    // And the laptop's own view now shows the receipt.
    const app = await laptop.json<ApplicationDto>('GET', '/api/application');
    expect(app.body.status).toBe('submitted');
    expect(app.body.receipt?.receiptNo).toBe(receipt.receiptNo);
  });

  it('does not push the receipt back to the socket that submitted (it has the HTTP reply)', async () => {
    const { c } = await loggedIn('Phone');
    const { hash, snapshot } = await fillAndSnapshot(c);
    const mine = ioClient(base, { transports: ['polling'], extraHeaders: { cookie: c.cookie }, reconnection: false });
    const other = ioClient(base, { transports: ['polling'], extraHeaders: { cookie: c.cookie }, reconnection: false });
    await Promise.all([mine, other].map((s) => new Promise<void>((r) => s.on('connect', () => r()))));
    let mineGot = false;
    mine.on('application:submitted', () => (mineGot = true));
    const otherGot = new Promise<Receipt>((r) => other.on('application:submitted', r));
    await c.json('POST', '/api/application/submit', { hash, snapshot }, { 'idempotency-key': newIntent(), 'x-socket-id': mine.id! });
    await otherGot;
    await new Promise((r) => setTimeout(r, 200));
    mine.close();
    other.close();
    expect(mineGot).toBe(false);
  });

  it('refuses sockets without a session', async () => {
    const sock = ioClient(base, { transports: ['polling'], reconnection: false });
    const err = await new Promise<Error>((resolve) => sock.on('connect_error', resolve));
    sock.close();
    expect(err.message).toBe('not_logged_in');
  });

  it('refuses simple (CSRF-able) content types on writes, and 401s without a session', async () => {
    const res = await fetch(`${base}/api/sandboxes`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    expect(res.status).toBe(415);
    const anon = await fetch(`${base}/api/application`);
    expect(anon.status).toBe(401);
  });

  it('parallel OTP guesses: at most 5 are checked against one OTP', async () => {
    const c = new Client();
    const { body } = await c.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
    await c.json('POST', '/api/auth/otp', { applicationNo: body.applicationNo });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        c
          .req('POST', '/api/auth/verify', { applicationNo: body.applicationNo, otp: String(i).padStart(6, '9'), deviceLabel: 'Phone' })
          .then(async (r) => (r.status === 200 ? 'ok' : ((await r.json()) as { error: string }).error)),
      ),
    );
    // Only these were actually compared against the OTP. Everything else was
    // refused before comparison (locked, or the OTP was already cleared).
    const compared = results.filter((e) => e === 'ok' || e === 'otp_wrong');
    expect(compared.length).toBeLessThanOrEqual(4); // the 5th wrong try locks (429)
    expect(results.every((e) => ['ok', 'otp_wrong', 'otp_locked', 'otp_expired'].includes(e))).toBe(true);
  });

  it('refuses a new OTP within the cooldown', async () => {
    const c = new Client();
    const { body } = await c.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
    expect((await c.req('POST', '/api/auth/otp', { applicationNo: body.applicationNo })).status).toBe(200);
    const again = await c.json<{ error: string }>('POST', '/api/auth/otp', { applicationNo: body.applicationNo });
    expect(again.status).toBe(429);
    expect(again.body.error).toBe('otp_cooldown');
  });

  it('400s a malformed snapshot instead of crashing (fields: null)', async () => {
    const { c } = await loggedIn();
    const r = await c.json<{ error: string }>('POST', '/api/application/submit', { hash: 'a'.repeat(64), snapshot: { fields: null, docs: null } }, { 'idempotency-key': newIntent() });
    expect(r.status).toBe(400);
  });

  it('locks the OTP after 5 wrong tries', async () => {
    const c = new Client();
    const { body } = await c.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
    await c.json('POST', '/api/auth/otp', { applicationNo: body.applicationNo });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await c.req('POST', '/api/auth/verify', { applicationNo: body.applicationNo, otp: '000000', deviceLabel: 'Phone' })).status);
    }
    // A wrong guess could in theory be right (1 in a million); the last call must lock.
    expect(codes.at(-1)).toBe(429);
  });
});
