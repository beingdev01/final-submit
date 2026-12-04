import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { DeviceLabel } from '../../../../shared/api.ts';
import { maskMobile } from '../../../../shared/form.ts';
import { audit } from './audit.ts';
import type { Db, Tx } from './db-types.ts';
import { hmac, newApplicationNo, newOtp, newToken, safeEqualHex } from './ids.ts';
import {
  DEADLINE_MS,
  MAX_ACTIVE_SANDBOXES,
  SANDBOX_TTL_MS,
  SEED_DOCS,
  SEED_FIELDS,
} from './seed.ts';

export class ServiceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** A new OTP cannot be requested sooner than this after the last one. */
export const OTP_COOLDOWN_MS = 20 * 1000;
export const SESSION_TTL_MS = SANDBOX_TTL_MS;

export async function deleteExpiredSandboxes(db: Db, now: Date): Promise<number> {
  const r = await db.sandbox.deleteMany({ where: { expiresAt: { lt: now } } });
  return r.count;
}

async function writeSeed(tx: Tx, applicationId: string, versionBase: Map<string, number>): Promise<void> {
  for (const [field, value] of Object.entries(SEED_FIELDS)) {
    const version = (versionBase.get(field) ?? 0) + 1;
    await tx.fieldValue.upsert({
      where: { applicationId_field: { applicationId, field } },
      create: { applicationId, field, value, version },
      update: { value, version, updatedByDeviceId: null },
    });
  }
  await tx.document.deleteMany({ where: { applicationId } });
  for (const d of SEED_DOCS) {
    await tx.document.create({
      data: { applicationId, kind: d.kind, mime: d.mime, bytes: d.bytes, size: d.size, sha256: d.sha256 },
    });
  }
}

/** "Try it as Rohit": a private seeded copy of the application for one visitor. */
export async function createSandbox(db: Db, now: Date): Promise<{ sandboxId: string; applicationNo: string }> {
  await deleteExpiredSandboxes(db, now);
  const active = await db.sandbox.count({ where: { expiresAt: { gte: now } } });
  if (active >= MAX_ACTIVE_SANDBOXES) {
    throw new ServiceError(503, 'demo_full', 'The demo is full right now. Please try again in a few minutes.');
  }
  const sandboxId = randomUUID();
  const applicationNo = newApplicationNo();
  await db.$transaction(async (tx) => {
    await tx.sandbox.create({
      data: {
        id: sandboxId,
        applicationNo,
        expiresAt: new Date(now.getTime() + SANDBOX_TTL_MS),
        deadlineAt: new Date(now.getTime() + DEADLINE_MS),
      },
    });
    const applicationId = randomUUID();
    await tx.application.create({ data: { id: applicationId, sandboxId } });
    await writeSeed(tx, applicationId, new Map());
    await audit(tx, sandboxId, 'server', 'Sandbox created from seed', { applicationNo }, now);
  });
  return { sandboxId, applicationNo };
}

/** Demo reset between takes: seed data back, submission, attempts, photo
 * draft, edit log, conflicts and café sessions gone, deadline now + 2 h. Field versions keep
 * counting up so stale devices notice. Returns the café sessions it ended. */
