import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { inject } from 'vitest';
import { canonicalSnapshot, type FormSnapshot } from '../../../shared/form.ts';
import { loadSnapshot } from '../src/services/application.ts';
import { createSandbox, issueOtp, verifyOtp } from '../src/services/sandbox.ts';
import { sha256Hex } from '../src/services/submit.ts';

export const SECRET = 'test-secret-'.padEnd(64, 'x');

export function testDb(): PrismaClient | null {
  const url = inject('testDatabaseUrl');
  return url ? new PrismaClient({ datasourceUrl: url }) : null;
}

/** The values a visitor types into Rohit's seeded-empty fields. */
export const FILL: Record<string, string> = {
  lastExamPercent: '78.4',
  annualIncome: '180000',
  ifsc: 'DEMO0004821',
};

export const PHOTO_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** A logged-in sandbox with every field filled and a photo attached. */
export async function readySandbox(db: PrismaClient, now = new Date()) {
  const { sandboxId, applicationNo } = await createSandbox(db, now);
  const { otp } = await issueOtp(db, SECRET, applicationNo, now);
  const s = await verifyOtp(db, SECRET, { applicationNo, otp, deviceLabel: 'Phone', userAgent: 'vitest', now });
  const app = await db.application.findUniqueOrThrow({ where: { sandboxId } });
  for (const [field, value] of Object.entries(FILL)) {
    await db.fieldValue.update({ where: { applicationId_field: { applicationId: app.id, field } }, data: { value } });
  }
  await db.document.create({
    data: { applicationId: app.id, kind: 'photo', mime: 'image/png', bytes: PHOTO_PNG, size: PHOTO_PNG.length, sha256: sha256Hex('photo') },
  });
  const snapshot = await loadSnapshot(db, app.id);
  return {
    sandboxId,
    applicationNo,
    applicationId: app.id,
    deviceId: s.deviceId,
    token: s.token,
    snapshot,
    hash: hashOf(snapshot),
  };
}

export function hashOf(s: FormSnapshot): string {
  return sha256Hex(canonicalSnapshot(s));
}

export const newIntent = () => randomUUID();
