// M2b sync: the edit log (replays are harmless), conflicts (held, shown with
// both values, resolved with the loser logged), device presence, the
// unsynced report and the resume offer. Real Postgres, real HTTP, real socket.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApplicationChanged,
  ApplicationDto,
  DevicesResponse,
  EditOp,
  OtpResponse,
  ResolveConflictResponse,
  SaveEditsResponse,
  ServerRecord,
  SubmitResult,
} from '../../../shared/api.ts';
import { canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { createApp } from '../src/app.ts';
import { createApiRouter, type Notify } from '../src/routes/api.ts';
import { attachSocket } from '../src/socket.ts';
import { sha256Hex } from '../src/services/submit.ts';
import { SILENT_AFTER_MS, deviceConnected, deviceGone, isOnline } from '../src/services/sync.ts';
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
  const api = createApiRouter({ db, sessionSecret: SECRET, secureCookies: false, demoMode: true, notify: (...a) => notify(...a), dropDelayMs: 0 });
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

class Device {
  cookie = '';
  applicationNo = '';
  async json<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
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
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }
  async app(): Promise<ApplicationDto> {
    return (await this.json<ApplicationDto>('GET', '/api/application')).body;
  }
  /** Send edits as the app does: one batch, ids made here. */
  async send(edits: Partial<EditOp>[], epoch = 0) {
    const ops = edits.map((e) => ({ id: randomUUID(), madeAt: Date.now(), offline: false, baseVersion: 0, value: '', field: '', ...e }));
    return this.json<SaveEditsResponse>('POST', '/api/application/edits', { epoch, edits: ops });
  }
  socket(): Promise<Socket> {
    const s = ioClient(base, { transports: ['polling'], extraHeaders: { cookie: this.cookie }, reconnection: false });
    return new Promise((resolve, reject) => {
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
  }
}

async function login(label: string, applicationNo?: string): Promise<Device> {
  const dev = new Device();
  if (!applicationNo) applicationNo = (await dev.json<{ applicationNo: string }>('POST', '/api/sandboxes', {})).body.applicationNo;
  dev.applicationNo = applicationNo;
  const otp = await dev.json<OtpResponse>('POST', '/api/auth/otp', { applicationNo });
  const v = await dev.json('POST', '/api/auth/verify', { applicationNo, otp: otp.body.demoOtp, deviceLabel: label });
  expect(v.status).toBe(200);
  return dev;
}

/** Laptop and Tablet on one application. */
async function twoDevices() {
  const laptop = await login('Laptop');
  const tablet = await login('Tablet', laptop.applicationNo);
  const app = await laptop.app();
  const appRow = await db.sandbox.findUniqueOrThrow({ where: { applicationNo: laptop.applicationNo }, include: { application: true } });
  return { laptop, tablet, app, applicationId: appRow.application!.id, sandboxId: appRow.id };
}

const v = (app: ApplicationDto, f: string) => app.fields[f]!.version;

d('edit log: a replayed edit is applied once', () => {
  it('the same edit id sent twice (lost reply, retry) gives one Edit row and one version bump', async () => {
    const { laptop, app, applicationId } = await twoDevices();
    const op = { id: randomUUID(), field: 'ifsc', value: 'DEMO0004821', baseVersion: v(app, 'ifsc'), madeAt: Date.now(), offline: false };
    const first = await laptop.json<SaveEditsResponse>('POST', '/api/application/edits', { epoch: 0, edits: [op] });
    expect(first.status).toBe(200);
    expect(first.body.results[0]).toMatchObject({ outcome: 'applied', replay: false, version: v(app, 'ifsc') + 1 });
    const again = await laptop.json<SaveEditsResponse>('POST', '/api/application/edits', { epoch: 0, edits: [op] });
    expect(again.body.results[0]).toMatchObject({ outcome: 'applied', replay: true, version: v(app, 'ifsc') + 1 });
    // Twice inside one batch, too.
    const twice = await laptop.json<SaveEditsResponse>('POST', '/api/application/edits', { epoch: 0, edits: [op, op] });
    expect(twice.body.results.map((r) => r.replay)).toEqual([true, true]);

    expect(await db.edit.count({ where: { id: op.id } })).toBe(1);
    const fv = await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId, field: 'ifsc' } } });
    expect(fv).toMatchObject({ value: 'DEMO0004821', version: v(app, 'ifsc') + 1 });
  });

  it('an edit id from another application is not applied here', async () => {
    const a = await twoDevices();
    const b = await login('Phone');
    const op = { id: randomUUID(), field: 'district', value: 'Lucknow', baseVersion: 1, madeAt: Date.now(), offline: false };
    await a.laptop.json('POST', '/api/application/edits', { epoch: 0, edits: [op] });
    const r = await b.json<SaveEditsResponse>('POST', '/api/application/edits', { epoch: 0, edits: [op] });
    expect(r.body.results[0]).toMatchObject({ outcome: 'invalid', replay: true });
  });

  it('bad edits inside a batch are "invalid" without blocking the rest; a malformed batch is a 400', async () => {
    const { laptop, app } = await twoDevices();
    const r = await laptop.send([
      { field: 'noSuchField', value: 'x' },
      { field: 'mobile', value: '9999999999' },
      { field: 'district', value: 'x'.repeat(501) },
      { field: 'district', value: 'Lucknow', baseVersion: v(app, 'district') },
    ]);
    expect(r.body.results.map((x) => x.outcome)).toEqual(['invalid', 'invalid', 'invalid', 'applied']);
    // A malformed op (a client bug, a corrupted outbox) is refused on its own;
    // the valid edit next to it still goes in.
    const mixed = await laptop.json<SaveEditsResponse>('POST', '/api/application/edits', {
      epoch: 0,
      edits: [{ field: 'x' }, { id: randomUUID(), field: 'pincode', value: '226024', baseVersion: v(app, 'pincode'), madeAt: Date.now(), offline: false }],
    });
    expect(mixed.status).toBe(200);
    expect(mixed.body.results.map((x) => x.outcome)).toEqual(['invalid', 'applied']);
    // Only a malformed body is a 400.
    expect((await laptop.json('POST', '/api/application/edits', { epoch: 0, edits: [] })).status).toBe(400);
    expect((await laptop.json('POST', '/api/application/edits', { edits: [{}] })).status).toBe(400);
  });

  it('the old PATCH save (tabs on the M2 build during a deploy) keeps its contract: a refused edit is a 400', async () => {
    const { laptop, app } = await twoDevices();
    const ok = await laptop.json<{ fields: Record<string, { value: string }> }>('PATCH', '/api/application/fields', { edits: [{ field: 'district', value: 'Lucknow', baseVersion: v(app, 'district') }] });
    expect(ok.status).toBe(200);
    expect(ok.body.fields.district!.value).toBe('Lucknow');
    const bad = await laptop.json<{ error: string }>('PATCH', '/api/application/fields', { edits: [{ field: 'mobile', value: '9999999999', baseVersion: 1 }] });
    expect(bad.status).toBe(400);
  });

  it('the edits route has its own body limit, whatever the path spelling (trailing slash, case)', async () => {
    const { laptop, app } = await twoDevices();
    const ops = Array.from({ length: 300 }, () => ({ id: randomUUID(), field: 'address', value: 'x'.repeat(400), baseVersion: v(app, 'address'), madeAt: Date.now(), offline: false }));
    for (const url of ['/api/application/edits/', '/api/Application/Edits']) {
      const r = await laptop.json('POST', url, { epoch: 0, edits: ops.map((o) => ({ ...o, id: randomUUID() })) });
      expect(r.status).toBe(200);
    }
  });

  it('takes a full 500-edit outbox in one request (over the 64 KB default body limit), refuses 501', async () => {
    const { laptop, app } = await twoDevices();
    // 500 × ~190 bytes is about 95 KB: over the default limit. Values stay within each field's own maximum.
    const ops = Array.from({ length: 500 }, (_, i) => ({ field: i % 2 ? 'institution' : 'address', value: `${i} `.padEnd(120, 'x'), baseVersion: v(app, 'district') }));
    const ok = await laptop.send(ops);
    expect(ok.status).toBe(200);
    expect(ok.body.results).toHaveLength(500);
    expect(ok.body.results.every((x) => x.outcome === 'applied')).toBe(true);
    expect((await laptop.send([...ops, ops[0]!])).status).toBe(400);
  });

  it('edits from an earlier demo take are refused (409 stale_epoch)', async () => {
    const { laptop, app } = await twoDevices();
    expect((await laptop.json('POST', '/api/demo/reset', {})).status).toBe(200);
    const r = await laptop.send([{ field: 'district', value: 'Old take', baseVersion: v(app, 'district') }], 0);
    expect(r.status).toBe(409);
    expect((r.body as unknown as { error: string }).error).toBe('stale_epoch');
  });
});

