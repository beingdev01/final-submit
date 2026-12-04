// Secrets and masking audit: the built bundle and every kind of API response.
//
//   node scripts/audit-secrets.ts            (QA server on :5091, after `npm run build`)
//
// 1. Every file in dist/web is scanned for this checkout's real secret VALUES
//    (read from .env in this process, never printed: only the key names are)
//    and for secret-SHAPED text: private keys, connection strings, JWTs, cloud
//    keys, long hex runs, and the seed's full Aadhaar/account/mobile.
// 2. A full tour is driven over HTTP (public, student, café, and error answers:
//    400, 401, 404, 413, 415, 429) and every response body AND header is
//    scanned the same way. Public and café responses must also hold no run of
//    12 digits and no full seed number; a student's own /api/application may
//    (Aadhaar is shown in full on its own step).
// 3. Dotfiles and source files must not be served.
// Exit 1 on any finding.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
const target = new URL(BASE);
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.port === '5090') {
  // It writes (sandboxes, OTPs, a café session): never against the live app.
  console.error(`refusing to audit ${BASE}: only the QA server on localhost (never :5090)`);
  process.exit(2);
}

process.loadEnvFile(path.join(root, '.env'));
const NOT_SECRET = new Set(['PORT', 'HOST', 'NODE_ENV', 'PUBLIC_ORIGIN', 'DEMO_MODE']);
const secrets: { key: string; value: string }[] = [];
for (const line of readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
  const key = /^\s*([A-Z0-9_]+)\s*=/.exec(line)?.[1];
  if (!key || NOT_SECRET.has(key)) continue;
  const value = process.env[key] ?? '';
  if (value.length >= 8) secrets.push({ key, value });
  if (key === 'DATABASE_URL') {
    const pw = decodeURIComponent(new URL(value).password);
    if (pw.length >= 8) secrets.push({ key: 'DATABASE_URL password', value: pw });
  }
}

const SEED_FULL = ['149273657316', '30210004821', '9000000001'];
const SHAPES: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['connection string', /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^\s"']+/i],
  ['JWT', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['Slack/Stripe-style token', /\b(xox[abp]-|sk_live_|rk_live_)[\w-]{10,}/],
  ['64+ hex run (a secret-sized value)', /\b[0-9a-f]{64,}\b/i],
];

interface Finding {
  where: string;
  what: string;
}
const findings: Finding[] = [];
let scanned = 0;
let bytes = 0;

function scan(where: string, text: string, opts: { masked: boolean; allowHex?: boolean }) {
  scanned += 1;
  bytes += text.length;
  for (const s of secrets) if (text.includes(s.value)) findings.push({ where, what: `contains the value of ${s.key}` });
  for (const [name, re] of SHAPES) {
    if (name.startsWith('64+') && opts.allowHex) continue;
    if (re.test(text)) findings.push({ where, what: name });
  }
  if (opts.masked) {
    if (/\d{12}/.test(text)) findings.push({ where, what: 'a run of 12 digits' });
    for (const n of SEED_FULL) if (text.includes(n)) findings.push({ where, what: `the full seed number …${n.slice(-4)}` });
  }
}

// --- 1. The bundle ---------------------------------------------------------------
const webDir = path.join(root, 'dist/web');
const files: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(webDir);
for (const f of files) {
  const rel = path.relative(root, f);
  if (rel.endsWith('.map')) findings.push({ where: rel, what: 'a source map is published' });
  if (path.basename(f).startsWith('.')) findings.push({ where: rel, what: 'a dotfile in the build' });
  // Bundles are minified: hex runs there are hashes, not keys. Values and the other shapes still count.
  scan(rel, readFileSync(f, 'latin1'), { masked: true, allowHex: true });
}
const bundleFiles = files.length;

// --- 2. API responses -------------------------------------------------------------
type Opts = { body?: unknown; raw?: Uint8Array; type?: string; cookie?: string; bearer?: string; headers?: Record<string, string>; masked?: boolean; allowHex?: boolean };
async function hit(label: string, method: string, url: string, o: Opts = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(o.raw ? { 'content-type': o.type ?? 'image/png' } : {}),
      ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
      ...o.headers,
    },
    body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
  });
  const text = await res.text();
  const headers = [...res.headers.entries()].filter(([k]) => k !== 'set-cookie').map(([k, v]) => `${k}: ${v}`).join('\n');
  scan(`${label} (${method} ${url} -> ${res.status})`, `${headers}\n\n${text}`, { masked: o.masked ?? true, allowHex: o.allowHex });
  return { status: res.status, json: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null) as Record<string, unknown> | null, res };
}

const codes = new Set<number>();
const rec = async (...a: Parameters<typeof hit>) => {
  const r = await hit(...a);
  codes.add(r.status);
  return r;
};

