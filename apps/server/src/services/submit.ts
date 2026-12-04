// Exactly-once Final Submit.
//
// The browser sends an intentId (Idempotency-Key) that it saved in IndexedDB
// BEFORE sending, plus the SHA-256 of the snapshot it showed the student.
// Everything below runs in ONE transaction holding a row lock on the
// application, so concurrent requests are serialised:
//
//   1. Seen this intentId before?        -> replay the recorded answer (same key, same answer)
//   2. Application already submitted?    -> "already_submitted" + the original receipt (409)
//   3. Deadline / open conflict / data mismatch / rules?
//                                        -> "rejected" + reason + the step to fix (422)
//   4. Otherwise                         -> insert Submission (unique applicationId AND
//                                           unique intentId), receipt from a DB sequence (201)
//
// Every attempt that reaches the server is recorded in SubmitAttempt, so
// "what happened to my attempt?" has a true answer even when the reply is lost.

import { createHash, randomUUID } from 'node:crypto';
import type { AttemptStatus, SubmitResult } from '../../../../shared/api.ts';
import {
  canonicalSnapshot,
  fieldDef,
  snapshotDiff,
  validateSnapshot,
  type FormSnapshot,
  type StepNo,
} from '../../../../shared/form.ts';
import { formatIstTime } from '../../../../shared/time.ts';
import { audit } from './audit.ts';
import { loadSnapshot, receiptOf } from './application.ts';
import type { Db, Tx } from './db-types.ts';
import { ServiceError } from './sandbox.ts';

/** The demo scheme's eligibility rule (server-only, like a real portal). */
export const INCOME_LIMIT = 250_000;

export interface SubmitArgs {
  sandboxId: string;
  applicationId: string;
  deviceId: string;
  deviceLabel: string;
  intentId: string;
  hash: string;
  snapshot: FormSnapshot;
  now: Date;
}

