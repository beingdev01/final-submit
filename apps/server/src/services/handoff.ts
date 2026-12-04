// Café handoff: a print-only, masked, 15-minute, revocable view of one
// application for a cyber café PC, approved on the student's phone.
//
//   1. The café page creates a pairing (no login): a 6-digit code, valid for
//      2 minutes, and a bearer token kept in that tab's sessionStorage.
//   2. The student's phone opens /pair/<code> (QR) or types the code, sees the
//      café's name, the scope and a masked preview, and approves.
//   3. The café sees every step locked except Print. Print data can be
//      fetched once; the session ends after printing, on revoke, or 15 minutes
//      after approval, whichever comes first.
//
// Every café request is checked here, on the server. The socket push only
// updates screens faster; it is never what enforces an end.

import { randomUUID } from 'node:crypto';
import { Prisma, type Handoff } from '@prisma/client';
import type {
  CafeProjection,
  CafeSession,
  HandoffEndReason,
  HandoffPreview,
  HandoffSummary,
} from '../../../../shared/api.ts';
import { CAFE_SCOPE_TEXT } from '../../../../shared/api.ts';
import { formatReceiptNo } from '../../../../shared/form.ts';
import { formatIstHm, istTime } from '../../../../shared/time.ts';
import { loadSnapshot } from './application.ts';
import { audit } from './audit.ts';
import { cafeProjection } from './cafe-view.ts';
import type { Db, DbOrTx } from './db-types.ts';
import { hmac, newOtp, newToken } from './ids.ts';
import { ServiceError, type SessionCtx } from './sandbox.ts';

export const CODE_TTL_MS = 2 * 60 * 1000;
export const SESSION_MS = 15 * 60 * 1000;
export const PAIR_MAX_WRONG = 5;
/** As long as a code lives: after 5 wrong codes, every code that exists right
 * now is dead for this application before it can try again. */
export const PAIR_LOCK_MS = CODE_TTL_MS;
const MAX_WAITING = 300;
const UNBOUND_TTL_MS = 60 * 60 * 1000;

const codeHash = (secret: string, code: string) => hmac(secret, `pair:${code}`);
const tokenHash = (secret: string, token: string) => hmac(secret, `cafe:${token}`);
const secondsLeft = (until: Date | null, now: Date) => (until ? Math.max(0, Math.ceil((until.getTime() - now.getTime()) / 1000)) : 0);
const cafeActor = (h: Pick<Handoff, 'cafeName'>) => `Café: ${h.cafeName}`;

/** Pairing is locked for this application, so no code was compared: not a guess. */
export class PairLocked extends ServiceError {}

export function normalizeCafeName(raw: unknown): string | null {
  // eslint-disable-next-line no-control-regex
  const v = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return v.length >= 2 && v.length <= 40 ? v : null;
}

const END_MESSAGES: Record<HandoffEndReason, string> = {
  printed: 'Printed. The session has ended.',
  revoked: 'The student revoked access from their phone.',
  expired: 'The 15 minutes are over. The session has ended.',
  declined: 'The student did not allow this PC.',
  closed: 'The session was ended.',
  reset: 'The application was reset. The session has ended.',
  code_expired: 'This code expired before it was approved.',
  unknown: 'This session no longer exists.',
};

// --- Lifecycle ---------------------------------------------------------------

/** Ends a pairing or session whose time is up. The status condition makes the
 * write happen once, so the audit line is written once. */
async function settle(db: Db, h: Handoff, now: Date): Promise<Handoff> {
  if (h.status === 'waiting' && h.codeExpiresAt <= now) {
    await db.handoff.updateMany({
      where: { id: h.id, status: 'waiting' },
      data: { status: 'ended', endReason: 'code_expired', endedAt: h.codeExpiresAt },
    });
    return db.handoff.findUniqueOrThrow({ where: { id: h.id } });
  }
  if (h.status === 'approved' && h.expiresAt && h.expiresAt <= now) {
    const r = await db.handoff.updateMany({
      where: { id: h.id, status: 'approved' },
      data: { status: 'ended', endReason: 'expired', endedAt: h.expiresAt },
    });
    if (r.count === 1 && h.sandboxId) {
      await audit(db, h.sandboxId, 'server', `Café session ended: 15 minutes are over (${h.cafeName})`, { handoffId: h.id }, now);
    }
    return db.handoff.findUniqueOrThrow({ where: { id: h.id } });
  }
  return h;
}

