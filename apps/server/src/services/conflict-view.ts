// How an open conflict is shown: the held edit against what the server holds
// now. The "current" side is read live (not copied when the conflict was
// made), so if the field changes again before the student chooses, the
// prompt shows the new value, who wrote it, and when.

import type { ConflictDto, ConflictSide, IstTime } from '../../../../shared/api.ts';
import { istTime } from '../../../../shared/time.ts';
import type { DbOrTx } from './db-types.ts';

/** Who wrote a field's current value, and when they made the change. */
export async function currentSide(
  db: DbOrTx,
  applicationId: string,
  field: string,
): Promise<ConflictSide & { version: number }> {
  const fv = await db.fieldValue.findUnique({ where: { applicationId_field: { applicationId, field } } });
  if (!fv) return { value: '', version: 0, deviceLabel: 'nobody yet', at: istTime(new Date(0)), offline: false };
  const edit = await db.edit.findFirst({
    where: { applicationId, field, resultVersion: fv.version, outcome: { in: ['applied', 'resolved'] } },
    orderBy: { receivedAt: 'desc' },
  });
  if (edit) return { value: fv.value, version: fv.version, deviceLabel: edit.deviceLabel, at: istTime(edit.madeAt), offline: edit.offline };
  const dev = fv.updatedByDeviceId ? await db.device.findUnique({ where: { id: fv.updatedByDeviceId }, select: { label: true } }) : null;
  return {
    value: fv.value,
    version: fv.version,
    deviceLabel: dev?.label ?? 'the original form',
    at: istTime(fv.updatedAt),
    offline: false,
  };
}

/** "Tablet, 23:52 IST" / "Laptop, offline, 23:38 IST" (for logs). */
export function sideText(s: { deviceLabel: string; at: IstTime; offline: boolean }): string {
  return `${s.deviceLabel}, ${s.offline ? 'offline, ' : ''}${s.at.time.slice(0, 5)} IST`;
}

export async function openConflicts(db: DbOrTx, applicationId: string): Promise<ConflictDto[]> {
  const open = await db.conflict.findMany({ where: { applicationId, status: 'open' }, orderBy: { createdAt: 'asc' } });
  const out: ConflictDto[] = [];
  for (const c of open) {
    out.push({
      id: c.id,
      field: c.field,
      held: { value: c.heldValue, deviceLabel: c.heldDeviceLabel, at: istTime(c.heldMadeAt), offline: c.heldOffline },
      current: await currentSide(db, applicationId, c.field),
      mergedOthers: c.mergedOthers,
    });
  }
  return out;
}

/** Conflicts closed in the last 30 minutes. Sent with every open list, so a
 * device that gets an older list late (a push after a newer reply) can tell
 * which of its entries are already settled. */
export async function recentlyClosed(db: DbOrTx, applicationId: string, now: Date): Promise<string[]> {
  const rows = await db.conflict.findMany({
    where: { applicationId, status: 'resolved', resolvedAt: { gt: new Date(now.getTime() - 30 * 60_000) } },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}
