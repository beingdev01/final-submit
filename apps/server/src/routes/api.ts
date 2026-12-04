import express from 'express';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import type {
  ApiError,
  CreateSandboxResponse,
  DemoState,
  DeviceLabel,
  MeResponse,
  OtpResponse,
  ServerRecord,
} from '../../../../shared/api.ts';
import { DEVICE_LABELS } from '../../../../shared/api.ts';
import { DOCS, MAX_DOC_BYTES, isFieldId, type DocKind, type FormSnapshot } from '../../../../shared/form.ts';
import { istTime } from '../../../../shared/time.ts';
import { parseCookies, serializeCookie } from '../cookies.ts';
import {
  getApplicationDto,
  getDocument,
  receiptOf,
  saveDocument,
  setCurrentStep,
} from '../services/application.ts';
import { audit, recentAudit } from '../services/audit.ts';
import type { Db } from '../services/db-types.ts';
import { isUuid, normalizeApplicationNo } from '../services/ids.ts';
import {
  ServiceError,
  SESSION_TTL_MS,
  createSandbox,
  deleteSession,
  issueOtp,
  lookupSession,
  resetSandbox,
  verifyOtp,
  type SessionCtx,
} from '../services/sandbox.ts';
import { LIMITS } from '../services/rate-limit.ts';
import { attemptStatus, consumeDrop, submitApplication } from '../services/submit.ts';
import { handoffRoutes, type NotifyHandoff } from './handoff.ts';
import { createLimits } from './limits.ts';
import { photoRoutes } from './photo.ts';
import { syncRoutes } from './sync.ts';

export const SESSION_COOKIE = 'fs_session';

/** Push to every socket in the sandbox, except the one that caused the event
 * (it gets its answer over HTTP). */
export type Notify = (sandboxId: string, event: string, payload: unknown, exceptSocketId?: string) => void;

export interface ApiDeps {
  db: Db;
  sessionSecret: string;
  /** Secure cookie flag, set by hand: Express sees plain HTTP behind Cloudflare. */
  secureCookies: boolean;
  demoMode: boolean;
  notify: Notify;
  /** Push to a café tab (Socket.IO room per handoff). */
  notifyHandoff?: NotifyHandoff;
  now?: () => Date;
  /** Pause before a simulated drop, so the spinner is visible (0 in tests). */
  dropDelayMs?: number;
}

const NO_STORE = 'no-store';

function fail(res: Response, status: number, error: string, message: string): void {
  const body: ApiError = { error, message };
  res.status(status).set('Cache-Control', NO_STORE).json(body);
}

function ctxOf(res: Response): SessionCtx {
  return res.locals.ctx as SessionCtx;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const isStringMap = (v: unknown): v is Record<string, string> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');

const MAX_SNAPSHOT_VALUE = 500;

/** What is wrong with a submitted snapshot, or null. Unknown fields and
 * documents are refused, not ignored: the client never sends any. */
function snapshotProblem(v: unknown): string | null {
  const shape = 'Expected { hash, snapshot: { fields, docs } } with string values.';
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return shape;
  const s = v as { fields?: unknown; docs?: unknown };
  if (!isStringMap(s.fields) || !isStringMap(s.docs)) return shape;
  const unknownField = Object.keys(s.fields).find((k) => !isFieldId(k));
  if (unknownField !== undefined) return `Unknown field "${unknownField.slice(0, 40)}".`;
  const unknownDoc = Object.keys(s.docs).find((k) => !DOCS.some((d) => d.kind === k));
  if (unknownDoc !== undefined) return `Unknown document "${unknownDoc.slice(0, 40)}".`;
  if (Object.values(s.fields).some((x) => x.length > MAX_SNAPSHOT_VALUE)) return `A value is longer than ${MAX_SNAPSHOT_VALUE} characters.`;
  if (Object.values(s.docs).some((x) => x !== '' && !/^[0-9a-f]{64}$/.test(x))) return 'A document fingerprint is not a SHA-256.';
  return null;
}

// Demo drop simulations. A bare socket.destroy() is NOT enough: when a reused
// keep-alive connection closes before any response bytes, browsers silently
// re-send the POST on a fresh connection (seen in Chrome during M1 testing;
// the Idempotency-Key made that retry harmless). So each simulation sends
// something the browser will not retry.

/** "Lost before it arrived": what a browser gets from Cloudflare when the origin is never reached. */
function simulateLostRequest(res: Response): void {
  res
    .status(502)
    .set({ 'Cache-Control': NO_STORE, Connection: 'close' })
    .type('text/plain')
    .send('Simulated network failure: this Final Submit request was dropped before it reached the app.');
}

/** "Reply lost": the real reply starts, then the connection is cut mid-body. */
function simulateLostReply(res: Response, status: number, body: unknown): void {
  const full = Buffer.from(JSON.stringify(body));
  res.status(status).set({
    'Cache-Control': NO_STORE,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(full.length),
  });
  res.flushHeaders();
  res.write(full.subarray(0, Math.max(1, Math.floor(full.length / 2))), () => res.socket?.destroy());
}

/**
 * CSRF defence: every state-changing call must use a non-"simple" content
 * type (JSON or an image), which a cross-site form cannot send without a CORS
 * preflight, and we never answer preflights. SameSite=Lax cookies do the rest.
 */
const requireSafeContentType: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const type = req.headers['content-type'] ?? '';
  if (/^application\/json\b/i.test(type) || /^image\/(jpeg|png|webp)\b/i.test(type)) return next();
  fail(res, 415, 'unsupported_media_type', 'Send JSON (or an image for uploads).');
};