await rec('health', 'GET', '/healthz');
await rec('me (logged out)', 'GET', '/api/me');
const sb = await rec('new sandbox', 'POST', '/api/sandboxes', { body: {} });
const applicationNo = String(sb.json?.applicationNo);
const otp = await rec('OTP', 'POST', '/api/auth/otp', { body: { applicationNo } });
await rec('wrong OTP', 'POST', '/api/auth/verify', { body: { applicationNo, otp: '000000', deviceLabel: 'Phone' } });
const v = await rec('login', 'POST', '/api/auth/verify', { body: { applicationNo, otp: otp.json?.demoOtp, deviceLabel: 'Phone' } });
const cookie = (v.res.headers.get('set-cookie') ?? '').split(';')[0]!;
await rec('me', 'GET', '/api/me', { cookie });
// Full values on their own steps by design; the 64-hex runs are the documents' SHA-256 fingerprints.
await rec("student's own application", 'GET', '/api/application', { cookie, masked: false, allowHex: true });
await rec('server record', 'GET', '/api/application/server-record', { cookie });
await rec('devices', 'GET', '/api/devices', { cookie });
await rec('photo draft', 'GET', '/api/application/photo', { cookie });
await rec('café sessions list', 'GET', '/api/handoffs', { cookie });
await rec('document (sample)', 'GET', '/api/application/documents/incomeCert', { cookie });
const cafe = await rec('café start', 'POST', '/api/cafe/handoffs', { body: { cafeName: 'Audit Café' } });
const bearer = String(cafe.json?.token);
await rec('café session (waiting)', 'GET', '/api/cafe/session', { bearer });
await rec('café view before approval', 'GET', '/api/cafe/view', { bearer });
const look = await rec('phone looks up code', 'POST', '/api/handoffs/lookup', { cookie, body: { code: cafe.json?.code } });
await rec('phone approves', 'POST', `/api/handoffs/${String(look.json?.handoffId)}/approve`, { cookie, body: { code: cafe.json?.code } });
await rec('café view', 'GET', '/api/cafe/view', { bearer });
await rec('café print data', 'POST', '/api/cafe/print', { bearer, body: {} });
await rec('café print again', 'POST', '/api/cafe/print', { bearer, body: {} });
await rec('café end', 'POST', '/api/cafe/end', { bearer, body: { printed: true } });
await rec('café view after end', 'GET', '/api/cafe/view', { bearer });
await rec('phone café log', 'GET', '/api/handoffs', { cookie });
await rec('submit, bad body', 'POST', '/api/application/submit', { cookie, body: { hash: 'x' }, headers: { 'idempotency-key': crypto.randomUUID() } });
await rec('submit, rejected', 'POST', '/api/application/submit', { cookie, body: { hash: '0'.repeat(64), snapshot: { fields: {}, docs: {} } }, headers: { 'idempotency-key': crypto.randomUUID() } });
await rec('not logged in', 'GET', '/api/application');
await rec('unknown API path', 'GET', '/api/nope');
await rec('malformed JSON', 'POST', '/api/auth/otp', { raw: new TextEncoder().encode('{"a":'), type: 'application/json' });
await rec('oversized JSON', 'POST', '/api/auth/otp', { body: { applicationNo: 'x'.repeat(70_000) } });
await rec('wrong file type', 'PUT', '/api/application/documents/incomeCert', { cookie, raw: new TextEncoder().encode('%PDF-1.4'), type: 'application/pdf' });
await rec('not an image', 'PUT', '/api/application/documents/incomeCert', { cookie, raw: new TextEncoder().encode('%PDF-1.4'), type: 'image/png' });
const flooder = `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
let limited: Awaited<ReturnType<typeof hit>> | null = null;
for (let i = 0; i < 25 && !limited; i++) {
  const r = await hit('sandbox flood', 'POST', '/api/sandboxes', { body: {}, headers: { 'x-forwarded-for': flooder } });
  if (r.status === 429) limited = r;
}
if (limited) codes.add(429);
else findings.push({ where: 'sandbox flood', what: 'never got a 429' });
await rec('logout', 'POST', '/api/auth/logout', { cookie, body: {} });

// --- 3. Files that must never be served -------------------------------------------
const never = ['/.env', '/.env.pg', '/.git/config', '/%2e%2e/.env', '/assets/%2e%2e/%2e%2e/.env', '/package.json', '/apps/server/src/config.ts', '/prisma/schema.prisma', '/dist/build-info.json'];
const served: string[] = [];
for (const p of never) {
  const r = await hit(`probe ${p}`, 'GET', p);
  codes.add(r.status);
  if (r.status < 400) served.push(`${p} -> ${r.status}`);
}
for (const s of served) findings.push({ where: s, what: 'served (expected 404)' });

console.log(`secret values checked: ${secrets.map((s) => s.key).join(', ')} (values never printed)`);
console.log(`bundle: ${bundleFiles} files in dist/web; API: ${scanned - bundleFiles} responses (bodies and headers), status codes seen ${[...codes].sort().join(' ')}`);
console.log(`scanned ${(bytes / 1024).toFixed(0)} KB in all`);
if (findings.length === 0) console.log('OK: no secret, secret-shaped text, 12-digit run or full seed number anywhere it should not be; no dotfile or source file served');
for (const f of findings) console.log(`FINDING  ${f.where}: ${f.what}`);
process.exit(findings.length === 0 ? 0 : 1);