d('conflicts', () => {
  /** The demo scene: Tablet (online) changes IFSC; Laptop, offline since
   * before that, changed IFSC differently plus 4 other fields, then reconnects. */
  async function scene() {
    const s = await twoDevices();
    const base = s.app;
    const tabletSock = await s.tablet.socket();
    const pushed = new Promise<ApplicationChanged>((resolve) => tabletSock.on('application:changed', (p: ApplicationChanged) => p.conflicts.length > 0 && resolve(p)));
    const t = await s.tablet.send([{ field: 'ifsc', value: 'DEMO0004812', baseVersion: v(base, 'ifsc') }]);
    expect(t.body.results[0]!.outcome).toBe('applied');
    const madeAt = Date.now() - 14 * 60_000;
    const l = await s.laptop.send(
      [
        { field: 'ifsc', value: 'DEMO0004821', baseVersion: v(base, 'ifsc'), madeAt, offline: true },
        { field: 'district', value: 'Lucknow', baseVersion: v(base, 'district'), madeAt, offline: true },
        { field: 'address', value: 'House 12, Gandhi Nagar', baseVersion: v(base, 'address'), madeAt, offline: true },
        { field: 'lastExamPercent', value: '78.4', baseVersion: v(base, 'lastExamPercent'), madeAt, offline: true },
        { field: 'annualIncome', value: '180000', baseVersion: v(base, 'annualIncome'), madeAt, offline: true },
      ],
      0,
    );
    return { ...s, base, tabletSock, pushed, l };
  }

  it('an edit on an old version with a different value is held: the prompt data names both values, devices and times; 4 others merged', async () => {
    const { laptop, tablet, applicationId, l, pushed, tabletSock } = await scene();
    expect(l.status).toBe(200);
    expect(l.body.results.map((r) => r.outcome)).toEqual(['conflict', 'applied', 'applied', 'applied', 'applied']);
    expect(l.body.conflicts).toHaveLength(1);
    const c = l.body.conflicts[0]!;
    expect(c).toMatchObject({
      field: 'ifsc',
      held: { value: 'DEMO0004821', deviceLabel: 'Laptop', offline: true },
      current: { value: 'DEMO0004812', deviceLabel: 'Tablet', offline: false },
      mergedOthers: 4,
    });
    expect(c.held.at.time).toMatch(/^\d{2}:\d{2}:\d{2} IST$/);
    // The form keeps the server's value until someone chooses.
    expect((await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId, field: 'ifsc' } } })).value).toBe('DEMO0004812');
    expect((await tablet.app()).fields.district!.value).toBe('Lucknow');
    // Every device sees the same conflict: pushed to the tablet, and in its GET.
    const p = await pushed;
    tabletSock.close();
    expect(p.conflicts[0]!.id).toBe(c.id);
    expect(p.by).toBe('Laptop');
    expect(Object.keys(p.fields).sort()).toEqual(['address', 'annualIncome', 'district', 'lastExamPercent']);
    expect((await tablet.app()).conflicts.map((x) => x.id)).toEqual([c.id]);
    expect((await laptop.app()).conflicts).toHaveLength(1);
  });

  it('same value on both devices: no conflict, nothing to choose', async () => {
    const { laptop, tablet, app } = await twoDevices();
    await tablet.send([{ field: 'ifsc', value: 'DEMO0004821', baseVersion: v(app, 'ifsc') }]);
    const r = await laptop.send([{ field: 'ifsc', value: 'demo0004821 ', baseVersion: v(app, 'ifsc'), offline: true }]);
    expect(r.body.results[0]).toMatchObject({ outcome: 'same', version: v(app, 'ifsc') + 1 });
    expect(r.body.conflicts).toEqual([]);
  });

  it('a device that did not hear its own save is not in conflict with itself', async () => {
    const { laptop, app } = await twoDevices();
    await laptop.send([{ field: 'ifsc', value: 'DEMO0004821', baseVersion: v(app, 'ifsc') }]);
    const r = await laptop.send([{ field: 'ifsc', value: 'DEMO0004899', baseVersion: v(app, 'ifsc') }]);
    expect(r.body.results[0]!.outcome).toBe('applied');
  });

  it('keeping the held value writes it; the losing value is logged, not dropped; a second choice is refused', async () => {
    const { laptop, tablet, l, applicationId } = await scene();
    const c = l.body.conflicts[0]!;
    const tabletSock = await tablet.socket();
    const pushed = new Promise<ApplicationChanged>((resolve) => tabletSock.on('application:changed', resolve));
    const r = await laptop.json<ResolveConflictResponse>('POST', `/api/application/conflicts/${c.id}/resolve`, { keep: 'held', currentVersion: c.current.version });
    expect(r.status).toBe(200);
    expect(r.body.conflicts).toEqual([]);
    expect(r.body.fields.ifsc).toEqual({ value: 'DEMO0004821', version: c.current.version + 1 });
    expect(r.body.message).toMatch(/^Kept DEMO0004821 \(Laptop, offline, \d{2}:\d{2} IST\)\. Not used, kept in the log: DEMO0004812 \(Tablet, \d{2}:\d{2} IST\)\.$/);
    const p = await pushed;
    tabletSock.close();
    expect(p.fields.ifsc!.value).toBe('DEMO0004821');
    expect(p.conflicts).toEqual([]);

    const row = await db.conflict.findUniqueOrThrow({ where: { id: c.id } });
    expect(row).toMatchObject({ status: 'resolved', kept: 'held', keptValue: 'DEMO0004821', losingValue: 'DEMO0004812', resolvedBy: 'Laptop' });
    expect(row.losingDevice).toMatch(/^Tablet, \d{2}:\d{2} IST$/);
    // Both values are still in the edit log.
    const values = (await db.edit.findMany({ where: { applicationId, field: 'ifsc' } })).map((e) => e.value);
    expect(values).toEqual(expect.arrayContaining(['DEMO0004812', 'DEMO0004821']));
    const rec = await tablet.json<ServerRecord>('GET', '/api/application/server-record');
    expect(rec.body.audit.map((a) => a.action).join('\n')).toContain('Not used, kept in the log: DEMO0004812');

    const again = await tablet.json<{ error: string }>('POST', `/api/application/conflicts/${c.id}/resolve`, { keep: 'current', currentVersion: c.current.version + 1 });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('already_resolved');
  });

  it('keeping the current value leaves the form as it is and logs the held one', async () => {
    const { tablet, l, applicationId } = await scene();
    const c = l.body.conflicts[0]!;
    const r = await tablet.json<ResolveConflictResponse>('POST', `/api/application/conflicts/${c.id}/resolve`, { keep: 'current', currentVersion: c.current.version });
    expect(r.status).toBe(200);
    expect(r.body.fields.ifsc).toEqual({ value: 'DEMO0004812', version: c.current.version });
    const row = await db.conflict.findUniqueOrThrow({ where: { id: c.id } });
    expect(row).toMatchObject({ kept: 'current', losingValue: 'DEMO0004821' });
    expect(row.losingDevice).toMatch(/^Laptop, offline, /);
    expect((await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId, field: 'ifsc' } } })).value).toBe('DEMO0004812');
  });

  it('if the field changed while the student was choosing, they are asked again (409)', async () => {
    const { tablet, laptop, l } = await scene();
    const c = l.body.conflicts[0]!;
    await tablet.send([{ field: 'ifsc', value: 'DEMO0004899', baseVersion: c.current.version }]);
    const r = await laptop.json<{ error: string }>('POST', `/api/application/conflicts/${c.id}/resolve`, { keep: 'held', currentVersion: c.current.version });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('conflict_changed');
    // The prompt now shows the newer server value.
    expect((await laptop.app()).conflicts[0]!.current.value).toBe('DEMO0004899');
  });

  it('typing more in a held field updates the same conflict; typing the held value on the other device closes it', async () => {
    const { laptop, tablet, l, base } = await scene();
    const c = l.body.conflicts[0]!;
    const more = await laptop.send([{ field: 'ifsc', value: 'DEMO0004822', baseVersion: v(base, 'ifsc'), offline: true }]);
    expect(more.body.conflicts).toHaveLength(1);
    expect(more.body.conflicts[0]).toMatchObject({ id: c.id, held: { value: 'DEMO0004822' } });
    const agree = await tablet.send([{ field: 'ifsc', value: 'DEMO0004822', baseVersion: c.current.version }]);
    expect(agree.body.conflicts).toEqual([]);
    expect((await db.conflict.findUniqueOrThrow({ where: { id: c.id } })).kept).toBe('same');
  });

  it('a device that types a new value after its edit was held closes its own hold (never "Laptop or Laptop?")', async () => {
    const { laptop, l, applicationId } = await scene();
    const c = l.body.conflicts[0]!;
    // The laptop was shown the tablet's value (current version) and typed over it.
    const r = await laptop.send([{ field: 'ifsc', value: 'DEMO0004830', baseVersion: c.current.version }]);
    expect(r.body.results[0]!.outcome).toBe('applied');
    expect(r.body.conflicts).toEqual([]);
    expect(r.body.closedConflicts).toContain(c.id);
    const row = await db.conflict.findUniqueOrThrow({ where: { id: c.id } });
    expect(row).toMatchObject({ status: 'resolved', kept: 'current', keptValue: 'DEMO0004830', losingValue: 'DEMO0004821' });
    expect((await db.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId, field: 'ifsc' } } })).value).toBe('DEMO0004830');
  });

  it('every conflict list says which conflicts were settled recently, so a late older list cannot bring one back', async () => {
    const { laptop, tablet, l } = await scene();
    const c = l.body.conflicts[0]!;
    const r = await tablet.json<ResolveConflictResponse>('POST', `/api/application/conflicts/${c.id}/resolve`, { keep: 'current', currentVersion: c.current.version });
    expect(r.body.closedConflicts).toEqual([c.id]);
    expect((await laptop.app()).closedConflicts).toEqual([c.id]);
  });

  it('Final Submit is refused while a conflict is open, with the step to fix', async () => {
    const { laptop, l } = await scene();
    const c = l.body.conflicts[0]!;
    await fetch(`${base}/api/application/documents/photo`, { method: 'PUT', headers: { cookie: laptop.cookie, 'content-type': 'image/png' }, body: PHOTO_PNG });
    const app = await laptop.app();
    const snapshot: FormSnapshot = {
      fields: Object.fromEntries(Object.entries(app.fields).map(([k, x]) => [k, x.value])),
      docs: { photo: app.documents.photo!.sha256, incomeCert: app.documents.incomeCert!.sha256, casteCert: app.documents.casteCert!.sha256 },
    };
    expect(FILL.ifsc).toBe('DEMO0004821');
    const r = await laptop.json<SubmitResult>('POST', '/api/application/submit', { hash: sha256Hex(canonicalSnapshot(snapshot)), snapshot }, { 'idempotency-key': newIntent() });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ outcome: 'rejected', step: 4, field: 'ifsc' });
    expect(r.body.outcome === 'rejected' && r.body.reason).toBe('Two devices changed IFSC. Choose which value is right, then Final Submit again.');
    expect(c.field).toBe('ifsc');
  });
});