export async function createHandoff(
  db: Db,
  secret: string,
  cafeName: string,
  now: Date,
): Promise<{ handoff: Handoff; token: string; code: string }> {
  await db.handoff.updateMany({
    where: { status: 'waiting', codeExpiresAt: { lte: now } },
    data: { status: 'ended', endReason: 'code_expired', endedAt: now },
  });
  await db.handoff.deleteMany({ where: { sandboxId: null, createdAt: { lt: new Date(now.getTime() - UNBOUND_TTL_MS) } } });
  const waiting = await db.handoff.count({ where: { status: 'waiting' } });
  if (waiting >= MAX_WAITING) {
    throw new ServiceError(503, 'cafe_busy', 'Too many cafés are pairing right now. Try again in a minute.');
  }
  for (let i = 0; i < 5; i++) {
    const code = newOtp();
    const token = newToken();
    try {
      const handoff = await db.handoff.create({
        data: {
          id: randomUUID(),
          codeHash: codeHash(secret, code),
          cafeTokenHash: tokenHash(secret, token),
          cafeName,
          createdAt: now,
          codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
        },
      });
      return { handoff, token, code };
    } catch (err) {
      // The partial unique index: this code is on another café screen. New code.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
      throw err;
    }
  }
  throw new ServiceError(503, 'cafe_busy', 'Could not make a pairing code. Try again.');
}

// --- Café side (bearer token) ------------------------------------------------

export async function handoffByToken(db: Db, secret: string, token: string, now: Date): Promise<Handoff | null> {
  if (!token || token.length > 100) return null;
  const h = await db.handoff.findUnique({ where: { cafeTokenHash: tokenHash(secret, token) } });
  return h ? settle(db, h, now) : null;
}

export function cafeSession(h: Handoff | null, now: Date): CafeSession {
  if (!h) return { status: 'ended', reason: 'unknown', message: END_MESSAGES.unknown };
  if (h.status === 'waiting') return { status: 'waiting', cafeName: h.cafeName, codeSecondsLeft: secondsLeft(h.codeExpiresAt, now) };
  if (h.status === 'approved' && h.expiresAt) {
    return {
      status: 'approved',
      cafeName: h.cafeName,
      approvedBy: h.approvedBy ?? 'Phone',
      expiresAt: istTime(h.expiresAt),
      secondsLeft: secondsLeft(h.expiresAt, now),
      printUsed: h.printFetchedAt !== null,
    };
  }
  const reason = (h.endReason ?? 'closed') as HandoffEndReason;
  return { status: 'ended', reason, message: END_MESSAGES[reason] ?? END_MESSAGES.closed };
}

function requireActive(h: Handoff | null, now: Date): Handoff & { sandboxId: string } {
  if (!h || h.status !== 'approved' || !h.sandboxId || !h.expiresAt || h.expiresAt <= now) {
    const s = cafeSession(h, now);
    throw new ServiceError(401, 'handoff_ended', s.status === 'ended' ? s.message : 'This PC has not been approved yet.');
  }
  return h as Handoff & { sandboxId: string };
}

async function projectionFor(db: DbOrTx, sandboxId: string): Promise<CafeProjection> {
  const app = await db.application.findUniqueOrThrow({
    where: { sandboxId },
    include: { sandbox: true, submission: true },
  });
  return cafeProjection({
    applicationNo: app.sandbox.applicationNo,
    snapshot: await loadSnapshot(db, app.id),
    status: app.status === 'submitted' ? 'submitted' : 'draft',
    receiptNo: app.submission ? formatReceiptNo(app.submission.receiptSeq) : null,
    submittedAt: app.submission ? istTime(app.submission.submittedAt) : null,
  });
}

/** The masked overview on the café screen (repeatable while the session lasts). */
export async function cafeView(db: Db, h: Handoff | null, now: Date): Promise<{ handoff: Handoff; view: CafeProjection }> {
  const active = requireActive(h, now);
  if (!active.viewedAt) {
    const r = await db.handoff.updateMany({ where: { id: active.id, viewedAt: null }, data: { viewedAt: now } });
    if (r.count === 1) await audit(db, active.sandboxId, cafeActor(active), 'Café opened the masked view', { handoffId: active.id }, now);
  }
  return { handoff: active, view: await projectionFor(db, active.sandboxId) };
}

/** The print data: handed out ONCE per session. */
export async function cafePrint(db: Db, h: Handoff | null, now: Date): Promise<{ handoff: Handoff; view: CafeProjection }> {
  const active = requireActive(h, now);
  const r = await db.handoff.updateMany({
    where: { id: active.id, status: 'approved', printFetchedAt: null, expiresAt: { gt: now } },
    data: { printFetchedAt: now },
  });
  if (r.count !== 1) throw new ServiceError(410, 'print_used', 'The print data was already sent once. Ask the student to approve a new session.');
  await audit(db, active.sandboxId, cafeActor(active), 'Café fetched the print data (once)', { handoffId: active.id }, now);
  return { handoff: active, view: await projectionFor(db, active.sandboxId) };
}

/** afterprint (or "End session") on the café. "Printed" is only recorded when
 * the print data was actually handed out; the café's word alone is not enough. */
