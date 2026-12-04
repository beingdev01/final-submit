// Exactly-once under load, over real HTTP against the QA server.
//
//   node scripts/load-test.ts [--apps 50] [--dupes 3] [--rival 1] [--waves 1] [--keep]
//
// For each of N fresh sandboxes (Rohit, filled in, photo attached) it fires, all
// at the same moment across every sandbox: `dupes` Final Submits with the SAME
// intent (a double tap / retry) plus `rival` submits with a DIFFERENT intent (a
// second device). Then it checks, per application: exactly one Submission row,
// every answer names the same receipt, and every intent's status says so too.
// Reports client-side latency (p50/p95/p99/max) per request.
//
// Never the live app: refuses :5090 and anything not on localhost. Requests
// from this machine carry no X-Forwarded-For, so per-IP limits do not apply
// (the per-application submit limit does, and 4 per application is far below it).
// Deletes its sandboxes afterwards unless --keep.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import type { ApplicationDto, AttemptStatus, OtpResponse, SubmitResult } from '../shared/api.ts';
import { DOCS, FIELDS, canonicalSnapshot, type FormSnapshot } from '../shared/form.ts';
import { devDatabaseUrl } from './dev-db.ts';
import { createHash } from 'node:crypto';

const arg = (name: string, dflt: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const APPS = arg('apps', 50);
const DUPES = arg('dupes', 3);
const RIVAL = arg('rival', 1);
const WAVES = arg('waves', 1);
const KEEP = process.argv.includes('--keep');
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
const OUT = process.env.LOAD_OUT;

const u = new URL(BASE);
if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port === '5090') {
  console.error(`refusing to load-test ${BASE}: only the QA server on localhost (never :5090)`);
  process.exit(2);
}

const FILL: Record<string, string> = { lastExamPercent: '78.4', annualIncome: '180000', ifsc: 'DEMO0004821' };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

interface App {
  applicationNo: string;
  cookie: string;
  snapshot: FormSnapshot;
  hash: string;
}

async function req(method: string, path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body instanceof Uint8Array;
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': raw ? 'image/png' : 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { res, status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
}

async function setup(): Promise<App> {
  const created = await req('POST', '/api/sandboxes', '', {});
  if (created.status !== 201) throw new Error(`create sandbox: ${created.status} ${JSON.stringify(created.json)}`);
  const applicationNo = (created.json as { applicationNo: string }).applicationNo;
  const otp = (await req('POST', '/api/auth/otp', '', { applicationNo })).json as OtpResponse;
  const v = await req('POST', '/api/auth/verify', '', { applicationNo, otp: otp.demoOtp, deviceLabel: 'Phone' });
  if (v.status !== 200) throw new Error(`login: ${v.status}`);
  const cookie = (v.res.headers.get('set-cookie') ?? '').split(';')[0]!;
  const app0 = (await req('GET', '/api/application', cookie)).json as ApplicationDto;
  const edits = Object.entries(FILL).map(([field, value]) => ({ field, value, baseVersion: app0.fields[field]!.version }));
  if ((await req('PATCH', '/api/application/fields', cookie, { edits })).status !== 200) throw new Error('fill');
  if ((await req('PUT', '/api/application/documents/photo', cookie, PNG)).status !== 200) throw new Error('photo');
  const app = (await req('GET', '/api/application', cookie)).json as ApplicationDto;
  const snapshot: FormSnapshot = {
    fields: Object.fromEntries(FIELDS.map((f) => [f.id, app.fields[f.id]?.value ?? ''])),
    docs: Object.fromEntries(DOCS.map((d) => [d.kind, app.documents[d.kind]?.sha256 ?? ''])) as FormSnapshot['docs'],
  };
  const hash = createHash('sha256').update(canonicalSnapshot(snapshot), 'utf8').digest('hex');
  return { applicationNo, cookie, snapshot, hash };
}

