// The photo crop draft: working copy plus crop box, shared across devices.
import express from 'express';
import type { RequestHandler, Response, Router } from 'express';
import { PHOTO_WORKING_MAX_BYTES } from '../../../../shared/form.ts';
import type { Db } from '../services/db-types.ts';
import { getWorking, photoMeta, saveCrop, saveWorking } from '../services/photo.ts';
import type { SessionCtx } from '../services/sandbox.ts';

export function photoRoutes(
  r: Router,
  d: { db: Db; now: () => Date; requireSession: RequestHandler; fail: (res: Response, status: number, error: string, message: string) => void },
): void {
  const { db, now } = d;
  const ctxOf = (res: Response) => res.locals.ctx as SessionCtx;

  r.get('/application/photo', d.requireSession, async (_req, res) => {
    res.json(await photoMeta(db, ctxOf(res).applicationId));
  });

  r.get('/application/photo/working', d.requireSession, async (_req, res) => {
    const w = await getWorking(db, ctxOf(res).applicationId);
    if (!w) return d.fail(res, 404, 'not_found', 'No photo is being cropped.');
    res.set({
      'Content-Type': w.mime,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
      ETag: `"${w.sha256}"`,
    });
    res.send(Buffer.from(w.bytes));
  });

  r.put(
    '/application/photo/working',
    d.requireSession,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: PHOTO_WORKING_MAX_BYTES }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return d.fail(res, 400, 'empty', 'The file was empty.');
      const meta = await saveWorking(db, ctxOf(res), new Uint8Array(req.body), Number(req.query.w), Number(req.query.h), now());
      res.json(meta);
    },
  );

  r.put('/application/photo/crop', d.requireSession, async (req, res) => {
    res.json(await saveCrop(db, ctxOf(res), req.body ?? {}, now()));
  });
}
