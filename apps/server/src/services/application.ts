import { createHash } from 'node:crypto';
import type { ApplicationDto, DocMeta, FieldEdit, Receipt, SaveFieldsResponse } from '../../../../shared/api.ts';
import {
  DOCS,
  DOC_MAX_BYTES,
  DOC_MIME,
  FIELDS,
  fieldDef,
  formatReceiptNo,
  normalizeValue,
  type DocKind,
  type FormSnapshot,
  type StepNo,
} from '../../../../shared/form.ts';
import { istTime } from '../../../../shared/time.ts';
import { audit } from './audit.ts';
import type { Db, DbOrTx } from './db-types.ts';
import { ServiceError } from './sandbox.ts';

export function receiptOf(s: {
  receiptSeq: number;
  submittedAt: Date;
  deviceLabel: string;
  intentId: string;
}): Receipt {
  return {
    receiptNo: formatReceiptNo(s.receiptSeq),
    submittedAt: istTime(s.submittedAt),
    deviceLabel: s.deviceLabel,
    intentId: s.intentId,
  };
}

export async function getApplicationDto(db: Db, applicationId: string, now: Date): Promise<ApplicationDto> {
  const app = await db.application.findUniqueOrThrow({
    where: { id: applicationId },
    include: {
      sandbox: true,
      fields: true,
      submission: true,
      documents: { select: { kind: true, sha256: true, mime: true, size: true } },
    },
  });
  const fields: ApplicationDto['fields'] = {};
  for (const f of app.fields) fields[f.field] = { value: f.value, version: f.version };
  const documents = Object.fromEntries(DOCS.map((d) => [d.kind, null])) as Record<DocKind, DocMeta | null>;
  for (const d of app.documents) {
    if (d.kind in documents) documents[d.kind as DocKind] = { sha256: d.sha256, mime: d.mime, size: d.size };
  }
  return {
    applicationNo: app.sandbox.applicationNo,
    epoch: app.epoch,
    status: app.status === 'submitted' ? 'submitted' : 'draft',
    currentStep: Math.min(6, Math.max(1, app.currentStep)) as StepNo,
    deadline: { ...istTime(app.sandbox.deadlineAt), passed: app.sandbox.deadlineAt < now },
    fields,
    documents,
    receipt: app.submission ? receiptOf(app.submission) : null,
  };
}

/** The server's own copy of what would be submitted. */
export async function loadSnapshot(db: DbOrTx, applicationId: string): Promise<FormSnapshot> {
  const [fields, docs] = await Promise.all([
    db.fieldValue.findMany({ where: { applicationId } }),
    db.document.findMany({ where: { applicationId }, select: { kind: true, sha256: true } }),
  ]);
  const snap: FormSnapshot = {
    fields: Object.fromEntries(FIELDS.map((f) => [f.id, ''])),
    docs: { photo: '', incomeCert: '', casteCert: '' },
  };
  for (const f of fields) if (f.field in snap.fields) snap.fields[f.field] = f.value;
  for (const d of docs) if (d.kind in snap.docs) snap.docs[d.kind as DocKind] = d.sha256;
  return snap;
}

export async function assertEditable(db: DbOrTx, applicationId: string): Promise<void> {
  const app = await db.application.findUniqueOrThrow({ where: { id: applicationId }, include: { submission: true } });
  if (app.status === 'submitted') {
    const when = app.submission ? istTime(app.submission.submittedAt).time : 'earlier';
    throw new ServiceError(423, 'locked', `Application submitted at ${when}, now locked.`);
  }
}

/**
 * Save field edits. Each accepted edit bumps that field's version.
 * M1 is last-write-wins; baseVersion is recorded so M2 can detect conflicts.
 */
export async function saveFields(
  db: Db,
  ctx: { applicationId: string; deviceId: string },
  edits: FieldEdit[],
  now: Date,
): Promise<SaveFieldsResponse> {
  if (edits.length === 0 || edits.length > FIELDS.length) {
    throw new ServiceError(400, 'bad_edits', 'Send between 1 and all fields.');
  }
  for (const e of edits) {
    const def = fieldDef(e.field);
    if (!def) throw new ServiceError(400, 'unknown_field', `Unknown field: ${String(e.field).slice(0, 40)}`);
    if (def.readOnly) throw new ServiceError(400, 'read_only', `${def.label} cannot be changed.`);
    if (typeof e.value !== 'string' || e.value.length > 500) throw new ServiceError(400, 'bad_value', 'Value too long.');
  }
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
    await assertEditable(tx, ctx.applicationId);
    const out: SaveFieldsResponse['fields'] = {};
    for (const e of edits) {
      const def = fieldDef(e.field)!;
      const value = normalizeValue(def, e.value);
      const row = await tx.fieldValue.upsert({
        where: { applicationId_field: { applicationId: ctx.applicationId, field: e.field } },
        create: { applicationId: ctx.applicationId, field: e.field, value, version: 1, updatedByDeviceId: ctx.deviceId },
        update: { value, version: { increment: 1 }, updatedByDeviceId: ctx.deviceId },
      });
      out[e.field] = { value: row.value, version: row.version };
    }
    return { fields: out, savedAt: istTime(now) };
  });
}

export async function setCurrentStep(db: Db, applicationId: string, step: number): Promise<void> {
  if (!Number.isInteger(step) || step < 1 || step > 6) throw new ServiceError(400, 'bad_step', 'Step must be 1-6.');
  await db.application.update({ where: { id: applicationId }, data: { currentStep: step } });
}

/** Detect the image type from its first bytes; never trust the Content-Type header. */
export function sniffImage(bytes: Uint8Array): (typeof DOC_MIME)[number] | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return 'image/png';
  }
  if (
    b.length >= 12 &&
    String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === 'RIFF' &&
    String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function saveDocument(
  db: Db,
  ctx: { sandboxId: string; applicationId: string; deviceLabel: string },
  kind: DocKind,
  bytes: Uint8Array<ArrayBuffer>,
  now: Date,
): Promise<DocMeta> {
  const mime = sniffImage(bytes);
  if (!mime) throw new ServiceError(415, 'not_an_image', 'Upload a JPEG, PNG or WebP image.');
  if (bytes.byteLength > DOC_MAX_BYTES[kind]) {
    throw new ServiceError(413, 'too_large', `This document can be at most ${DOC_MAX_BYTES[kind] / 1024} KB.`);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
    await assertEditable(tx, ctx.applicationId);
    await tx.document.upsert({
      where: { applicationId_kind: { applicationId: ctx.applicationId, kind } },
      create: { applicationId: ctx.applicationId, kind, mime, bytes, size: bytes.byteLength, sha256 },
      update: { mime, bytes, size: bytes.byteLength, sha256, createdAt: now },
    });
    await audit(tx, ctx.sandboxId, ctx.deviceLabel, `Document uploaded: ${kind}`, { size: bytes.byteLength }, now);
    return { sha256, mime, size: bytes.byteLength };
  });
}

export async function getDocument(db: Db, applicationId: string, kind: DocKind) {
  return db.document.findUnique({ where: { applicationId_kind: { applicationId, kind } } });
}
