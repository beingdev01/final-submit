// Café handoff routes. The café side authenticates with a bearer token from
// its own tab's sessionStorage (never a cookie, so it cannot be ridden by
// CSRF and closing the tab loses it). The phone side uses the student session.
import type { Request, RequestHandler, Response, Router } from 'express';
import type { CafeCreateResponse, CafePrint, CafeViewResponse } from '../../../../shared/api.ts';
import { istTime } from '../../../../shared/time.ts';
import type { Db } from '../services/db-types.ts';
import {
  CODE_TTL_MS,
  approveHandoff,
  cafeEnd,
  cafePrint,
  cafeSession,
  cafeView,
  createHandoff,
  declineHandoff,
  handoffByToken,
  listHandoffs,
  lookupCode,
  normalizeCafeName,
  revokeHandoff,
  summarize,
} from '../services/handoff.ts';
import { isUuid } from '../services/ids.ts';
import type { SessionCtx } from '../services/sandbox.ts';

/** Push to the café tab(s) of one handoff; optionally drop their sockets after. */
export type NotifyHandoff = (handoffId: string, event: string, payload: unknown, opts?: { disconnect?: boolean }) => void;
export type NotifySandbox = (sandboxId: string, event: string, payload: unknown) => void;

export interface HandoffRouteDeps {
  db: Db;
  secret: string;
  now: () => Date;
  requireSession: RequestHandler;
  fail: (res: Response, status: number, error: string, message: string) => void;
  notifySandbox: NotifySandbox;
  notifyHandoff: NotifyHandoff;
}

function bearer(req: Request): string {
  const h = req.get('authorization') ?? '';
  return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '';
}

export function handoffRoutes(r: Router, d: HandoffRouteDeps): void {
  const { db, secret, now } = d;
  const ctxOf = (res: Response) => res.locals.ctx as SessionCtx;
  const cafeHandoff = (req: Request) => handoffByToken(db, secret, bearer(req), now());

  // --- Café PC (no login) ---------------------------------------------------

  r.post('/cafe/handoffs', async (req, res) => {
    const cafeName = normalizeCafeName(req.body?.cafeName);
    if (!cafeName) return d.fail(res, 400, 'bad_cafe_name', 'Enter the café name (2 to 40 characters).');
    const { token, code } = await createHandoff(db, secret, cafeName, now());
    const body: CafeCreateResponse = { token, code, cafeName, codeSecondsLeft: CODE_TTL_MS / 1000 };
    res.status(201).json(body);
  });

  // Polled every 3 s by the café. Always 200: an ended session is a state, not an error.
  r.get('/cafe/session', async (req, res) => {
    res.json(cafeSession(await cafeHandoff(req), now()));
  });

  r.get('/cafe/view', async (req, res) => {
    const t = now();
    const { handoff, view } = await cafeView(db, await cafeHandoff(req), t);
    if (handoff.sandboxId) d.notifySandbox(handoff.sandboxId, 'handoff:changed', {});
    const body: CafeViewResponse = { session: cafeSession(handoff, t), view };
    res.json(body);
  });

  r.post('/cafe/print', async (req, res) => {
    const t = now();
    const { handoff, view } = await cafePrint(db, await cafeHandoff(req), t);
    if (handoff.sandboxId) d.notifySandbox(handoff.sandboxId, 'handoff:changed', {});
    const body: CafePrint = { cafeName: handoff.cafeName, fetchedAt: istTime(t), view };
    res.json(body);
  });

  r.post('/cafe/end', async (req, res) => {
    const t = now();
    const h = await cafeEnd(db, await cafeHandoff(req), req.body?.printed === true, t);
    if (h) {
      d.notifyHandoff(h.id, 'handoff:session', cafeSession(h, t), { disconnect: true });
      if (h.sandboxId) d.notifySandbox(h.sandboxId, 'handoff:changed', {});
    }
    res.json(cafeSession(h, t));
  });

  // --- The student's phone ------------------------------------------------------

  r.get('/handoffs', d.requireSession, async (_req, res) => {
    res.json(await listHandoffs(db, ctxOf(res).sandboxId, now()));
  });

  r.post('/handoffs/lookup', d.requireSession, async (req, res) => {
    const code = String(req.body?.code ?? '').replace(/\D/g, '');
    res.json(await lookupCode(db, secret, ctxOf(res), code, now()));
  });

  r.post('/handoffs/:id/approve', d.requireSession, async (req, res) => {
    const id = String(req.params.id);
    if (!isUuid(id)) return d.fail(res, 404, 'not_found', 'No such café session.');
    const t = now();
    const h = await approveHandoff(db, secret, ctxOf(res), id, String(req.body?.code ?? ''), t);
    d.notifyHandoff(h.id, 'handoff:session', cafeSession(h, t));
    d.notifySandbox(ctxOf(res).sandboxId, 'handoff:changed', {});
    res.json(summarize(h, t));
  });

  r.post('/handoffs/:id/decline', d.requireSession, async (req, res) => {
    const id = String(req.params.id);
    if (!isUuid(id)) return d.fail(res, 404, 'not_found', 'No such café session.');
    const t = now();
    const h = await declineHandoff(db, secret, ctxOf(res), id, String(req.body?.code ?? ''), t);
    if (h) d.notifyHandoff(h.id, 'handoff:session', cafeSession(h, t), { disconnect: true });
    res.status(204).end();
  });

  r.post('/handoffs/:id/revoke', d.requireSession, async (req, res) => {
    const id = String(req.params.id);
    if (!isUuid(id)) return d.fail(res, 404, 'not_found', 'No such café session.');
    const t = now();
    const h = await revokeHandoff(db, ctxOf(res), id, t);
    if (!h) return d.fail(res, 404, 'not_found', 'No such café session.');
    // The push blanks the café screen at once; the server check on every café
    // request is what enforces it, even for a café that ignores the push.
    d.notifyHandoff(h.id, 'handoff:session', cafeSession(h, t), { disconnect: true });
    d.notifySandbox(ctxOf(res).sandboxId, 'handoff:changed', {});
    res.json(summarize(h, t));
  });
}