export async function cafeEnd(db: Db, h: Handoff | null, printedClaim: boolean, now: Date): Promise<Handoff | null> {
  if (!h || h.status === 'ended') return h;
  const printed = printedClaim && h.printFetchedAt !== null;
  const r = await db.handoff.updateMany({
    where: { id: h.id, status: { in: ['waiting', 'approved'] } },
    data: {
      status: 'ended',
      endReason: printed ? 'printed' : 'closed',
      endedAt: now,
      ...(printed ? { printedAt: now } : {}),
    },
  });
  if (r.count === 1 && h.sandboxId) {
    await audit(
      db,
      h.sandboxId,
      cafeActor(h),
      printed ? `Printed at the café at ${formatIstHm(now)}; session ended` : 'Café ended the session',
      { handoffId: h.id },
      now,
    );
  }
  return db.handoff.findUnique({ where: { id: h.id } });
}

// --- Phone side (student session) ---------------------------------------------

/**
 * The phone typed (or scanned) a code. Wrong codes count against THIS
 * application, because a bare 6-digit code names no café: the guesser is what
 * can be limited. Each try is claimed atomically before comparing, so parallel
 * guesses cannot all slip through. 5 wrong codes lock pairing for 2 minutes,
 * as long as a code lives, so every code that exists now is dead for this
 * application before it may guess again.
 */
