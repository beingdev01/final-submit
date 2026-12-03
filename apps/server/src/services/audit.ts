import type { Prisma } from '@prisma/client';
import type { AuditEntry } from '../../../../shared/api.ts';
import { istTime } from '../../../../shared/time.ts';
import type { Db, DbOrTx } from './db-types.ts';

/** Append-only: there is deliberately no update or delete function here. */
export async function audit(
  db: DbOrTx,
  sandboxId: string,
  actor: string,
  action: string,
  detail?: Prisma.InputJsonValue,
  at?: Date,
): Promise<void> {
  await db.auditLog.create({ data: { sandboxId, actor, action, detail, ...(at ? { at } : {}) } });
}

export async function recentAudit(db: Db, sandboxId: string, limit = 25): Promise<AuditEntry[]> {
  const rows = await db.auditLog.findMany({
    where: { sandboxId },
    orderBy: { id: 'desc' },
    take: limit,
  });
  return rows.map((r) => ({
    at: istTime(r.at),
    actor: r.actor,
    action: r.action,
    detail: r.detail === null ? null : typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail),
  }));
}
