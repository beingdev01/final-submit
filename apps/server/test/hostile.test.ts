// Hostile input against every endpoint: malformed and oversized bodies, wrong
// types, NUL bytes, bad formats, unknown fields, wrong file types, malformed
// URLs, dotfile probes. Each must get a clean 4xx JSON answer: never a 500,
// never a stack trace or an internal message, never a file it should not serve.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { ApplicationDto, CafeCreateResponse, OtpResponse, SaveEditsResponse, SubmitResult } from '../../../shared/api.ts';
import { FIELDS, canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter } from '../src/routes/api.ts';
import { sha256Hex } from '../src/services/submit.ts';
import { FILL, PHOTO_PNG, SECRET, testDb } from './helpers.ts';

const maybeDb = testDb();
const d = maybeDb ? describe : describe.skip;
let db: PrismaClient;
let server: Server;
let base: string;
let errors: MockInstance<typeof console.error>;
const CANARY = 'canary-secret-7f3a9c';

beforeAll(async () => {
  if (!maybeDb) return;
  db = maybeDb;
  // A build folder with secrets planted next to and above it: none may be served.
  const root = mkdtempSync(path.join(tmpdir(), 'fs-hostile-'));
  writeFileSync(path.join(root, '.env'), `SESSION_SECRET=${CANARY}\n`);
  const webDir = path.join(root, 'web');
  mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  mkdirSync(path.join(webDir, '.git'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>t</title>');
  writeFileSync(path.join(webDir, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(path.join(webDir, '.env'), `SESSION_SECRET=${CANARY}\n`);
  writeFileSync(path.join(webDir, '.env.pg'), `POSTGRES_PASSWORD=${CANARY}\n`);
  writeFileSync(path.join(webDir, '.git', 'config'), `[remote] ${CANARY}\n`);
  const api = createApiRouter({ db, sessionSecret: SECRET, secureCookies: false, demoMode: true, notify: () => {}, dropDelayMs: 0 });
  server = createServer(createApp({ sha: 't', bootedAt: new Date(), checkDb: async () => {}, webDir, api }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
  errors = vi.spyOn(console, 'error');
});

afterAll(async () => {
  errors?.mockRestore();
  server?.close();
  await maybeDb?.$disconnect();
});

interface Answer {
  status: number;
  text: string;
  body: { error?: string; message?: string } | null;
}

async function send(method: string, url: string, opts: { body?: string | Uint8Array; type?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(opts.type ? { 'content-type': opts.type } : {}), ...(opts.headers ?? {}) },
    body: opts.body,
  });
  const text = await res.text();
  let body: Answer['body'] = null;
  try {
    body = JSON.parse(text) as Answer['body'];
  } catch {
    /* not JSON */
  }
  return { status: res.status, text, body };
}

/** Stack frames, file paths, ORM or driver text: none may reach a client. */
const INTERNALS = /\n\s+at |at [\w.<>]+ \(|node_modules|\/home\/|apps\/server|prisma|Invalid `|SyntaxError|TypeError|RangeError|ECONN|stack/i;

function clean(a: Answer, where: string): void {
  expect(a.status, `${where} -> ${a.status} ${a.text.slice(0, 200)}`).toBeLessThan(500);
  expect(a.text, where).not.toMatch(INTERNALS);
  expect(a.text, where).not.toContain(CANARY);
}

function cleanJson(a: Answer, where: string): void {
  clean(a, where);
  // A Final Submit verdict (409 already submitted, 422 rejected) is an answer, not an error.
  if (a.status >= 400 && !(a.body && typeof (a.body as { outcome?: unknown }).outcome === 'string')) {
    expect(typeof a.body?.error, `${where}: JSON error code`).toBe('string');
    expect(typeof a.body?.message, `${where}: JSON message`).toBe('string');
  }
}

let cookie = '';
let cafeToken = '';
let app: ApplicationDto;

async function session(): Promise<void> {
  const created = await send('POST', '/api/sandboxes', { body: '{}', type: 'application/json' });
  const applicationNo = (created.body as unknown as { applicationNo: string }).applicationNo;
  const otp = (await send('POST', '/api/auth/otp', { body: JSON.stringify({ applicationNo }), type: 'application/json' })).body as unknown as OtpResponse;
  const res = await fetch(`${base}/api/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ applicationNo, otp: otp.demoOtp, deviceLabel: 'Laptop' }),
  });
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  app = (await (await fetch(`${base}/api/application`, { headers: { cookie } })).json()) as ApplicationDto;
  const cafe = (await send('POST', '/api/cafe/handoffs', { body: JSON.stringify({ cafeName: 'Hostile Café' }), type: 'application/json' })).body as unknown as CafeCreateResponse;
  cafeToken = cafe.token;
}