d('devices: presence, unsynced reports, resume offer', () => {
  it('a device that reports 3 unsynced changes shows the count and time to the others; a silent one never does', async () => {
    const { laptop, tablet } = await twoDevices();
    const since = Date.now() - 60_000;
    const screen = { step: 5, focus: null, caret: null, preview: 'incomeCert', panel: 'crop' };
    const hb = await laptop.json<DevicesResponse>('POST', '/api/devices/heartbeat', { pending: 3, pendingSince: since, note: 'photo', screen, screenAt: Date.now() });
    expect(hb.status).toBe(200);
    expect(hb.body.devices.find((x) => x.me)!.label).toBe('Laptop');
    expect(hb.body.resume).toBeNull(); // only the laptop has a screen: nothing to offer the laptop

    const seen = await tablet.json<DevicesResponse>('GET', '/api/devices');
    const lap = seen.body.devices.find((x) => x.label === 'Laptop')!;
    expect(lap).toMatchObject({ online: true, me: false, editing: true, pending: { count: 3, note: 'photo upload stuck' } });
    expect(lap.pending!.since!.time).toMatch(/^\d{2}:\d{2}:\d{2} IST$/);
    expect(seen.body.resume).toMatchObject({ deviceLabel: 'Laptop', screen });

    // The laptop goes silent: no count any more, only "editing when last heard from".
    await db.device.update({ where: { id: lap.id }, data: { lastSeenAt: new Date(Date.now() - SILENT_AFTER_MS - 1000) } });
    const later = await tablet.json<DevicesResponse>('GET', '/api/devices');
    expect(later.body.devices.find((x) => x.label === 'Laptop')).toMatchObject({ online: false, pending: null, editing: true });
  });

  it('a closed connection marks the device gone at once; it comes back with the next heartbeat; restart-safe (all in the DB)', async () => {
    const { laptop, tablet } = await twoDevices();
    const tabletSock = await tablet.socket();
    const lapSock = await laptop.socket();
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0 });
    const told = new Promise<void>((resolve) => tabletSock.on('devices:changed', () => resolve()));
    lapSock.close();
    await told;
    const after = await tablet.json<DevicesResponse>('GET', '/api/devices');
    expect(after.body.devices.find((x) => x.label === 'Laptop')!.online).toBe(false);
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0 });
    const back = await tablet.json<DevicesResponse>('GET', '/api/devices');
    expect(back.body.devices.find((x) => x.label === 'Laptop')!.online).toBe(true);
    tabletSock.close();
  });

  it('the resume offer is only for a device that moved less recently, judged on the server clock (device clock skew removed)', async () => {
    const { laptop, tablet } = await twoDevices();
    const now = Date.now();
    // The laptop's clock is 5 minutes slow; it moved 10 s ago by its own clock.
    const slow = now - 5 * 60_000;
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { step: 4, focus: 'ifsc', caret: 2, preview: null, panel: null }, screenAt: slow - 10_000, sentAt: slow });
    const lap = await db.device.findFirstOrThrow({ where: { label: 'Laptop', sandbox: { applicationNo: laptop.applicationNo } } });
    expect(Math.abs(lap.screenAt!.getTime() - (now - 10_000))).toBeLessThan(2_000);
    // The tablet has not moved: it is offered the laptop's screen.
    expect((await tablet.json<DevicesResponse>('GET', '/api/devices')).body.resume?.deviceLabel).toBe('Laptop');
    // The tablet moves (later, on the server clock): no offer for it any more...
    await tablet.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { step: 2, focus: null, caret: null, preview: null, panel: null }, screenAt: Date.now(), sentAt: Date.now() });
    expect((await tablet.json<DevicesResponse>('GET', '/api/devices')).body.resume).toBeNull();
    // ...and the laptop is offered the tablet's.
    expect((await laptop.json<DevicesResponse>('GET', '/api/devices')).body.resume?.deviceLabel).toBe('Tablet');
  });

  it('a caret-only move is stored but not pushed to the other devices', async () => {
    const { laptop, tablet } = await twoDevices();
    const screen = { step: 4, focus: 'ifsc', caret: 1, preview: null, panel: null };
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen, screenAt: Date.now(), sentAt: Date.now() });
    const sock = await tablet.socket();
    let pushes = 0;
    sock.on('devices:changed', () => pushes++);
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { ...screen, caret: 5 }, screenAt: Date.now(), sentAt: Date.now() });
    await new Promise((r) => setTimeout(r, 300));
    expect(pushes).toBe(0);
    expect((await tablet.json<DevicesResponse>('GET', '/api/devices')).body.resume!.screen.caret).toBe(5);
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { ...screen, step: 5, focus: null, caret: null }, screenAt: Date.now(), sentAt: Date.now() });
    await new Promise((r) => setTimeout(r, 300));
    expect(pushes).toBe(1);
    sock.close();
  });

  it('a disconnect that loses the race to a quick reconnect does not mark the device gone', async () => {
    const { laptop } = await twoDevices();
    const lap = await db.device.findFirstOrThrow({ where: { label: 'Laptop', sandbox: { applicationNo: laptop.applicationNo } } });
    const disconnectAt = new Date(Date.now() - 1000);
    await deviceConnected(db, lap.id, new Date()); // the new socket, after the old one dropped
    await deviceGone(db, lap.id, disconnectAt); // the old socket's handler, late
    expect(isOnline(await db.device.findUniqueOrThrow({ where: { id: lap.id } }), new Date())).toBe(true);
    await deviceGone(db, lap.id, new Date(Date.now() + 1)); // a real disconnect after it
    expect(isOnline(await db.device.findUniqueOrThrow({ where: { id: lap.id } }), new Date(Date.now() + 2))).toBe(false);
  });

  it('a logged-out device is not listed; bad screen data is dropped, not stored', async () => {
    const { laptop, tablet } = await twoDevices();
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { step: 9, focus: '<script>' }, screenAt: Date.now() });
    expect((await tablet.json<DevicesResponse>('GET', '/api/devices')).body.resume).toBeNull();
    await laptop.json('POST', '/api/devices/heartbeat', { pending: 0, screen: { step: 4, focus: 'ifsc', caret: 4, preview: 'nope', panel: 'x' }, screenAt: Date.now() });
    expect((await tablet.json<DevicesResponse>('GET', '/api/devices')).body.resume!.screen).toEqual({ step: 4, focus: 'ifsc', caret: 4, preview: null, panel: null });
    await laptop.json('POST', '/api/auth/logout', {});
    const list = (await tablet.json<DevicesResponse>('GET', '/api/devices')).body;
    expect(list.devices.map((x) => x.label)).toEqual(['Tablet']);
    expect(list.resume).toBeNull();
  });
});
