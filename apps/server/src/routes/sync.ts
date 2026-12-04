// Sync routes: the edit log, conflict choices, device heartbeats and presence.
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { ApplicationChanged, EditOp, FieldEdit, SaveFieldsResponse } from '../../../../shared/api.ts';
import { istTime } from '../../../../shared/time.ts';
import type { Db } from '../services/db-types.ts';
import type { SessionCtx } from '../services/sandbox.ts';
import { ServiceError } from '../services/sandbox.ts';
import { devicesView, heartbeat, parseEdits, parseHeartbeat, resolveConflict, saveEdits, MAX_EDITS_PER_SYNC } from '../services/sync.ts';
import type { Notify } from './api.ts';

/** Up to 500 edits of up to 500 characters each. */
export const EDITS_BODY_LIMIT = '512kb';

export function syncRoutes(
  r: Router,
  d: { db: Db; now: () => Date; requireSession: RequestHandler; notify: Notify },
): void {
  const { db, now } = d;
  const ctxOf = (res: Response) => res.locals.ctx as SessionCtx;
  /** The tab that caused a change learns from its reply; push to the others. */
  const except = (req: Request) => {
    const id = req.get('X-Socket-Id');
    return id && id.length <= 64 ? id : undefined;
  };

  async function sync(req: Request, res: Response, epoch: number, ops: EditOp[]) {
    const c = ctxOf(res);
    const at = now();
    const out = await saveEdits(db, c, epoch, ops, at);
    if (Object.keys(out.changed).length > 0 || out.conflictsChanged) {
      const payload: ApplicationChanged = { fields: out.changed, by: c.deviceLabel, byDeviceId: c.deviceId, at: istTime(at), conflicts: out.response.conflicts };
      d.notify(c.sandboxId, 'application:changed', payload, except(req));
    }
    return out.response;
  }

  r.post('/application/edits', d.requireSession, express.json({ limit: EDITS_BODY_LIMIT }), async (req, res) => {
    const { epoch, edits } = parseEdits(req.body);
    res.json(await sync(req, res, epoch, edits));
  });

  // The M1/M2 save call, for a tab that still runs an older build while a
  // deploy rolls out: its edits go through the same log (fresh ids).
  r.patch('/application/fields', d.requireSession, async (req, res) => {
    const edits = req.body?.edits as FieldEdit[] | undefined;
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > MAX_EDITS_PER_SYNC) {
      throw new ServiceError(400, 'bad_request', 'Expected { edits: [...] }.');
    }
    const app = await db.application.findUniqueOrThrow({ where: { id: ctxOf(res).applicationId }, select: { epoch: true } });
    const ops: EditOp[] = edits.map((e) => ({
      id: randomUUID(),
      field: String(e?.field ?? ''),
      value: typeof e?.value === 'string' ? e.value : '',
      baseVersion: Number.isInteger(e?.baseVersion) ? e.baseVersion : 0,
      madeAt: now().getTime(),
      offline: false,
    }));
    const out = await sync(req, res, app.epoch, ops);
    const body: SaveFieldsResponse = { fields: out.fields, savedAt: out.savedAt };
    res.json(body);
  });

  r.post('/application/conflicts/:id/resolve', d.requireSession, async (req, res) => {
    const c = ctxOf(res);
    const at = now();
    const out = await resolveConflict(db, c, String(req.params.id).slice(0, 64), req.body, at);
    const payload: ApplicationChanged = { fields: out.changed, by: c.deviceLabel, byDeviceId: c.deviceId, at: istTime(at), conflicts: out.response.conflicts };
    d.notify(c.sandboxId, 'application:changed', payload, except(req));
    res.json(out.response);
  });

  r.post('/devices/heartbeat', d.requireSession, async (req, res) => {
    const c = ctxOf(res);
    const at = now();
    if (await heartbeat(db, c, parseHeartbeat(req.body, at), at)) d.notify(c.sandboxId, 'devices:changed', {}, except(req));
    res.json(await devicesView(db, c, at));
  });

  r.get('/devices', d.requireSession, async (_req, res) => {
    res.json(await devicesView(db, ctxOf(res), now()));
  });
}