/** Run `fn` over `items` with at most `n` in flight. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : NaN;
};

interface Shot {
  app: App;
  intent: string;
  rival: boolean;
  status: number;
  outcome: string;
  receiptNo: string | null;
  ms: number;
}

async function wave(db: PrismaClient, w: number) {
  const t0 = performance.now();
  const apps = await pool(Array.from({ length: APPS }), 16, () => setup());
  const setupMs = performance.now() - t0;

  // Everything below starts together: every sandbox, every duplicate.
  const plans = apps.flatMap((app) => {
    const same = randomUUID();
    return [
      ...Array.from({ length: DUPES }, () => ({ app, intent: same, rival: false })),
      ...Array.from({ length: RIVAL }, () => ({ app, intent: randomUUID(), rival: true })),
    ];
  });
  const s0 = performance.now();
  const shots: Shot[] = await Promise.all(
    plans.map(async (p) => {
      const start = performance.now();
      const r = await req('POST', '/api/application/submit', p.app.cookie, { hash: p.app.hash, snapshot: p.app.snapshot }, { 'idempotency-key': p.intent });
      const ms = performance.now() - start;
      const j = r.json as (SubmitResult & { receipt?: { receiptNo: string } }) | null;
      return { ...p, status: r.status, outcome: j?.outcome ?? `http ${r.status}`, receiptNo: j?.receipt?.receiptNo ?? null, ms };
    }),
  );
  const stormMs = performance.now() - s0;

  // Per application: one Submission row, one receipt everywhere.
  const problems: string[] = [];
  const sandboxIds: string[] = [];
  let rows = 0;
  for (const app of apps) {
    const sb = await db.sandbox.findUniqueOrThrow({ where: { applicationNo: app.applicationNo }, include: { application: true } });
    sandboxIds.push(sb.id);
    const subs = await db.submission.findMany({ where: { applicationId: sb.application!.id } });
    rows += subs.length;
    if (subs.length !== 1) problems.push(`${app.applicationNo}: ${subs.length} submissions`);
    const mine = shots.filter((s) => s.app === app);
    const receipts = new Set(mine.map((s) => s.receiptNo));
    if (receipts.size !== 1 || receipts.has(null)) problems.push(`${app.applicationNo}: answers name ${[...receipts].join(', ')}`);
    for (const s of mine) {
      const st = (await req("GET", `/api/application/attempts/${s.intent}`, app.cookie)).json as AttemptStatus & { receipt?: { receiptNo: string } | null };
      if (st.receipt?.receiptNo !== s.receiptNo) problems.push(`${app.applicationNo}: status of ${s.intent.slice(0, 8)} disagrees`);
    }
  }
  if (!KEEP) await db.sandbox.deleteMany({ where: { id: { in: sandboxIds } } });

  const byStatus: Record<string, number> = {};
  for (const s of shots) byStatus[`${s.status} ${s.outcome}`] = (byStatus[`${s.status} ${s.outcome}`] ?? 0) + 1;
  const ms = shots.map((s) => s.ms);
  return {
    wave: w,
    applications: apps.length,
    requests: shots.length,
    concurrent: shots.length,
    submissionRows: rows,
    duplicates: rows - apps.length,
    answers: byStatus,
    latencyMs: { p50: +pct(ms, 50).toFixed(1), p95: +pct(ms, 95).toFixed(1), p99: +pct(ms, 99).toFixed(1), max: +Math.max(...ms).toFixed(1) },
    stormMs: +stormMs.toFixed(0),
    setupMs: +setupMs.toFixed(0),
    problems,
    ms,
  };
}

const db = new PrismaClient({ datasourceUrl: await devDatabaseUrl() });
const health = (await (await fetch(`${BASE}/healthz`)).json()) as { sha: string };
const results = [];
for (let w = 1; w <= WAVES; w++) {
  const r = await wave(db, w);
  const { ms: _ms, ...shown } = r;
  console.log(JSON.stringify(shown));
  results.push(r);
}
await db.$disconnect();

const all = results.flatMap((r) => r.ms);
const summary = {
  base: BASE,
  sha: health.sha,
  at: new Date().toISOString(),
  config: { apps: APPS, dupes: DUPES, rival: RIVAL, waves: WAVES },
  applications: results.reduce((a, r) => a + r.applications, 0),
  requests: all.length,
  submissionRows: results.reduce((a, r) => a + r.submissionRows, 0),
  duplicates: results.reduce((a, r) => a + r.duplicates, 0),
  latencyMs: { p50: +pct(all, 50).toFixed(1), p95: +pct(all, 95).toFixed(1), p99: +pct(all, 99).toFixed(1), max: +Math.max(...all).toFixed(1) },
  problems: results.flatMap((r) => r.problems),
  waves: results.map(({ ms: _ms, ...r }) => r),
};
console.log(JSON.stringify({ ...summary, waves: undefined }, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 2) + '\n');
process.exit(summary.problems.length === 0 && summary.duplicates === 0 ? 0 : 1);
