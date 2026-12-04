// Login (brief 07). One browser is one device: logging in again keeps it, and
// the login it replaces ends at once, so the header never lists it twice. An
// OTP is used up by the login it creates, for everyone else; the browser that
// holds that login may present it again (its page failed after the server
// said yes) and gets the same login back.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DevicesResponse, MeResponse, OtpResponse } from '../../../shared/api.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter } from '../src/routes/api.ts';
import { OTP_COOLDOWN_MS, OTP_TTL_MS } from '../src/services/sandbox.ts';
import { NEVER_OPENED_AFTER_MS } from '../src/services/sync.ts';
import { SECRET, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;
let clock = new Date();
const tick = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  const webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  const api = createApiRouter({ db, sessionSecret: SECRET, secureCookies: false, demoMode: true, notify: () => {}, now: () => clock, dropDelayMs: 0 });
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

beforeEach(() => {
  clock = new Date();
});

/** One browser: its own cookie jar. */
class Browser {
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
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  }
  async otp(applicationNo: string): Promise<string> {
    const r = await this.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
    expect(r.status).toBe(200);
    return r.body.demoOtp!;
  }
  verify(applicationNo: string, otp: string, deviceLabel = 'Laptop') {
    return this.json<MeResponse & { error?: string; message?: string }>('POST', '/api/auth/verify', { applicationNo, otp, deviceLabel });
  }
  async login(applicationNo: string, deviceLabel = 'Laptop'): Promise<MeResponse> {
    const r = await this.verify(applicationNo, await this.otp(applicationNo), deviceLabel);
    expect(r.status).toBe(200);
    tick(1_000); // logins are listed in login order: never two in the same instant
    return r.body;
  }
  devices() {
    return this.json<DevicesResponse>('GET', '/api/devices');
  }
  heartbeat() {
    return this.json('POST', '/api/devices/heartbeat', { pending: 0, pendingSince: null, note: null, screen: null, screenAt: null, sentAt: clock.getTime() });
  }
}

async function newApplication(): Promise<string> {
  const r = await new Browser().json<{ applicationNo: string }>('POST', '/api/sandboxes', {});
  expect(r.status).toBe(201);
  return r.body.applicationNo;
}

const audits = async (applicationNo: string) => {
  const sb = await db.sandbox.findUniqueOrThrow({ where: { applicationNo } });
  return (await db.auditLog.findMany({ where: { sandboxId: sb.id }, orderBy: { at: 'asc' } })).map((a) => a.action);
};

d('login: an OTP is used up by the login it creates, except for the browser holding that login', () => {
  it('the same browser presenting the same OTP again gets the same login back (same device, same cookie); another browser gets "expired"', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const otp = await laptop.otp(no);
    const first = await laptop.verify(no, otp);
    expect(first.status).toBe(200);
    const cookie = laptop.cookie;

    // The page failed after the server said yes (brief 07: an IndexedDB
    // error). The student presses Log in again with the same code.
    tick(3_000);
    const again = await laptop.verify(no, otp);
    expect(again.status).toBe(200);
    expect(again.body.device.id).toBe(first.body.device.id);
    expect(laptop.cookie).toBe(cookie);
    expect((await laptop.json<MeResponse>('GET', '/api/me')).body.device.id).toBe(first.body.device.id);

    // Nobody else can use it: not a fresh browser, not one logged in to another application.
    const stranger = new Browser();
    const r = await stranger.verify(no, otp);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('otp_expired');
    const elsewhere = new Browser();
    await elsewhere.login(await newApplication());
    expect((await elsewhere.verify(no, otp)).status).toBe(400);

    // One device, one login.
    expect((await laptop.devices()).body.devices.map((x) => x.label)).toEqual(['Laptop']);
    expect(await db.session.count({ where: { deviceId: first.body.device.id } })).toBe(1);
  });

  it('the replay ends when the OTP would have expired; a wrong code is not a replay', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const otp = await laptop.otp(no);
    expect((await laptop.verify(no, otp)).status).toBe(200);
    const wrong = otp === '000000' ? '000001' : '000000';
    expect((await laptop.verify(no, wrong)).body.error).toBe('otp_expired');
    tick(OTP_TTL_MS + 1_000);
    const late = await laptop.verify(no, otp);
    expect(late.status).toBe(400);
    expect(late.body.error).toBe('otp_expired');
    // Still logged in, of course.
    expect((await laptop.json<MeResponse>('GET', '/api/me')).body?.applicationNo).toBe(no);
  });

  it('the replay window is the life of the OTP (from when it was sent), and a replay changes nothing about the device', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const otp = await laptop.otp(no);
    tick(OTP_TTL_MS - 2_000); // used just before it expires
    const first = await laptop.verify(no, otp, 'Laptop');
    expect(first.status).toBe(200);
    const same = await laptop.verify(no, otp, 'Phone');
    expect(same.status).toBe(200);
    expect(same.body.device).toEqual(first.body.device); // still "Laptop": a replay is the same login
    tick(3_000); // past the OTP's expiry, though the login is only 3 s old
    expect((await laptop.verify(no, otp)).body.error).toBe('otp_expired');
  });

  it('a wrong OTP, then a fresh one: logs in', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const otp = await laptop.otp(no);
    const wrong = otp === '000000' ? '000001' : '000000';
    const r = await laptop.verify(no, wrong);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('otp_wrong');
    tick(OTP_COOLDOWN_MS + 1_000);
    await laptop.login(no);
    expect((await laptop.devices()).body.devices).toHaveLength(1);
  });
});

