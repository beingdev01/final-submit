// Rate limits over real HTTP: the abuse is blocked at the limit, and the
// normal demo (on another network, or ten judges on one shared network) is
// untouched at the same time. Visitors are told apart the way production
// does it: Caddy's X-Forwarded-For hop (here: set by the test client).
import { randomInt } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type {
  ApplicationDto,
  CafeCreateResponse,
  CafePrint,
  CafeViewResponse,
  HandoffPreview,
  OtpResponse,
  SubmitResult,
} from '../../../shared/api.ts';
import { canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter } from '../src/routes/api.ts';
import { hmac } from '../src/services/ids.ts';
import { LIMITS, RateLimiter } from '../src/services/rate-limit.ts';
import { sha256Hex } from '../src/services/submit.ts';
import { FILL, PHOTO_PNG, SECRET, newIntent, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;
// A fixed clock at the start of a 10-minute window (and early in a UTC day),
// so "the 21st request" is always in the same window as the first 20.
let clock = new Date();
const tick = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
/** Every status this file's "normal" visitors got. */
let judgeStatuses: number[] = [];

const ip = () => `198.51.${randomInt(0, 256)}.${randomInt(1, 255)}`;

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  const webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  const api = createApiRouter({
    db,
    sessionSecret: SECRET,
    secureCookies: false,
    demoMode: true,
    notify: () => {},
    now: () => clock,
    dropDelayMs: 0,
  });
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

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  clock = new Date(day + 60 * 60_000 + randomInt(0, 6) * 10 * 60_000 + 1000);
  judgeStatuses = [];
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

/** One browser on one network. */
class Visitor {
  cookie = '';
  readonly ip: string;
  readonly record: boolean;
  constructor(network: string, opts: { judge?: boolean } = {}) {
    this.ip = network;
    this.record = opts.judge ?? false;
  }
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + url, {
      method,
      headers: {
        'x-forwarded-for': this.ip,
        ...(body !== undefined ? { 'content-type': raw ? 'image/png' : 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    if (this.record) judgeStatuses.push(res.status);
    return res;
  }
  async json<T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T; res: Response }> {
    const res = await this.req(method, url, body, headers);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T, res };
  }
  async newSandbox(): Promise<string> {
    const r = await this.json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
    expect(r.status).toBe(201);
    return r.body.applicationNo;
  }
  async login(applicationNo: string, label = 'Phone'): Promise<void> {
    const otp = await this.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
    expect(otp.status).toBe(200);
    const v = await this.req('POST', '/api/auth/verify', { applicationNo, otp: otp.body.demoOtp, deviceLabel: label });
    expect(v.status).toBe(200);
  }
}

type RateLimited = { error: string; message: string };

/** A café PC on some network: start pairing, get the code. */
async function cafeCode(cafe: Visitor): Promise<{ token: string; code: string }> {
  const r = await cafe.json<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName: 'Shree Cyber Point' });
  expect(r.status).toBe(201);
  return { token: r.body.token, code: r.body.code };
}

/** A code no café has shown in this test database (so a guess with it is wrong). */
async function wrongCode(): Promise<string> {
  for (;;) {
    const c = String(randomInt(0, 1_000_000)).padStart(6, '0');
    if ((await db.handoff.count({ where: { codeHash: hmac(SECRET, `pair:${c}`) } })) === 0) return c;
  }
}

/** The whole judge tour on one network: sandbox, login, fill, café print
 * (with one typo), Final Submit. Every response is recorded. */