export interface SubmitOutcome {
  status: 200 | 201 | 409 | 422;
  result: SubmitResult;
  /** True only when this call created the submission. */
  created: boolean;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

type Rejection = { reason: string; step: StepNo | null; field: string | null };

function checkRules(args: SubmitArgs, server: FormSnapshot, deadlineAt: Date, conflictField: string | null): Rejection | null {
  if (args.now > deadlineAt) {
    return {
      reason: `The deadline (${formatIstTime(deadlineAt)}) has passed. The portal no longer accepts submissions.`,
      step: null,
      field: null,
    };
  }

  // Two devices disagree on a field: the student has not said which value is right.
  if (conflictField) {
    const def = fieldDef(conflictField);
    return {
      reason: `Two devices changed ${def?.label ?? conflictField}. Choose which value is right, then Final Submit again.`,
      step: def?.step ?? null,
      field: conflictField,
    };
  }

  const serverHash = sha256Hex(canonicalSnapshot(server));
  if (serverHash !== args.hash) {
    const diff = snapshotDiff(server, args.snapshot);
    if (diff.length === 0) {
      return { reason: 'The data fingerprint did not match. Review the form and submit again.', step: 6, field: null };
    }
    const first = diff[0]!;
    const names = diff.map((d) => d.label).join(', ');
    return {
      reason:
        `The server's copy differs from this device's in: ${names}. ` +
        'A change may not have reached the server, or another device changed it. Check it and submit again.',
      step: first.step,
      field: first.id,
    };
  }

  const problems = validateSnapshot(server);
  if (problems.length > 0) {
    const p = problems[0]!;
    const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
    return { reason: `${p.label}: ${p.message}${more}`, step: p.step, field: p.field };
  }

  const income = Number(server.fields.annualIncome);
  if (income > INCOME_LIMIT) {
    return {
      reason: `Family income ${rupees(income)} is above this scheme's limit of ${rupees(INCOME_LIMIT)}.`,
      step: 3,
      field: 'annualIncome',
    };
  }
  return null;
}

async function replay(tx: Tx, attempt: {
  outcome: string;
  reason: string | null;
  step: number | null;
  field: string | null;
  applicationId: string;
}): Promise<SubmitOutcome> {
  if (attempt.outcome === 'rejected') {
    return {
      status: 422,
      created: false,
      result: {
        outcome: 'rejected',
        reason: attempt.reason ?? 'Rejected.',
        step: (attempt.step as StepNo | null) ?? null,
        field: attempt.field,
      },
    };
  }
  const sub = await tx.submission.findUnique({ where: { applicationId: attempt.applicationId } });
  if (!sub) {
    // Only possible if a demo reset removed the submission after this attempt.
    throw new ServiceError(409, 'stale_attempt', 'This attempt belongs to an earlier demo take. Reload the page.');
  }
  return attempt.outcome === 'accepted'
    ? { status: 200, created: false, result: { outcome: 'reached', receipt: receiptOf(sub) } }
    : { status: 409, created: false, result: { outcome: 'already_submitted', receipt: receiptOf(sub) } };
}

export async function submitApplication(db: Db, args: SubmitArgs): Promise<SubmitOutcome> {
  const short = args.intentId.slice(0, 8);
  return db.$transaction(
    async (tx) => {
      // Serialise every submit for this application (double-tap, two devices, retries).
      await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${args.applicationId} FOR UPDATE`;

      const prior = await tx.submitAttempt.findUnique({ where: { intentId: args.intentId } });
      if (prior) {
        if (prior.applicationId !== args.applicationId || prior.hash !== args.hash) {
          throw new ServiceError(422, 'idempotency_key_reused', 'This Idempotency-Key was already used for different data.');
        }
        await audit(tx, args.sandboxId, args.deviceLabel, `Final Submit retried (attempt ${short}): same answer as before`, { outcome: prior.outcome }, args.now);
        return replay(tx, prior);
      }

      const app = await tx.application.findUniqueOrThrow({
        where: { id: args.applicationId },
        include: { submission: true, sandbox: true },
      });

      const record = (outcome: string, r?: Rejection) =>
        tx.submitAttempt.create({
          data: {
            intentId: args.intentId,
            applicationId: args.applicationId,
            hash: args.hash,
            outcome,
            reason: r?.reason ?? null,
            step: r?.step ?? null,
            field: r?.field ?? null,
            receivedAt: args.now,
            deviceId: args.deviceId,
            deviceLabel: args.deviceLabel,
          },
        });

      if (app.submission) {
        await record('duplicate');
        const receipt = receiptOf(app.submission);
        await audit(tx, args.sandboxId, args.deviceLabel,
          `Final Submit received (attempt ${short}): already submitted, duplicate prevented`,
          { receipt: receipt.receiptNo }, args.now);
        return { status: 409, created: false, result: { outcome: 'already_submitted', receipt } };
      }

      const server = await loadSnapshot(tx, args.applicationId);
      const conflict = await tx.conflict.findFirst({ where: { applicationId: args.applicationId, status: 'open' }, orderBy: { createdAt: 'asc' } });
      const rejection = checkRules(args, server, app.sandbox.deadlineAt, conflict?.field ?? null);
      if (rejection) {
        await record('rejected', rejection);
        await audit(tx, args.sandboxId, args.deviceLabel, `Final Submit received (attempt ${short}): rejected`, rejection.reason, args.now);
        return { status: 422, created: false, result: { outcome: 'rejected', ...rejection } };
      }

      const sub = await tx.submission.create({
        data: {
          id: randomUUID(),
          applicationId: args.applicationId,
          intentId: args.intentId,
          hash: args.hash,
          submittedAt: args.now,
          deviceId: args.deviceId,
          deviceLabel: args.deviceLabel,
        },
      });
      await tx.application.update({
        where: { id: args.applicationId },
        data: { status: 'submitted', submittedAt: args.now },
      });
      await record('accepted');
      const receipt = receiptOf(sub);
      await audit(tx, args.sandboxId, args.deviceLabel,
        `Final Submit received (attempt ${short}): accepted at ${receipt.submittedAt.time}`,
        { receipt: receipt.receiptNo }, args.now);
      return { status: 201, created: true, result: { outcome: 'reached', receipt } };
    },
    { timeout: 10_000 },
  );
}

/** "What happened to attempt X?" Asked after a lost reply, a reload, or a reconnect. */
export async function attemptStatus(db: Db, applicationId: string, intentId: string): Promise<AttemptStatus> {
  return db.$transaction(async (tx) => {
    const app = await tx.application.findUniqueOrThrow({ where: { id: applicationId }, include: { submission: true } });
    const attempt = await tx.submitAttempt.findUnique({ where: { intentId } });
    if (attempt && attempt.applicationId === applicationId) {
      const r = await replay(tx, attempt);
      return { intent: 'known', epoch: app.epoch, ...r.result };
    }
    return { intent: 'unknown', epoch: app.epoch, receipt: app.submission ? receiptOf(app.submission) : null };
  });
}

/** Atomically consume a demo drop switch. True if it was armed. */
export async function consumeDrop(db: Db, sandboxId: string, which: 'dropNextReply' | 'loseNextRequest'): Promise<boolean> {
  const r = await db.sandbox.updateMany({
    where: { id: sandboxId, [which]: true },
    data: { [which]: false },
  });
  return r.count === 1;
}
