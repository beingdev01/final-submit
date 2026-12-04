// Sync routes: the edit log, conflict choices, device heartbeats and presence.
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { ApplicationChanged, EditOp, FieldEdit, SaveFieldsResponse } from '../../../../shared/api.ts';
import { istTime } from '../../../../shared/time.ts';
import type { Db } from '../services/db-types.ts';
import { isUuid } from '../services/ids.ts';
import type { SessionCtx } from '../services/sandbox.ts';
import { ServiceError } from '../services/sandbox.ts';
import { devicesView, heartbeat, isVersion, parseEdits, parseHeartbeat, resolveConflict, saveEdits, MAX_EDITS_PER_SYNC, type IncomingEdit } from '../services/sync.ts';
import type { Notify } from './api.ts';

/** Up to 500 edits (the client also splits batches at 256 KB). */
export const EDITS_BODY_LIMIT = '512kb';
const json = express.json({ limit: '64kb' });

/**
 * Mounted BEFORE the API's shared JSON parser: every route here brings its
 * own, so the edits route can take a bigger body without any path matching.
 */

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

  async function sync(req: Request, res: Response, epoch: number, ops: IncomingEdit[]) {
    const c = ctxOf(res);
    const at = now();
    const out = await saveEdits(db, c, epoch, ops, at);
    if (Object.keys(out.changed).length > 0 || out.conflictsChanged) {
      const payload: ApplicationChanged = {
        fields: out.changed,
        by: c.deviceLabel,
        byDeviceId: c.deviceId,
        at: istTime(at),
        conflicts: out.response.conflicts,
        closedConflicts: out.response.closedConflicts,
      };
      d.notify(c.sandboxId, 'application:changed', payload, except(req));
    }
    return out.response;
  }

  r.post('/application/edits', d.requireSession, express.json({ limit: EDITS_BODY_LIMIT }), async (req, res) => {
    const { epoch, edits } = parseEdits(req.body, now());
    res.json(await sync(req, res, epoch, edits));
  });

  // The M1/M2 save call, for a tab that still runs an older build while a
  // deploy rolls out: its edits go through the same log (fresh ids).
  r.patch('/application/fields', d.requireSession, json, async (req, res) => {
    const edits = req.body?.edits as FieldEdit[] | undefined;
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > MAX_EDITS_PER_SYNC) {
      throw new ServiceError(400, 'bad_request', 'Expected { edits: [...] }.');
    }
    const app = await db.application.findUniqueOrThrow({ where: { id: ctxOf(res).applicationId }, select: { epoch: true } });
    const ops: EditOp[] = edits.map((e) => ({
      id: randomUUID(),
      field: String(e?.field ?? ''),
      value: typeof e?.value === 'string' ? e.value : '',
      baseVersion: isVersion(e?.baseVersion) ? Math.max(0, e.baseVersion) : 0,
      madeAt: now().getTime(),
      offline: false,
    }));
    const out = await sync(req, res, app.epoch, ops);
    // Its old contract: a refused edit was a 400, and that build keeps the
    // edit pending (it shows the error) instead of dropping it.
    if (out.results.some((x) => x.outcome === 'invalid')) {
      throw new ServiceError(400, 'invalid_edit', 'A change was refused: not a valid field, read-only, or too long.');
    }
    const body: SaveFieldsResponse = { fields: out.fields, savedAt: out.savedAt };
    res.json(body);
  });

  r.post('/application/conflicts/:id/resolve', d.requireSession, json, async (req, res) => {
    const c = ctxOf(res);
    const at = now();
    const id = String(req.params.id);
    if (!isUuid(id)) throw new ServiceError(404, 'not_found', 'No such conflict.');
    const out = await resolveConflict(db, c, id, req.body, at);
    const payload: ApplicationChanged = {
      fields: out.changed,
      by: c.deviceLabel,
      byDeviceId: c.deviceId,
      at: istTime(at),
      conflicts: out.response.conflicts,
      closedConflicts: out.response.closedConflicts,
    };
    d.notify(c.sandboxId, 'application:changed', payload, except(req));
    res.json(out.response);
  });

  r.post('/devices/heartbeat', d.requireSession, json, async (req, res) => {
    const c = ctxOf(res);
    const at = now();
    if (await heartbeat(db, c, parseHeartbeat(req.body, at), at)) d.notify(c.sandboxId, 'devices:changed', {}, except(req));
    res.json(await devicesView(db, c, at));
  });

  r.get('/devices', d.requireSession, async (_req, res) => {
    res.json(await devicesView(db, ctxOf(res), now()));
  });
}