export async function resetSandbox(
  db: Db,
  sandboxId: string,
  now: Date,
  actor: string,
): Promise<{ epoch: number; endedHandoffs: string[] }> {
  return db.$transaction(async (tx) => {
    const app = await tx.application.findUniqueOrThrow({ where: { sandboxId } });
    // Same lock as submit and saves: a reset can never interleave with a submit.
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${app.id} FOR UPDATE`;
    const current = await tx.fieldValue.findMany({ where: { applicationId: app.id } });
    await tx.submission.deleteMany({ where: { applicationId: app.id } });
    await tx.submitAttempt.deleteMany({ where: { applicationId: app.id } });
    await tx.photoDraft.deleteMany({ where: { applicationId: app.id } });
    // A new take starts with no edit history, no conflicts and no screen to resume.
    await tx.edit.deleteMany({ where: { applicationId: app.id } });
    await tx.conflict.deleteMany({ where: { applicationId: app.id } });
    await tx.device.updateMany({
      where: { sandboxId },
      data: { screen: Prisma.DbNull, screenAt: null, pendingCount: 0, pendingSince: null, pendingNote: null },
    });
    const live = await tx.handoff.findMany({ where: { sandboxId, status: { in: ['waiting', 'approved'] } }, select: { id: true } });
    const endedHandoffs = live.map((h) => h.id);
    if (endedHandoffs.length > 0) {
      await tx.handoff.updateMany({
        where: { id: { in: endedHandoffs } },
        data: { status: 'ended', endReason: 'reset', endedAt: now },
      });
    }
    await writeSeed(tx, app.id, new Map(current.map((f) => [f.field, f.version])));
    const updated = await tx.application.update({
      where: { id: app.id },
      data: { status: 'draft', submittedAt: null, currentStep: 1, epoch: { increment: 1 } },
    });
    await tx.sandbox.update({
      where: { id: sandboxId },
      data: {
        deadlineAt: new Date(now.getTime() + DEADLINE_MS),
        dropNextReply: false,
        loseNextRequest: false,
        pairWrongTries: 0,
        pairLockedUntil: null,
      },
    });
    await audit(tx, sandboxId, actor, 'Sandbox reset to seed (demo)', { epoch: updated.epoch, cafeSessionsEnded: endedHandoffs.length }, now);
    return { epoch: updated.epoch, endedHandoffs };
  });
}

export async function issueOtp(
  db: Db,
  secret: string,
  applicationNo: string,
  now: Date,
): Promise<{ otp: string; maskedMobile: string; expiresInSec: number }> {
  const sb = await db.sandbox.findUnique({ where: { applicationNo } });
  if (!sb || sb.expiresAt < now) {
    throw new ServiceError(404, 'unknown_application', 'No application with that number. Check it, or start a new one.');
  }
  if (sb.otpExpiresAt) {
    const sinceIssue = now.getTime() - (sb.otpExpiresAt.getTime() - OTP_TTL_MS);
    if (sinceIssue < OTP_COOLDOWN_MS) {
      const wait = Math.ceil((OTP_COOLDOWN_MS - sinceIssue) / 1000);
      throw new ServiceError(429, 'otp_cooldown', `Wait ${wait} s before requesting a new OTP.`);
    }
  }
  const otp = newOtp();
  await db.sandbox.update({
    where: { id: sb.id },
    data: {
      otpHash: hmac(secret, `${sb.id}:${otp}`),
      otpExpiresAt: new Date(now.getTime() + OTP_TTL_MS),
      otpAttempts: 0,
    },
  });
  await audit(db, sb.id, 'server', 'Demo OTP issued (shown on screen, no SMS sent)', undefined, now);
  return { otp, maskedMobile: maskMobile(SEED_FIELDS.mobile ?? ''), expiresInSec: OTP_TTL_MS / 1000 };
}

export interface NewSession {
  token: string;
  sandboxId: string;
  deviceId: string;
  deviceLabel: DeviceLabel;
  /** The other application whose login on this browser ended (its devices are told). */
  endedElsewhere?: string | null;
}

/** The login this browser already holds (its session cookie), if any. */
export interface PresentedLogin {
  token: string;
  ctx: SessionCtx;
}

/**
 * Log in with the demo OTP.
 *
 * A browser is one device. If it already holds a login to this application
 * (it logged in again without logging out, or its page failed after an
 * earlier OTP), that device is reused and its old login ends now, so the
 * header never lists the same browser twice.
 *
 * An OTP is used up by the login it creates, for everyone else. The browser
 * holding that login (its cookie arrived with the server's yes) may present
 * it again until the OTP expires and gets the same login back: a page that
 * failed after the server said yes does not use up the OTP. (If the yes itself
 * never arrives, neither did the cookie: that browser requests a new OTP.)
 *
 * A login this browser held for ANOTHER application ends too (its cookie is
 * replaced, so nobody can use it again), unless its device last reported
 * changes it had not sent: then it stays listed there, so that application's
 * other devices keep warning about them.
 */
export async function verifyOtp(
  db: Db,
  secret: string,
  args: { applicationNo: string; otp: string; deviceLabel: DeviceLabel; userAgent: string; now: Date; current?: PresentedLogin | null },
): Promise<NewSession> {
  const { now } = args;
  const sb = await db.sandbox.findUnique({ where: { applicationNo: args.applicationNo } });
  if (!sb || sb.expiresAt < now) {
    throw new ServiceError(404, 'unknown_application', 'No application with that number.');
  }
  const otpHash = hmac(secret, `${sb.id}:${args.otp}`);
  const held = args.current?.ctx ?? null;
  const mine = held && held.sandboxId === sb.id ? held : null;
  if (mine?.otpHash && mine.otpUntil && now < mine.otpUntil && safeEqualHex(mine.otpHash, otpHash)) {
    // The same login again, exactly as it was (device and label unchanged).
    return { token: args.current!.token, sandboxId: sb.id, deviceId: mine.deviceId, deviceLabel: mine.deviceLabel };
  }
  if (!sb.otpHash || !sb.otpExpiresAt || sb.otpExpiresAt < now) {
    throw new ServiceError(400, 'otp_expired', 'That OTP has expired. Request a new one.');
  }
  const otpUntil = sb.otpExpiresAt;
  // Consume one attempt atomically BEFORE comparing, so parallel guesses
  // cannot all be checked against the same OTP.
  const claimed = await db.$queryRaw<{ otpHash: string; otpAttempts: number }[]>`
    UPDATE "Sandbox" SET "otpAttempts" = "otpAttempts" + 1
    WHERE id = ${sb.id} AND "otpHash" IS NOT NULL AND "otpAttempts" < ${OTP_MAX_ATTEMPTS}
    RETURNING "otpHash", "otpAttempts"`;
  const claim = claimed[0];
  if (!claim) {
    await db.sandbox.updateMany({ where: { id: sb.id }, data: { otpHash: null, otpExpiresAt: null, otpAttempts: 0 } });
    throw new ServiceError(429, 'otp_locked', 'Too many wrong tries. Request a new OTP.');
  }
  if (!safeEqualHex(claim.otpHash, otpHash)) {
    const left = OTP_MAX_ATTEMPTS - claim.otpAttempts;
    if (left <= 0) {
      await db.sandbox.updateMany({ where: { id: sb.id }, data: { otpHash: null, otpExpiresAt: null, otpAttempts: 0 } });
      throw new ServiceError(429, 'otp_locked', 'Too many wrong tries. Request a new OTP.');
    }
    throw new ServiceError(400, 'otp_wrong', `Wrong OTP. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
  }
  // This browser is already one of this application's devices: stay that device.
  const again = mine ? mine.deviceId : null;
  const elsewhere = held && held.sandboxId !== sb.id ? held : null;
  const deviceId = again ?? randomUUID();
  const token = newToken();
  const userAgent = args.userAgent.slice(0, 300);
  let endedElsewhere: string | null = null;
  await db.$transaction(async (tx) => {
    await tx.sandbox.update({ where: { id: sb.id }, data: { otpHash: null, otpExpiresAt: null, otpAttempts: 0 } });
    if (again) {
      // A fresh login on it: present now, nothing reported yet (its first
      // heartbeat, at once, reports what is waiting). Its screen is kept.
      await tx.device.update({
        where: { id: again },
        data: { label: args.deviceLabel, userAgent, lastSeenAt: now, goneAt: null, pendingCount: 0, pendingSince: null, pendingNote: null, reportedAt: null },
      });
      // Its cookie is replaced by this login's, so nobody can present it again.
      await tx.session.deleteMany({ where: { id: mine!.sessionId } });
    } else {
      await tx.device.create({
        data: { id: deviceId, sandboxId: sb.id, label: args.deviceLabel, userAgent, createdAt: now, lastSeenAt: now },
      });
    }
    if (elsewhere) {
      const d = await tx.device.findUnique({ where: { id: elsewhere.deviceId }, select: { pendingCount: true } });
      if (!d || d.pendingCount === 0) {
        await tx.session.deleteMany({ where: { id: elsewhere.sessionId } });
        await audit(tx, elsewhere.sandboxId, elsewhere.deviceLabel, 'Logged out (this browser logged in to another application)', undefined, now);
        endedElsewhere = elsewhere.sandboxId;
      }
    }
    await tx.session.create({
      data: {
        id: hmac(secret, token),
        sandboxId: sb.id,
        deviceId,
        createdAt: now,
        expiresAt: new Date(Math.min(now.getTime() + SESSION_TTL_MS, sb.expiresAt.getTime())),
        otpHash,
        otpUntil,
      },
    });
    await audit(tx, sb.id, args.deviceLabel, again ? 'Logged in again with demo OTP (same device)' : 'Logged in with demo OTP', undefined, now);
  });
  return { token, sandboxId: sb.id, deviceId, deviceLabel: args.deviceLabel, endedElsewhere };
}

export interface SessionCtx {
  sessionId: string;
  sandboxId: string;
  applicationId: string;
  applicationNo: string;
  deviceId: string;
  deviceLabel: DeviceLabel;
  /** The OTP that created this login and when it expires (see verifyOtp). */
  otpHash: string | null;
  otpUntil: Date | null;
}

export async function lookupSession(db: Db, secret: string, token: string, now: Date): Promise<SessionCtx | null> {
  if (!token || token.length > 100) return null;
  const s = await db.session.findUnique({
    where: { id: hmac(secret, token) },
    include: { device: true, sandbox: { include: { application: true } } },
  });
  if (!s || s.expiresAt < now || s.sandbox.expiresAt < now || !s.sandbox.application) return null;
  return {
    sessionId: s.id,
    sandboxId: s.sandboxId,
    applicationId: s.sandbox.application.id,
    applicationNo: s.sandbox.applicationNo,
    deviceId: s.deviceId,
    deviceLabel: s.device.label as DeviceLabel,
    otpHash: s.otpHash,
    otpUntil: s.otpUntil,
  };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.session.deleteMany({ where: { id: sessionId } });
}