d('login: one browser is one device', () => {
  it('logging in again with a fresh OTP (no logout) keeps the device; the old login ends at once', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const a = await laptop.login(no);
    const oldCookie = laptop.cookie;
    await laptop.heartbeat();
    tick(30_000);
    const b = await laptop.login(no, 'Desktop');
    expect(b.device.id).toBe(a.device.id);
    expect(laptop.cookie).not.toBe(oldCookie);

    const list = (await laptop.devices()).body.devices;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: a.device.id, label: 'Desktop', me: true });
    // The replaced login is over: its cookie no longer works.
    const old = new Browser();
    old.cookie = oldCookie;
    expect((await old.json('GET', '/api/me')).body).toBeNull();
    expect(await db.session.count({ where: { deviceId: a.device.id } })).toBe(1);
    expect(await audits(no)).toContain('Logged in again with demo OTP (same device)');
  });

  it('the scenario from the QA walk (two failed pages, a reload, a third login): one device', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    // Two logins whose page failed right after (nothing ever reported in) ...
    await laptop.login(no);
    tick(13_000);
    await laptop.login(no);
    tick(5_000);
    // ... a reload that opened the app (a heartbeat), then a third login.
    await laptop.heartbeat();
    tick(6_000);
    await laptop.login(no);
    await laptop.heartbeat();
    expect((await laptop.devices()).body.devices.map((x) => `${x.label}${x.me ? ' (this one)' : ''}`)).toEqual(['Laptop (this one)']);
  });

  it('another browser is another device, and each lists the other once', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const phone = new Browser();
    await laptop.login(no, 'Laptop');
    await laptop.heartbeat();
    await phone.login(no, 'Phone');
    await phone.heartbeat();
    await laptop.login(no, 'Laptop'); // again, no logout
    const seen = (await phone.devices()).body.devices.map((x) => x.label).sort();
    expect(seen).toEqual(['Laptop', 'Phone']);
  });

  it('a re-login on a device that had gone offline shows it present again, with nothing pending from before', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    const phone = new Browser();
    const a = await laptop.login(no, 'Laptop');
    await phone.login(no, 'Phone');
    await phone.heartbeat();
    // The laptop reported 2 waiting changes, then went silent.
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 2, pendingSince: clock.getTime(), note: null, screen: null, screenAt: null, sentAt: clock.getTime() });
    tick(60_000);
    await phone.heartbeat();
    const before = (await phone.devices()).body.devices.find((x) => x.id === a.device.id)!;
    expect(before.online).toBe(false);
    await laptop.login(no, 'Laptop');
    const after = (await phone.devices()).body.devices.find((x) => x.id === a.device.id)!;
    expect(after).toMatchObject({ online: true, pending: null });
  });

  it('logging in to another application ends this browser\'s login to the first one, unless it had unsent changes there', async () => {
    const a = await newApplication();
    const b = await newApplication();
    const laptop = new Browser();
    const phone = new Browser();
    await laptop.login(a, 'Laptop');
    await laptop.heartbeat();
    await phone.login(a, 'Phone');
    await phone.heartbeat();
    expect((await phone.devices()).body.devices.map((x) => x.label)).toEqual(['Laptop', 'Phone']);
    await laptop.login(b, 'Laptop');
    expect((await phone.devices()).body.devices.map((x) => x.label)).toEqual(['Phone']);
    expect(await audits(a)).toContain('Logged out (this browser logged in to another application)');

    // With changes it never sent, the first application keeps it listed (its devices warn about them).
    const c = await newApplication();
    const d2 = await newApplication();
    const tablet = new Browser();
    const phone2 = new Browser();
    await tablet.login(c, 'Tablet');
    await tablet.json('POST', '/api/devices/heartbeat', { pending: 3, pendingSince: clock.getTime(), note: null, screen: null, screenAt: null, sentAt: clock.getTime() });
    await phone2.login(c, 'Phone');
    await phone2.heartbeat();
    await tablet.login(d2, 'Tablet');
    expect((await phone2.devices()).body.devices.map((x) => x.label)).toEqual(['Tablet', 'Phone']);
  });

  it('logging out ends the login; the next login on that browser is listed once', async () => {
    const no = await newApplication();
    const laptop = new Browser();
    await laptop.login(no);
    await laptop.heartbeat();
    expect((await laptop.json('POST', '/api/auth/logout', {})).status).toBe(204);
    laptop.cookie = '';
    await laptop.login(no);
    expect((await laptop.devices()).body.devices).toHaveLength(1);
  });

  it('a login whose page never opened (no heartbeat, no socket) is left out after 2 minutes, and is back if it ever reports in', async () => {
    const no = await newApplication();
    const ghost = new Browser(); // e.g. a private window closed right after the login
    await ghost.login(no, 'Laptop');
    const phone = new Browser();
    await phone.login(no, 'Phone');
    await phone.heartbeat();
    expect((await phone.devices()).body.devices.map((x) => x.label)).toEqual(['Laptop', 'Phone']);
    tick(NEVER_OPENED_AFTER_MS + 1_000);
    await phone.heartbeat();
    expect((await phone.devices()).body.devices.map((x) => x.label)).toEqual(['Phone']);
    // A device always sees itself, and one that reports in is listed again.
    expect((await ghost.devices()).body.devices.map((x) => x.label)).toEqual(['Laptop', 'Phone']);
    await ghost.heartbeat();
    expect((await phone.devices()).body.devices.map((x) => x.label)).toEqual(['Laptop', 'Phone']);
  });
});