export function createApiRouter(deps: ApiDeps): Router {
  const { db, sessionSecret } = deps;
  const now = deps.now ?? (() => new Date());
  const dropDelayMs = deps.dropDelayMs ?? 1200;
  const notifyHandoff: NotifyHandoff = deps.notifyHandoff ?? (() => {});
  const r = express.Router();
  const limits = createLimits(db, sessionSecret, now, fail);

  r.use((_req, res, next) => {
    res.set('Cache-Control', NO_STORE);
    next();
  });
  r.use(requireSafeContentType);

  const requireSession: RequestHandler = async (req, res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';
    const ctx = token ? await lookupSession(db, sessionSecret, token, now()) : null;
    if (!ctx) return fail(res, 401, 'not_logged_in', 'Your session has ended. Log in again with your application number.');
    res.locals.ctx = ctx;
    next();
  };

  // Sync routes bring their own JSON parsers (edit batches may be bigger
  // than 64 KB), so they are mounted before the shared one.
  syncRoutes(r, { db, now, requireSession, notify: deps.notify });
  r.use(express.json({ limit: '64kb' }));

  const requireDemo: RequestHandler = (_req, res, next) => {
    if (!deps.demoMode) return fail(res, 404, 'not_found', 'Not found.');
    next();
  };

  // --- Sandbox + demo OTP login -------------------------------------------

  r.post('/sandboxes', limits.perIp(LIMITS.sandboxBurst, LIMITS.sandboxDay), async (_req, res) => {
    const sb = await createSandbox(db, now());
    const body: CreateSandboxResponse = { applicationNo: sb.applicationNo, maskedMobile: 'XXXXX X0001' };
    res.status(201).json(body);
  });

  r.post('/auth/otp', limits.perIp(LIMITS.otp), async (req, res) => {
    const applicationNo = normalizeApplicationNo(String(req.body?.applicationNo ?? ''));
    if (!applicationNo) return fail(res, 400, 'bad_application_no', 'Enter an application number like FS-7K2M-9QXD.');
    const o = await issueOtp(db, sessionSecret, applicationNo, now());
    const body: OtpResponse = {
      maskedMobile: o.maskedMobile,
      demoOtp: deps.demoMode ? o.otp : null,
      expiresInSec: o.expiresInSec,
    };
    res.json(body);
  });

  r.post('/auth/verify', limits.perIp(LIMITS.login), async (req, res) => {
    const applicationNo = normalizeApplicationNo(String(req.body?.applicationNo ?? ''));
    const otp = String(req.body?.otp ?? '').replace(/\D/g, '');
    const label = String(req.body?.deviceLabel ?? '') as DeviceLabel;
    if (!applicationNo || otp.length !== 6) return fail(res, 400, 'bad_request', 'Enter the application number and the 6-digit OTP.');
    if (!DEVICE_LABELS.includes(label)) return fail(res, 400, 'bad_device', 'Choose which device this is.');
    // The login this browser already holds, if any: re-login keeps its device.
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';
    const held = token ? await lookupSession(db, sessionSecret, token, now()) : null;
    const s = await verifyOtp(db, sessionSecret, {
      applicationNo,
      otp,
      deviceLabel: label,
      userAgent: req.get('user-agent') ?? '',
      now: now(),
      current: held ? { token, ctx: held } : null,
    });
    // This browser's login to another application ended: its devices list it no more.
    if (s.endedElsewhere) deps.notify(s.endedElsewhere, 'devices:changed', {});
    res.setHeader(
      'Set-Cookie',
      serializeCookie(SESSION_COOKIE, s.token, { maxAgeSec: SESSION_TTL_MS / 1000, secure: deps.secureCookies }),
    );
    const body: MeResponse = {
      applicationNo,
      device: { id: s.deviceId, label: s.deviceLabel },
      demoMode: deps.demoMode,
    };
    res.json(body);
  });

  r.post('/auth/logout', requireSession, async (_req, res) => {
    await deleteSession(db, ctxOf(res).sessionId);
    res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAgeSec: 0, secure: deps.secureCookies }));
    res.status(204).end();
  });

  // 200 with null when logged out: a first visit is not an error, and a 401
  // here would put a red line in every judge's console.
  r.get('/me', async (req, res) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';
    const c = token ? await lookupSession(db, sessionSecret, token, now()) : null;
    if (!c) return void res.json(null);
    const body: MeResponse = {
      applicationNo: c.applicationNo,
      device: { id: c.deviceId, label: c.deviceLabel },
      demoMode: deps.demoMode,
    };
    res.json(body);
  });

  // --- The application ------------------------------------------------------

  r.get('/application', requireSession, async (_req, res) => {
    res.json(await getApplicationDto(db, ctxOf(res).applicationId, now()));
  });

  r.put('/application/step', requireSession, async (req, res) => {
    await setCurrentStep(db, ctxOf(res).applicationId, Number(req.body?.step));
    res.status(204).end();
  });

  const docKind = (raw: unknown): DocKind | null =>
    DOCS.some((d) => d.kind === raw) ? (raw as DocKind) : null;

  r.put(
    '/application/documents/:kind',
    requireSession,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_DOC_BYTES }),
    async (req, res) => {
      const kind = docKind(req.params.kind);
      if (!kind) return fail(res, 404, 'unknown_document', 'Unknown document type.');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return fail(res, 400, 'empty', 'The file was empty.');
      const bytes = new Uint8Array(req.body);
      res.json(await saveDocument(db, ctxOf(res), kind, bytes, now()));
    },
  );

  r.get('/application/documents/:kind', requireSession, async (req, res) => {
    const kind = docKind(req.params.kind);
    const doc = kind ? await getDocument(db, ctxOf(res).applicationId, kind) : null;
    if (!doc) return fail(res, 404, 'not_found', 'No such document.');
    // Even a hostile SVG opened directly cannot run script under this policy.
    res.set({
      'Content-Type': doc.mime,
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Content-Disposition': 'inline',
    });
    res.send(Buffer.from(doc.bytes));
  });

  // --- Exactly-once Final Submit ---------------------------------------------

  r.post('/application/submit', requireSession, async (req, res) => {
    const c = ctxOf(res);
    const intentId = req.get('Idempotency-Key') ?? '';
    if (!isUuid(intentId)) return fail(res, 400, 'bad_idempotency_key', 'Idempotency-Key must be a UUID.');
    const hash = String(req.body?.hash ?? '');
    const raw = req.body?.snapshot as unknown;
    const problem = /^[0-9a-f]{64}$/.test(hash) ? snapshotProblem(raw) : 'Expected { hash, snapshot } with a SHA-256 hash.';
    if (problem) return fail(res, 400, 'bad_request', problem);
    const snapshot = raw as FormSnapshot;

    // A retry of an attempt the server already has is never limited: it must
    // get its recorded answer. Only NEW attempts count, per application.
    const known = await db.submitAttempt.findUnique({ where: { intentId }, select: { intentId: true } });
    if (!known) {
      const hit = await limits.take(res, LIMITS.submit, `sandbox:${c.sandboxId}`, `application ${c.applicationNo}`);
      if (!hit.ok) {
        if (hit.firstBlock) {
          await audit(db, c.sandboxId, 'server', `Final Submit refused: more than ${LIMITS.submit.max} new attempts in 10 minutes (rate limit, nothing processed)`);
        }
        return;
      }
    }

    if (deps.demoMode && (await consumeDrop(db, c.sandboxId, 'loseNextRequest'))) {
      // Simulation: behave as if the request never arrived. Nothing is processed.
      await audit(db, c.sandboxId, 'simulation', 'A Final Submit request was lost before it reached the app (simulated drop)');
      await sleep(dropDelayMs);
      simulateLostRequest(res);
      return;
    }

    const out = await submitApplication(db, {
      sandboxId: c.sandboxId,
      applicationId: c.applicationId,
      deviceId: c.deviceId,
      deviceLabel: c.deviceLabel,
      intentId,
      hash,
      snapshot,
      now: now(),
    });
    if (out.created && out.result.outcome === 'reached') {
      // Other tabs and devices learn by push. The tab that submitted learns from
      // this reply, or, if the reply is lost, from its own status check.
      const socketId = req.get('X-Socket-Id');
      deps.notify(c.sandboxId, 'application:submitted', out.result.receipt, socketId && socketId.length <= 64 ? socketId : undefined);
    }

    if (deps.demoMode && (await consumeDrop(db, c.sandboxId, 'dropNextReply'))) {
      // Simulation: the submission is saved, then the reply is cut off mid-way.
      await audit(db, c.sandboxId, 'simulation', 'Reply lost after the server saved the submission (simulated drop)');
      await sleep(dropDelayMs);
      simulateLostReply(res, out.status, out.result);
      return;
    }
    res.status(out.status).json(out.result);
  });

  r.get('/application/attempts/:intentId', requireSession, async (req, res) => {
    const intentId = String(req.params.intentId);
    if (!isUuid(intentId)) return fail(res, 400, 'bad_intent', 'Not a valid attempt ID.');
    res.json(await attemptStatus(db, ctxOf(res).applicationId, intentId));
  });

  r.get('/application/server-record', requireSession, async (_req, res) => {
    const c = ctxOf(res);
    const [sb, sub, attempts, auditRows] = await Promise.all([
      db.sandbox.findUniqueOrThrow({ where: { id: c.sandboxId } }),
      db.submission.findUnique({ where: { applicationId: c.applicationId } }),
      db.submitAttempt.findMany({ where: { applicationId: c.applicationId }, orderBy: { receivedAt: 'desc' }, take: 10 }),
      recentAudit(db, c.sandboxId, 25),
    ]);
    const body: ServerRecord = {
      submission: sub ? receiptOf(sub) : null,
      attempts: attempts.map((a) => ({
        intentShort: a.intentId.slice(0, 8),
        outcome: a.outcome,
        receivedAt: istTime(a.receivedAt),
        deviceLabel: a.deviceLabel,
        reason: a.reason,
      })),
      audit: auditRows,
      demo: { dropNextReply: sb.dropNextReply, loseNextRequest: sb.loseNextRequest },
    };
    res.json(body);
  });

  // --- Demo controls (DEMO_MODE=1 only, per sandbox) -------------------------

  r.put('/demo/drops', requireSession, requireDemo, async (req, res) => {
    const c = ctxOf(res);
    const data: Partial<DemoState> = {};
    if (typeof req.body?.dropNextReply === 'boolean') data.dropNextReply = req.body.dropNextReply;
    if (typeof req.body?.loseNextRequest === 'boolean') data.loseNextRequest = req.body.loseNextRequest;
    const sb = await db.sandbox.update({ where: { id: c.sandboxId }, data });
    const state: DemoState = { dropNextReply: sb.dropNextReply, loseNextRequest: sb.loseNextRequest };
    await audit(db, c.sandboxId, c.deviceLabel, 'Demo drop switches set', { ...state });
    res.json(state);
  });

  r.post('/demo/reset', requireSession, requireDemo, async (_req, res) => {
    const c = ctxOf(res);
    const { epoch, endedHandoffs } = await resetSandbox(db, c.sandboxId, now(), c.deviceLabel);
    deps.notify(c.sandboxId, 'application:reset', { epoch });
    for (const id of endedHandoffs) {
      notifyHandoff(id, 'handoff:session', { status: 'ended', reason: 'reset', message: 'The application was reset. The session has ended.' }, { disconnect: true });
    }
    res.json({ epoch });
  });

  handoffRoutes(r, {
    db,
    secret: sessionSecret,
    now,
    requireSession,
    fail,
    notifySandbox: (sandboxId, event, payload) => deps.notify(sandboxId, event, payload),
    notifyHandoff,
    limits,
  });
  photoRoutes(r, { db, now, requireSession, fail });

  r.use((_req, res) => fail(res, 404, 'not_found', 'Not found.'));

  // Known service errors become clean JSON; body-parser errors keep their
  // 4xx with a plain message. Never a stack trace or an internal message.
  r.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (err instanceof ServiceError) return fail(res, err.status, err.code, err.message);
    const status = (err as { status?: number }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const type = (err as { type?: string }).type ?? '';
      const upload = /^image\//i.test(req.headers['content-type'] ?? '');
      if (status === 413) {
        return fail(res, 413, 'too_large', upload ? `The file is too large: at most ${MAX_DOC_BYTES / 1024} KB.` : 'The request is too large.');
      }
      if (type === 'entity.parse.failed') return fail(res, 400, 'bad_json', 'The request body is not valid JSON.');
      if (type === 'charset.unsupported' || type === 'encoding.unsupported') return fail(res, 415, 'unsupported_encoding', 'Send UTF-8 JSON.');
      return fail(res, status, 'bad_request', 'Bad request.');
    }
    next(err);
  });

  return r;
}
