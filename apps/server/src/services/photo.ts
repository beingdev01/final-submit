// The passport photo while it is being cropped. The working copy and the crop
// box live on the server so another device restores the same box, zoom and
// size readout. The final <= 20 KB JPEG is an ordinary Document ("photo").

import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { CropBox, CropReadout, PhotoDraftMeta } from '../../../../shared/api.ts';
import { PHOTO_WORKING_MAX_BYTES } from '../../../../shared/form.ts';
import { istTime } from '../../../../shared/time.ts';
import { assertEditable, sniffImage } from './application.ts';
import { audit } from './audit.ts';
import type { Db } from './db-types.ts';
import { ServiceError } from './sandbox.ts';

interface Ctx {
  sandboxId: string;
  applicationId: string;
  deviceId: string;
  deviceLabel: string;
}

const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function parseCrop(raw: unknown, width: number, height: number): CropBox | null {
  const c = raw as Partial<CropBox> | null;
  if (!c || typeof c !== 'object') return null;
  if (!finite(c.w, 8, width) || !finite(c.h, 8, height)) return null;
  if (!finite(c.x, 0, width - c.w + 0.5) || !finite(c.y, 0, height - c.h + 0.5)) return null;
  if (!finite(c.zoom, 1, 20)) return null;
  return { x: c.x, y: c.y, w: c.w, h: c.h, zoom: c.zoom };
}

export function parseReadout(raw: unknown): CropReadout | null {
  const r = raw as Partial<CropReadout> | null;
  if (!r || typeof r !== 'object') return null;
  if (!finite(r.firstBytes, 1, 5_000_000) || !finite(r.finalBytes, 1, 5_000_000)) return null;
  if (!finite(r.quality, 0.05, 1) || !finite(r.scale, 0.05, 1)) return null;
  return { firstBytes: r.firstBytes, finalBytes: r.finalBytes, quality: r.quality, scale: r.scale };
}

export async function photoMeta(db: Db, applicationId: string): Promise<PhotoDraftMeta> {
  const d = await db.photoDraft.findUnique({
    where: { applicationId },
    select: { sha256: true, size: true, width: true, height: true, crop: true, updatedAt: true },
  });
  if (!d) return { working: null, crop: null, readout: null, updatedAt: null };
  const stored = (d.crop ?? null) as { box?: unknown; readout?: unknown } | null;
  return {
    working: { sha256: d.sha256, size: d.size, width: d.width, height: d.height },
    crop: stored ? parseCrop(stored.box, d.width, d.height) : null,
    readout: stored ? parseReadout(stored.readout) : null,
    updatedAt: istTime(d.updatedAt),
  };
}

export async function saveWorking(
  db: Db,
  ctx: Ctx,
  bytes: Uint8Array<ArrayBuffer>,
  width: number,
  height: number,
  now: Date,
): Promise<PhotoDraftMeta> {
  const mime = sniffImage(bytes);
  if (!mime) throw new ServiceError(415, 'not_an_image', 'Upload a JPEG, PNG or WebP image.');
  if (bytes.byteLength > PHOTO_WORKING_MAX_BYTES) throw new ServiceError(413, 'too_large', 'The working copy can be at most 400 KB.');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width > 4000 || height > 4000) {
    throw new ServiceError(400, 'bad_size', 'Send the working copy size as ?w=&h= (8–4000 px).');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
    await assertEditable(tx, ctx.applicationId);
    const existing = await tx.photoDraft.findUnique({ where: { applicationId: ctx.applicationId }, select: { sha256: true } });
    if (existing?.sha256 === sha256) return; // the same image again (a retry): keep its crop
    const data = { mime, bytes, size: bytes.byteLength, sha256, width, height, updatedByDeviceId: ctx.deviceId, updatedAt: now };
    await tx.photoDraft.upsert({
      where: { applicationId: ctx.applicationId },
      create: { applicationId: ctx.applicationId, ...data },
      // A new photo starts with no crop box.
      update: { ...data, crop: Prisma.DbNull },
    });
    await audit(tx, ctx.sandboxId, ctx.deviceLabel, 'Photo working copy saved for cropping', { size: bytes.byteLength, width, height }, now);
  });
  return photoMeta(db, ctx.applicationId);
}

export async function saveCrop(
  db: Db,
  ctx: Ctx,
  body: { workingSha256?: unknown; crop?: unknown; readout?: unknown },
  now: Date,
): Promise<PhotoDraftMeta> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
    await assertEditable(tx, ctx.applicationId);
    const d = await tx.photoDraft.findUnique({ where: { applicationId: ctx.applicationId }, select: { sha256: true, width: true, height: true } });
    if (!d) throw new ServiceError(404, 'no_working_copy', 'Choose a photo first.');
    if (body.workingSha256 !== d.sha256) {
      throw new ServiceError(409, 'stale_working_copy', 'This crop belongs to an older photo. Reopen the photo to crop it again.');
    }
    const box = parseCrop(body.crop, d.width, d.height);
    const readout = body.readout === undefined || body.readout === null ? null : parseReadout(body.readout);
    if (!box || (body.readout && !readout)) throw new ServiceError(400, 'bad_crop', 'The crop box is outside the photo.');
    await tx.photoDraft.update({
      where: { applicationId: ctx.applicationId },
      data: { crop: { box, readout } as unknown as Prisma.InputJsonObject, updatedByDeviceId: ctx.deviceId, updatedAt: now },
    });
  });
  return photoMeta(db, ctx.applicationId);
}

export async function getWorking(db: Db, applicationId: string) {
  return db.photoDraft.findUnique({ where: { applicationId }, select: { mime: true, bytes: true, sha256: true } });
}