export async function lookupCode(db: Db, secret: string, ctx: SessionCtx, code: string, now: Date): Promise<HandoffPreview> {
  if (!/^\d{6}$/.test(code)) throw new ServiceError(400, 'bad_code', 'Enter the 6-digit code shown on the café screen.');
  const claimed = await db.$queryRaw<{ pairWrongTries: number }[]>`
    UPDATE "Sandbox" SET "pairWrongTries" = "pairWrongTries" + 1
    WHERE id = ${ctx.sandboxId} AND "pairWrongTries" < ${PAIR_MAX_WRONG}
      AND ("pairLockedUntil" IS NULL OR "pairLockedUntil" <= ${now})
    RETURNING "pairWrongTries"`;
  if (claimed.length === 0) {
    const sb = await db.sandbox.findUniqueOrThrow({ where: { id: ctx.sandboxId } });
    const wait = secondsLeft(sb.pairLockedUntil, now);
    throw new PairLocked(429, 'pair_locked', `Too many wrong codes. Pairing is locked for ${Math.max(1, Math.ceil(wait / 60))} min. Ask the café for a new code after that.`);
  }
  const refund = () =>
    db.$executeRaw`UPDATE "Sandbox" SET "pairWrongTries" = GREATEST("pairWrongTries" - 1, 0) WHERE id = ${ctx.sandboxId}`;

  const hash = codeHash(secret, code);
  const recent = await db.handoff.findFirst({
    where: { codeHash: hash, createdAt: { gt: new Date(now.getTime() - 10 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' },
  });
  const h = recent ? await settle(db, recent, now) : null;

  if (h && h.status === 'waiting') {
    await db.sandbox.update({ where: { id: ctx.sandboxId }, data: { pairWrongTries: 0 } });
    await audit(db, ctx.sandboxId, ctx.deviceLabel, `Café pairing code entered (${h.cafeName})`, { handoffId: h.id }, now);
    return {
      handoffId: h.id,
      cafeName: h.cafeName,
      scopeText: CAFE_SCOPE_TEXT,
      durationMin: SESSION_MS / 60_000,
      codeSecondsLeft: secondsLeft(h.codeExpiresAt, now),
      preview: await projectionFor(db, ctx.sandboxId),
    };
  }
  if (h && h.endReason === 'code_expired') {
    await refund(); // a stale QR is not a guess
    throw new ServiceError(410, 'code_expired', 'This code has expired (codes last 2 minutes). Ask the café for a new one.');
  }
  if (h) {
    await refund();
    throw new ServiceError(410, 'code_used', 'This code was already used. Ask the café for a new one.');
  }

  const tries = claimed[0]!.pairWrongTries;
  if (tries >= PAIR_MAX_WRONG) {
    await db.sandbox.update({
      where: { id: ctx.sandboxId },
      data: { pairWrongTries: 0, pairLockedUntil: new Date(now.getTime() + PAIR_LOCK_MS) },
    });
    await audit(db, ctx.sandboxId, ctx.deviceLabel, `${PAIR_MAX_WRONG} wrong café codes: pairing locked for 2 minutes`, undefined, now);
    throw new ServiceError(429, 'pair_locked', `${PAIR_MAX_WRONG} wrong codes. Pairing is locked for 2 min, so no code on any café screen now can be used from this application. Ask the café for a new code after that.`);
  }
  await audit(db, ctx.sandboxId, ctx.deviceLabel, `Wrong café pairing code (${tries} of ${PAIR_MAX_WRONG})`, undefined, now);
  const left = PAIR_MAX_WRONG - tries;
  throw new ServiceError(404, 'wrong_code', `No café is showing that code. Check it and try again (${left} ${left === 1 ? 'try' : 'tries'} left).`);
}

export async function approveHandoff(
  db: Db,
  secret: string,
  ctx: SessionCtx,
  handoffId: string,
  code: string,
  now: Date,
): Promise<Handoff> {
  const expiresAt = new Date(now.getTime() + SESSION_MS);
  const r = await db.handoff.updateMany({
    where: { id: handoffId, codeHash: codeHash(secret, code), status: 'waiting', codeExpiresAt: { gt: now } },
    data: { status: 'approved', sandboxId: ctx.sandboxId, approvedAt: now, approvedBy: ctx.deviceLabel, expiresAt },
  });
  if (r.count !== 1) {
    throw new ServiceError(410, 'code_gone', 'This code is no longer valid (it expired or was used). Ask the café for a new one.');
  }
  const h = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
  await audit(
    db,
    ctx.sandboxId,
    ctx.deviceLabel,
    `Approved café "${h.cafeName}": ${CAFE_SCOPE_TEXT} (until ${formatIstHm(expiresAt)})`,
    { handoffId: h.id },
    now,
  );
  return h;
}

export async function declineHandoff(db: Db, secret: string, ctx: SessionCtx, handoffId: string, code: string, now: Date): Promise<Handoff | null> {
  const r = await db.handoff.updateMany({
    where: { id: handoffId, codeHash: codeHash(secret, code), status: 'waiting' },
    data: { status: 'ended', endReason: 'declined', endedAt: now, sandboxId: ctx.sandboxId },
  });
  if (r.count !== 1) return null;
  const h = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
  await audit(db, ctx.sandboxId, ctx.deviceLabel, `Declined café pairing (${h.cafeName})`, { handoffId: h.id }, now);
  return h;
}

export async function revokeHandoff(db: Db, ctx: SessionCtx, handoffId: string, now: Date): Promise<Handoff | null> {
  const r = await db.handoff.updateMany({
    where: { id: handoffId, sandboxId: ctx.sandboxId, status: 'approved' },
    data: { status: 'ended', endReason: 'revoked', endedAt: now },
  });
  const h = await db.handoff.findFirst({ where: { id: handoffId, sandboxId: ctx.sandboxId } });
  if (r.count === 1 && h) {
    await audit(db, ctx.sandboxId, ctx.deviceLabel, `Revoked café access (${h.cafeName})`, { handoffId: h.id }, now);
  }
  return h;
}

const EVENT_TEXT: Record<HandoffEndReason, string> = {
  printed: 'Session ended after printing',
  revoked: 'Access revoked',
  expired: 'Ended: 15 minutes are over',
  declined: 'Declined on the phone',
  closed: 'Café ended the session',
  reset: 'Ended by a demo reset',
  code_expired: 'Code expired',
  unknown: 'Ended',
};

export function summarize(h: Handoff, now: Date): HandoffSummary {
  const events: HandoffSummary['events'] = [];
  const add = (at: Date | null, text: string) => {
    if (at) events.push({ at: istTime(at), text });
  };
  add(h.approvedAt, `Approved on ${h.approvedBy ?? 'Phone'}: print only, 15 minutes`);
  add(h.viewedAt, 'Café opened the masked view');
  add(h.printFetchedAt, 'Print data sent to the café (once)');
  add(h.printedAt, h.printedAt ? `Printed at ${formatIstHm(h.printedAt)}` : '');
  if (h.status === 'ended' && h.endReason !== 'printed') add(h.endedAt, EVENT_TEXT[(h.endReason ?? 'unknown') as HandoffEndReason] ?? 'Ended');
  events.sort((a, b) => b.at.iso.localeCompare(a.at.iso));
  return {
    id: h.id,
    cafeName: h.cafeName,
    status: h.status === 'approved' ? 'approved' : h.status === 'waiting' ? 'waiting' : 'ended',
    endReason: (h.endReason as HandoffEndReason | null) ?? null,
    expiresAt: h.expiresAt ? istTime(h.expiresAt) : null,
    secondsLeft: h.status === 'approved' ? secondsLeft(h.expiresAt, now) : 0,
    events,
  };
}

export async function listHandoffs(db: Db, sandboxId: string, now: Date): Promise<HandoffSummary[]> {
  const rows = await db.handoff.findMany({ where: { sandboxId }, orderBy: { createdAt: 'desc' }, take: 5 });
  const settled = await Promise.all(rows.map((h) => settle(db, h, now)));
  return settled.map((h) => summarize(h, now));
}