const asStudent = () => ({ cookie });
const asCafe = () => ({ authorization: `Bearer ${cafeToken}` });
const json = (v: unknown) => JSON.stringify(v);

/** Every JSON endpoint, with a body that would be valid. */
function endpoints(): { method: string; url: string; good: Record<string, unknown>; headers: () => Record<string, string> }[] {
  const id = randomUUID();
  return [
    { method: 'POST', url: '/api/sandboxes', good: {}, headers: () => ({}) },
    { method: 'POST', url: '/api/auth/otp', good: { applicationNo: app.applicationNo }, headers: () => ({}) },
    { method: 'POST', url: '/api/auth/verify', good: { applicationNo: app.applicationNo, otp: '123456', deviceLabel: 'Phone' }, headers: () => ({}) },
    { method: 'PUT', url: '/api/application/step', good: { step: 2 }, headers: asStudent },
    {
      method: 'POST',
      url: '/api/application/edits',
      good: { epoch: app.epoch, sentAt: Date.now(), edits: [{ id: randomUUID(), field: 'district', value: 'Sitapur', baseVersion: 1, madeAt: Date.now(), offline: false }] },
      headers: asStudent,
    },
    { method: 'PATCH', url: '/api/application/fields', good: { edits: [{ field: 'district', value: 'Sitapur', baseVersion: 1 }] }, headers: asStudent },
    { method: 'POST', url: `/api/application/conflicts/${id}/resolve`, good: { keep: 'held', currentVersion: 1 }, headers: asStudent },
    { method: 'POST', url: '/api/devices/heartbeat', good: { pending: 1, pendingSince: Date.now(), note: 'photo', screen: { step: 4, focus: 'ifsc', caret: 2, preview: null, panel: null }, screenAt: Date.now(), sentAt: Date.now() }, headers: asStudent },
    { method: 'POST', url: '/api/application/submit', good: { hash: '0'.repeat(64), snapshot: { fields: {}, docs: {} } }, headers: () => ({ ...asStudent(), 'idempotency-key': randomUUID() }) },
    { method: 'PUT', url: '/api/demo/drops', good: { dropNextReply: false, loseNextRequest: false }, headers: asStudent },
    { method: 'PUT', url: '/api/application/photo/crop', good: { workingSha256: '0'.repeat(64), crop: { x: 0, y: 0, w: 10, h: 10, zoom: 1 }, readout: null }, headers: asStudent },
    { method: 'POST', url: '/api/cafe/handoffs', good: { cafeName: 'Café' }, headers: () => ({}) },
    { method: 'POST', url: '/api/cafe/print', good: {}, headers: asCafe },
    { method: 'POST', url: '/api/cafe/end', good: { printed: false }, headers: () => ({ authorization: 'Bearer nope' }) },
    { method: 'POST', url: '/api/handoffs/lookup', good: { code: '123456' }, headers: asStudent },
    { method: 'POST', url: `/api/handoffs/${id}/approve`, good: { code: '123456' }, headers: asStudent },
    { method: 'POST', url: `/api/handoffs/${id}/decline`, good: { code: '123456' }, headers: asStudent },
    { method: 'POST', url: `/api/handoffs/${id}/revoke`, good: {}, headers: asStudent },
  ];
}

/** Values that are the wrong type, empty, huge, or carry NUL / control bytes. */
const POISON: unknown[] = [null, 0, -1, 1e308, true, [], {}, '', '\u0000', 'a\u0000b', '\u001b[31m', 'x'.repeat(20_000), ['a'], { $gt: '' }, '<script>alert(1)</script>', "'; DROP TABLE \"Sandbox\"; --"];