async function judgeTour(network: string): Promise<string> {
  const phone = new Visitor(network, { judge: true });
  const applicationNo = await phone.newSandbox();
  await phone.login(applicationNo);
  const app0 = (await phone.json<ApplicationDto>('GET', '/api/application')).body;
  const edits = Object.entries(FILL).map(([field, value]) => ({ field, value, baseVersion: app0.fields[field]!.version }));
  expect((await phone.req('PATCH', '/api/application/fields', { edits })).status).toBe(200);
  expect((await phone.req('PUT', '/api/application/documents/photo', PHOTO_PNG)).status).toBe(200);

  const cafe = new Visitor(network, { judge: true });
  const { token, code } = await cafeCode(cafe);
  const typo = await wrongCode();
  expect((await phone.req('POST', '/api/handoffs/lookup', { code: typo })).status).toBe(404);
  const look = await phone.json<HandoffPreview>('POST', '/api/handoffs/lookup', { code });
  expect(look.status).toBe(200);
  expect((await phone.req('POST', `/api/handoffs/${look.body.handoffId}/approve`, { code })).status).toBe(200);
  const auth = { authorization: `Bearer ${token}` };
  expect((await cafe.json<CafeViewResponse>('GET', '/api/cafe/view', undefined, auth)).status).toBe(200);
  expect((await cafe.json<CafePrint>('POST', '/api/cafe/print', {}, auth)).status).toBe(200);
  expect((await cafe.req('POST', '/api/cafe/end', { printed: true }, auth)).status).toBe(200);

  const app = (await phone.json<ApplicationDto>('GET', '/api/application')).body;
  const snapshot: FormSnapshot = {
    fields: Object.fromEntries(Object.entries(app.fields).map(([k, v]) => [k, v.value])),
    docs: { photo: app.documents.photo!.sha256, incomeCert: app.documents.incomeCert!.sha256, casteCert: app.documents.casteCert!.sha256 },
  };
  const sub = await phone.json<SubmitResult>(
    'POST',
    '/api/application/submit',
    { hash: sha256Hex(canonicalSnapshot(snapshot)), snapshot },
    { 'idempotency-key': newIntent() },
  );
  expect(sub.status).toBe(201);
  expect(sub.body.outcome).toBe('reached');
  return applicationNo;
}