d('hostile input: clean 4xx answers, never a 500 or an internal detail', () => {
  it('every JSON endpoint survives malformed bodies, wrong types and NUL bytes in every slot', async () => {
    await session();
    const raw = ['{', '{"a":', '[]', 'null', '"s"', '123', '{"__proto__":{"x":1}}', '['.repeat(20_000) + ']'.repeat(20_000), '\u0000', 'not json at all'];
    let calls = 0;
    for (const ep of endpoints()) {
      for (const body of raw) {
        cleanJson(await send(ep.method, ep.url, { body, type: 'application/json', headers: ep.headers() }), `${ep.method} ${ep.url} raw ${body.slice(0, 12)}`);
        calls += 1;
      }
      // Each top-level key, and each key of a nested object or first array item, poisoned in turn.
      const slots: [string, (v: unknown) => unknown][] = [];
      for (const k of Object.keys(ep.good)) {
        slots.push([k, (v) => ({ ...ep.good, [k]: v })]);
        const inner = ep.good[k];
        const obj = Array.isArray(inner) ? inner[0] : inner;
        if (obj && typeof obj === 'object') {
          for (const ik of Object.keys(obj)) {
            const put = (v: unknown) => {
              const o = { ...(obj as Record<string, unknown>), [ik]: v };
              return { ...ep.good, [k]: Array.isArray(inner) ? [o] : o };
            };
            slots.push([`${k}.${ik}`, put]);
          }
        }
      }
      for (const [slot, put] of slots) {
        for (const v of POISON) {
          const h = ep.headers();
          if (ep.url.endsWith('/submit')) h['idempotency-key'] = randomUUID();
          cleanJson(await send(ep.method, ep.url, { body: json(put(v)), type: 'application/json', headers: h }), `${ep.method} ${ep.url} ${slot}=${String(json(v)).slice(0, 20)}`);
          calls += 1;
        }
      }
    }
    expect(calls).toBeGreaterThan(900);
    expect(errors).not.toHaveBeenCalled();
    // And the server still works normally afterwards.
    expect((await fetch(`${base}/api/application`, { headers: { cookie } })).status).toBe(200);
  }, 120_000);

  it('oversized bodies: 413 with a plain message (JSON, the edit log, and uploads)', async () => {
    const big = json({ applicationNo: 'x'.repeat(70 * 1024) });
    const a = await send('POST', '/api/auth/otp', { body: big, type: 'application/json' });
    cleanJson(a, 'otp 70 KB');
    expect(a.status).toBe(413);
    expect(a.body).toEqual({ error: 'too_large', message: 'The request is too large.' });

    const edits = await send('POST', '/api/application/edits', { body: json({ epoch: 0, edits: [{ value: 'x'.repeat(600 * 1024) }] }), type: 'application/json', headers: asStudent() });
    expect(edits.status).toBe(413);

    const file = new Uint8Array(500 * 1024);
    file.set(PHOTO_PNG);
    const up = await send('PUT', '/api/application/documents/incomeCert', { body: file, type: 'image/png', headers: asStudent() });
    expect(up.status).toBe(413);
    expect(up.body).toEqual({ error: 'too_large', message: 'The file is too large: at most 400 KB.' });

    const photo = new Uint8Array(25 * 1024);
    photo.set(PHOTO_PNG);
    const ph = await send('PUT', '/api/application/documents/photo', { body: photo, type: 'image/png', headers: asStudent() });
    expect(ph.status).toBe(413);
    expect(ph.body?.message).toBe('This document can be at most 20 KB.');
  });

  it('malformed JSON: 400 bad_json', async () => {
    const a = await send('POST', '/api/handoffs/lookup', { body: '{"code": 12', type: 'application/json', headers: asStudent() });
    expect(a.status).toBe(400);
    expect(a.body).toEqual({ error: 'bad_json', message: 'The request body is not valid JSON.' });
  });

  it('bad Aadhaar format: letters, 13 digits or a control byte are refused and never stored; a half-typed number is kept as a draft; Final Submit names the field', async () => {
    const post = async (value: string) => {
      const r = await send('POST', '/api/application/edits', {
        body: json({ epoch: app.epoch, edits: [{ id: randomUUID(), field: 'aadhaar', value, baseVersion: 0, madeAt: Date.now(), offline: false }] }),
        type: 'application/json',
        headers: asStudent(),
      });
      expect(r.status).toBe(200);
      return (r.body as unknown as SaveEditsResponse).results[0]!.outcome;
    };
    // The fuzz above armed the demo drop switches (true is one of its values).
    await send('PUT', '/api/demo/drops', { body: json({ dropNextReply: false, loseNextRequest: false }), type: 'application/json', headers: asStudent() });
    const fresh = (await (await fetch(`${base}/api/application`, { headers: { cookie } })).json()) as ApplicationDto;
    const stored = fresh.fields.aadhaar!.value;
    expect(await post('14927365731a')).toBe('invalid');
    expect(await post('1492736573160')).toBe('invalid');
    expect(await post('1492\u0000')).toBe('invalid');
    expect(await post('ABCD')).toBe('invalid');
    const after = (await (await fetch(`${base}/api/application`, { headers: { cookie } })).json()) as ApplicationDto;
    expect(after.fields.aadhaar!.value).toBe(stored);

    // The older save route answers 400 for the same values.
    const patch = await send('PATCH', '/api/application/fields', { body: json({ edits: [{ field: 'aadhaar', value: '1492x', baseVersion: 0 }] }), type: 'application/json', headers: asStudent() });
    expect(patch.status).toBe(400);
    expect(patch.body?.error).toBe('invalid_edit');

    // Half typed is a legal draft, and Final Submit is what refuses it, by name.
    expect(await post('1492')).toBe('applied');
    for (const [field, value] of Object.entries(FILL)) {
      await send('PATCH', '/api/application/fields', { body: json({ edits: [{ field, value, baseVersion: 1 }] }), type: 'application/json', headers: asStudent() });
    }
    await send('PUT', '/api/application/documents/photo', { body: PHOTO_PNG, type: 'image/png', headers: asStudent() });
    const now = (await (await fetch(`${base}/api/application`, { headers: { cookie } })).json()) as ApplicationDto;
    const snapshot: FormSnapshot = {
      fields: Object.fromEntries(FIELDS.map((f) => [f.id, now.fields[f.id]?.value ?? ''])),
      docs: { photo: now.documents.photo?.sha256 ?? '', incomeCert: now.documents.incomeCert?.sha256 ?? '', casteCert: now.documents.casteCert?.sha256 ?? '' },
    };
    const sub = await send('POST', '/api/application/submit', {
      body: json({ hash: sha256Hex(canonicalSnapshot(snapshot)), snapshot }),
      type: 'application/json',
      headers: { ...asStudent(), 'idempotency-key': randomUUID() },
    });
    expect(sub.status).toBe(422);
    expect((sub.body as unknown as SubmitResult & { reason: string }).reason).toBe('Aadhaar number (demo): Enter 12 digits.');
  });

  it('every field kind is checked on the server, not only in the browser', async () => {
    const cases: [string, string, 'invalid' | 'applied'][] = [
      ['pincode', '22602a', 'invalid'],
      ['pincode', '2260241', 'invalid'],
      ['accountNo', '30210004821x', 'invalid'],
      ['accountNo', '1'.repeat(19), 'invalid'],
      ['ifsc', 'DEMO-0004821', 'invalid'],
      ['ifsc', 'demo00048', 'applied'], // upper-cased on save; a prefix of a valid IFSC
      ['annualIncome', '1,80,000', 'applied'], // commas are normalised away
      ['annualIncome', '₹180000', 'invalid'],
      ['lastExamPercent', '78.45', 'applied'],
      ['lastExamPercent', '78.456', 'invalid'],
      ['dob', '14/03/2006', 'invalid'],
      ['dob', '2006-03-14', 'applied'],
      ['gender', 'Robot', 'invalid'],
      ['yearOfStudy', '9', 'invalid'],
      ['fullName', 'R'.repeat(81), 'invalid'],
      ['fullName', 'Rohit\tVerma', 'invalid'],
      ['address', 'Line 1\nLine 2', 'applied'],
      ['address', 'Line 1\u0007', 'invalid'],
      ['mobile', '9000000002', 'invalid'], // read-only
      ['pan', 'ABCDE1234F', 'invalid'], // unknown field
      ['__proto__', 'x', 'invalid'],
    ];
    const edits = cases.map(([field, value]) => ({ id: randomUUID(), field, value, baseVersion: 0, madeAt: Date.now(), offline: false }));
    const r = await send('POST', '/api/application/edits', { body: json({ epoch: app.epoch, edits }), type: 'application/json', headers: asStudent() });
    expect(r.status).toBe(200);
    const got = (r.body as unknown as SaveEditsResponse).results.map((x, i) => [cases[i]![0], cases[i]![1], ['applied', 'conflict', 'same'].includes(x.outcome) ? 'applied' : x.outcome]);
    expect(got).toEqual(cases);
  });

  it('unknown fields in a Final Submit snapshot are refused, not ignored', async () => {
    const snapshot = { fields: { ...Object.fromEntries(FIELDS.map((f) => [f.id, ''])), pan: 'ABCDE1234F' }, docs: { photo: '', incomeCert: '', casteCert: '' } };
    const r = await send('POST', '/api/application/submit', {
      body: json({ hash: '0'.repeat(64), snapshot }),
      type: 'application/json',
      headers: { ...asStudent(), 'idempotency-key': randomUUID() },
    });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: 'bad_request', message: 'Unknown field "pan".' });
    const doc = await send('POST', '/api/application/submit', {
      body: json({ hash: '0'.repeat(64), snapshot: { fields: {}, docs: { passport: '' } } }),
      type: 'application/json',
      headers: { ...asStudent(), 'idempotency-key': randomUUID() },
    });
    expect(doc.body).toEqual({ error: 'bad_request', message: 'Unknown document "passport".' });
  });

  it('wrong file types: refused by the declared type AND by the bytes (a PDF, SVG, GIF or HTML called a PNG)', async () => {
    const put = (body: Uint8Array | string, type: string, kind = 'incomeCert') =>
      send('PUT', `/api/application/documents/${kind}`, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, type, headers: asStudent() });
    for (const type of ['application/pdf', 'image/svg+xml', 'image/gif', 'text/html', 'application/octet-stream', 'multipart/form-data; boundary=x']) {
      const a = await put('%PDF-1.4', type);
      cleanJson(a, type);
      expect(a.status, type).toBe(415);
    }
    for (const bytes of ['%PDF-1.4\n%âãÏÓ', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'GIF89a\u0001\u0000', '<!doctype html><script>alert(1)</script>']) {
      const a = await put(bytes, 'image/png');
      expect(a.status).toBe(415);
      expect(a.body).toEqual({ error: 'not_an_image', message: 'Upload a JPEG, PNG or WebP image.' });
    }
    const empty = await put(new Uint8Array(0), 'image/png');
    expect(empty.status).toBe(400);
    const unknown = await put(PHOTO_PNG, 'image/png', 'passport');
    expect(unknown.status).toBe(404);
    const working = await send('PUT', '/api/application/photo/working?w=abc&h=-1', { body: PHOTO_PNG, type: 'image/png', headers: asStudent() });
    expect(working.status).toBe(400);
    const workingPdf = await send('PUT', '/api/application/photo/working?w=100&h=100', { body: new TextEncoder().encode('%PDF-1.4'), type: 'image/jpeg', headers: asStudent() });
    expect(workingPdf.status).toBe(415);
  });

  it('malformed URLs, ids and methods: clean 4xx', async () => {
    const probes: [string, string][] = [
      ['GET', '/api/application/attempts/%E0%A4%A'],
      ['GET', '/api/application/attempts/not-a-uuid'],
      ['GET', '/api/application/attempts/%00'],
      ['POST', '/api/application/conflicts/%00/resolve'],
      ['POST', '/api/application/conflicts/x/resolve'],
      ['POST', '/api/handoffs/%E0%A4%A/approve'],
      ['GET', '/api/application/documents/%00'],
      ['DELETE', '/api/application'],
      ['GET', '/%E0%A4%A'],
      ['GET', '/assets/%E0%A4%A.js'],
      ['GET', '/api/nope'],
    ];
    for (const [method, url] of probes) {
      const a = await send(method, url, method === 'GET' ? { headers: asStudent() } : { body: '{}', type: 'application/json', headers: asStudent() });
      clean(a, `${method} ${url}`);
      expect(a.status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    expect(errors).not.toHaveBeenCalled();
  });

  it('.env, .git and source files are never served (404), whatever the spelling', async () => {
    const paths = [
      '/.env',
      '/.env.pg',
      '/.git/config',
      '/.git/HEAD',
      '/%2e%2e/.env',
      '/..%2f.env',
      '/assets/../.env',
      '/assets/%2e%2e/.env',
      '/assets/%2e%2e/%2e%2e/.env',
      '/assets/..%2f..%2f.env',
      '/%2e%2e%2f%2e%2e%2f.env',
      '/.%65nv',
      '/package.json',
      '/apps/server/src/index.ts',
      '/prisma/schema.prisma',
      '/build-info.json',
      '/node_modules/.package-lock.json',
    ];
    for (const p of paths) {
      const a = await send('GET', p);
      clean(a, p);
      expect([400, 404], `${p} -> ${a.status}`).toContain(a.status);
    }
    // The real app pages still work.
    expect((await send('GET', '/apply/3')).status).toBe(200);
    expect((await send('GET', '/assets/app-abc.js')).status).toBe(200);
  });
});