function expect429(r: { status: number; body: unknown; res: Response }, text: RegExp): void {
  expect(r.status).toBe(429);
  const b = r.body as RateLimited;
  expect(b.error).toBe('rate_limited');
  expect(b.message).toMatch(text);
  expect(Number(r.res.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(JSON.stringify(b)).not.toMatch(/stack|at \w+ \(|prisma|node_modules/i);
}

d('rate limits: the abuse is blocked, the demo is not', () => {
  it('sandbox flood: one network gets 20 per 10 minutes, then 429 with a clear message; a judge on another network is unaffected meanwhile', async () => {
    const abuser = new Visitor(ip());
    for (let i = 0; i < LIMITS.sandboxBurst.max; i++) await abuser.newSandbox();
    const flood = await Promise.all(Array.from({ length: 10 }, () => abuser.json('POST', '/api/sandboxes', {})));
    for (const r of flood) expect429(r, /^Too many new demo applications from your network\. Try again in \d+ min\.$/);

    // At the same moment, a judge elsewhere does the whole tour.
    await judgeTour(ip());
    expect(judgeStatuses.filter((s) => s === 429)).toEqual([]);

    // Logged once per window, not once per blocked request.
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('[rate-limit] sandbox:10m'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(abuser.ip); // the log names a key, not the address

    // The next window, the same network may start again.
    tick(LIMITS.sandboxBurst.windowMs);
    await abuser.newSandbox();
  });

  it('pairing-code flood: 20 café codes per 10 minutes per network; a café on another network pairs normally at the same time', async () => {
    const flooder = new Visitor(ip());
    for (let i = 0; i < LIMITS.pairCreate.max; i++) await cafeCode(flooder);
    const more = await flooder.json('POST', '/api/cafe/handoffs', { cafeName: 'Flood' });
    expect429(more, /^Too many café pairing codes from this network\. Try again in \d+ min\.$/);
    await judgeTour(ip());
    expect(judgeStatuses.filter((s) => s === 429)).toEqual([]);
  });

  it('guess-spreading: wrong codes spread over 5 sandboxes (4 each, under every per-application lock) are stopped at 20 per network; a judge pairs normally meanwhile', async () => {
    const net = ip();
    const phones: Visitor[] = [];
    const numbers: string[] = [];
    for (let i = 0; i < 5; i++) {
      const p = new Visitor(net);
      const no = await p.newSandbox();
      await p.login(no);
      phones.push(p);
      numbers.push(no);
    }
    let wrong = 0;
    for (const p of phones) {
      for (let k = 0; k < 4; k++) {
        const r = await p.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: await wrongCode() });
        expect(r.status).toBe(404); // each application is still under its own 5-try lock
        wrong += 1;
      }
    }
    expect(wrong).toBe(LIMITS.pairWrong.max);
    // The 21st guess, from any of that network's sandboxes: blocked by the network limit.
    for (const p of phones) {
      expect429(await p.json('POST', '/api/handoffs/lookup', { code: await wrongCode() }), /^Too many wrong café codes from your network\. Try again in \d+ min\.$/);
    }
    // None of the sandboxes hit its own lock: the network limit is what stopped it.
    const locked = await db.sandbox.count({ where: { applicationNo: { in: numbers }, pairLockedUntil: { not: null } } });
    expect(locked).toBe(0);

    await judgeTour(ip());
    expect(judgeStatuses.filter((s) => s === 429)).toEqual([]);
  });

  it('a request refused by the 10-minute limit does not use up the daily allowance', async () => {
    const net = ip();
    const v = new Visitor(net);
    for (let i = 0; i < LIMITS.sandboxBurst.max; i++) await v.newSandbox();
    for (let i = 0; i < 10; i++) expect((await v.json('POST', '/api/sandboxes', {})).status).toBe(429);
    const key = new RateLimiter(db, SECRET).ipKey(net);
    const day = await db.rateLimit.findMany({ where: { bucket: LIMITS.sandboxDay.bucket, key } });
    expect(day.reduce((n, r) => n + r.count, 0)).toBe(LIMITS.sandboxBurst.max);
  });

  it('tries refused because the application is already locked compare no code: they are not counted against the network', async () => {
    const net = ip();
    const phone = new Visitor(net);
    await phone.login(await phone.newSandbox());
    for (let i = 0; i < 5; i++) await phone.req('POST', '/api/handoffs/lookup', { code: await wrongCode() }); // the 5th locks it
    for (let i = 0; i < 12; i++) {
      const r = await phone.json<{ error: string }>('POST', '/api/handoffs/lookup', { code: await wrongCode() });
      expect(r.status).toBe(429);
      expect(r.body.error).toBe('pair_locked'); // the application's lock, not the network limit
    }
    const key = new RateLimiter(db, SECRET).ipKey(net);
    const rows = await db.rateLimit.findMany({ where: { bucket: LIMITS.pairWrong.bucket, key } });
    expect(rows.reduce((n, r) => n + r.count, 0)).toBe(5);
  });

  it('right codes are not guesses: looking up a live code 25 times does not use up the network\'s wrong-code budget', async () => {
    const net = ip();
    const phone = new Visitor(net);
    await phone.login(await phone.newSandbox());
    const { code } = await cafeCode(new Visitor(ip()));
    for (let i = 0; i < 25; i++) expect((await phone.req('POST', '/api/handoffs/lookup', { code })).status).toBe(200);
    expect((await phone.req('POST', '/api/handoffs/lookup', { code: await wrongCode() })).status).toBe(404);
  });

  it('Final Submit: 20 new attempts per application per 10 minutes; a retry of a known attempt still gets its recorded answer; other applications are unaffected', async () => {
    const phone = new Visitor(ip());
    const applicationNo = await phone.newSandbox();
    await phone.login(applicationNo);
    const app = (await phone.json<ApplicationDto>('GET', '/api/application')).body;
    const snapshot: FormSnapshot = {
      fields: Object.fromEntries(Object.entries(app.fields).map(([k, v]) => [k, v.value])),
      docs: { photo: '', incomeCert: '', casteCert: '' },
    };
    const body = { hash: '0'.repeat(64), snapshot }; // a wrong fingerprint: rejected, and recorded
    const first = newIntent();
    for (let i = 0; i < LIMITS.submit.max; i++) {
      const r = await phone.json<SubmitResult>('POST', '/api/application/submit', body, { 'idempotency-key': i === 0 ? first : newIntent() });
      expect(r.status).toBe(422);
    }
    const over = await phone.json('POST', '/api/application/submit', body, { 'idempotency-key': newIntent() });
    expect429(over, /^Too many Final Submit attempts for this application\. Try again in \d+ min\.$/);

    const again = await phone.json<SubmitResult>('POST', '/api/application/submit', body, { 'idempotency-key': first });
    expect(again.status).toBe(422); // same key, same answer: never a 429
    expect(again.body.outcome).toBe('rejected');

    const sb = await db.sandbox.findUniqueOrThrow({ where: { applicationNo } });
    const audits = await db.auditLog.findMany({ where: { sandboxId: sb.id, action: { startsWith: 'Final Submit refused: more than' } } });
    expect(audits).toHaveLength(1);
    expect(await db.submitAttempt.count({ where: { application: { sandboxId: sb.id } } })).toBe(LIMITS.submit.max);

    await judgeTour(ip()); // another application submits normally
  });

  it('one shared Wi-Fi: 10 judges behind the same IP each do the whole tour at once, without a single 429', async () => {
    const shared = ip();
    const done = await Promise.all(Array.from({ length: 10 }, () => judgeTour(shared)));
    expect(new Set(done).size).toBe(10);
    expect(judgeStatuses.length).toBeGreaterThanOrEqual(150);
    expect(judgeStatuses.filter((s) => s === 429)).toEqual([]);
    expect(judgeStatuses.filter((s) => s >= 500)).toEqual([]);
  });

  it('a request from this machine with no forwarding header (tests, the load test) has no per-IP limit', async () => {
    for (let i = 0; i < LIMITS.sandboxBurst.max + 3; i++) {
      const r = await fetch(`${base}/api/sandboxes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(r.status).toBe(201);
    }
  });

  it('a spoofed CF-Connecting-IP from outside Cloudflare does not buy a fresh budget', async () => {
    const attacker = ip();
    for (let i = 0; i < LIMITS.pairCreate.max; i++) {
      const v = new Visitor(attacker);
      const r = await v.json('POST', '/api/cafe/handoffs', { cafeName: 'Spoof' }, { 'cf-connecting-ip': ip() });
      expect(r.status).toBe(201);
    }
    const v = new Visitor(attacker);
    expect429(await v.json('POST', '/api/cafe/handoffs', { cafeName: 'Spoof' }, { 'cf-connecting-ip': ip() }), /café pairing codes/);
  });

  it('through Cloudflare, each visitor is counted on their own address (CF-Connecting-IP from a Cloudflare edge)', async () => {
    const edge = '162.158.10.20'; // in 162.158.0.0/15
    const visitorA = ip();
    for (let i = 0; i < LIMITS.pairCreate.max; i++) {
      const r = await new Visitor(edge).json('POST', '/api/cafe/handoffs', { cafeName: 'Via CF' }, { 'cf-connecting-ip': visitorA });
      expect(r.status).toBe(201);
    }
    expect429(await new Visitor(edge).json('POST', '/api/cafe/handoffs', { cafeName: 'Via CF' }, { 'cf-connecting-ip': visitorA }), /café pairing codes/);
    // Another visitor behind the same edge is not affected.
    expect((await new Visitor(edge).json('POST', '/api/cafe/handoffs', { cafeName: 'Via CF' }, { 'cf-connecting-ip': ip() })).status).toBe(201);
  });
});

d('RateLimiter (the counter itself)', () => {
  it('daily cap: 100 per day even when spread over 10-minute windows; counts are atomic under parallel hits', async () => {
    const lim = new RateLimiter(db, SECRET);
    const key = `test:${randomInt(0, 1e9)}`;
    const results = await Promise.all(Array.from({ length: 101 }, () => lim.hit(LIMITS.sandboxDay, key, clock)));
    expect(results.filter((r) => r.ok)).toHaveLength(100);
    expect(results.filter((r) => r.firstBlock)).toHaveLength(1);
    const later = await lim.hit(LIMITS.sandboxDay, key, new Date(clock.getTime() + 2 * 60 * 60_000));
    expect(later.ok).toBe(false); // same UTC day
  });

  it('refund gives one back; prune drops windows older than 2 days', async () => {
    const lim = new RateLimiter(db, SECRET);
    const key = `test:${randomInt(0, 1e9)}`;
    let h = await lim.hit(LIMITS.submit, key, clock);
    for (let i = 1; i < LIMITS.submit.max; i++) h = await lim.hit(LIMITS.submit, key, clock);
    expect(h.ok).toBe(true);
    await lim.refund(LIMITS.submit, key, h.windowStart);
    expect((await lim.hit(LIMITS.submit, key, clock)).ok).toBe(true);
    expect((await lim.hit(LIMITS.submit, key, clock)).ok).toBe(false);
    const old = new Date(clock.getTime() - 3 * 86_400_000);
    await lim.hit(LIMITS.submit, key, old);
    expect(await lim.prune(clock)).toBeGreaterThanOrEqual(1);
    expect(await db.rateLimit.count({ where: { key, windowStart: { lt: new Date(clock.getTime() - 2 * 86_400_000) } } })).toBe(0);
  });
});
