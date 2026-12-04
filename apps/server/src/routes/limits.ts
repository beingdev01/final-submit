// Express glue for the rate limits (services/rate-limit.ts): who is asking,
// the 429 answer, and a log line the first time a limit blocks in a window.
import type { Request, RequestHandler, Response } from 'express';
import { clientIp, limitKeyOf, type ClientIp } from '../client-ip.ts';
import type { Db } from '../services/db-types.ts';
import { RateLimiter, limitMessage, type Hit, type Limit } from '../services/rate-limit.ts';

export type Fail = (res: Response, status: number, error: string, message: string) => void;

export interface Limits {
  limiter: RateLimiter;
  /** The stored per-IP key for this request, or null for a local tool on this VM. */
  ipKey(req: Request): string | null;
  /** Middleware: count the request against these per-IP limits; 429 when any is over. */
  perIp(...limits: Limit[]): RequestHandler;
  /** Count one request against a limit for `key`. When `ok` is false the 429 is already sent. */
  take(res: Response, limit: Limit, key: string, label: string): Promise<Hit>;
}

const told = new Set<string>();
/** Once per process and kind, so the journal shows how visitors are keyed after a deploy. */
function tellOnce(kind: string, line: string): void {
  if (told.has(kind)) return;
  told.add(kind);
  console.log(line);
}

function describe(req: Request, who: ClientIp): void {
  if (who.via === 'cloudflare') tellOnce('cloudflare', '[client-ip] requests arrive through Cloudflare: per-IP limits use CF-Connecting-IP');
  else if (who.via === 'local') tellOnce('local', '[client-ip] a request from this machine without X-Forwarded-For (a local tool): no per-IP limits for it');
  else if (req.headers['cf-connecting-ip']) {
    tellOnce('spoof', '[client-ip] CF-Connecting-IP came from an address outside Cloudflare\'s ranges: ignored, keyed by that address');
  } else tellOnce(who.via, `[client-ip] a request not through Cloudflare (${who.via}): keyed by the connecting address`);
}

export function createLimits(db: Db, secret: string, now: () => Date, fail: Fail): Limits {
  const limiter = new RateLimiter(db, secret);

  const ipKey = (req: Request): string | null => {
    const who = clientIp(req.socket.remoteAddress, {
      xForwardedFor: req.headers['x-forwarded-for'],
      cfConnectingIp: req.headers['cf-connecting-ip'],
    });
    describe(req, who);
    return who.ip === null ? null : limiter.ipKey(limitKeyOf(who.ip));
  };

  const tooMany = (res: Response, limit: Limit, hit: Hit) => {
    res.set('Retry-After', String(hit.retryAfterSec));
    fail(res, 429, 'rate_limited', limitMessage(limit, hit.retryAfterSec));
  };

  const logBlock = (limit: Limit, hit: Hit, label: string) => {
    if (!hit.firstBlock) return;
    console.warn(
      `[rate-limit] ${limit.bucket}: ${label} went over ${limit.max} per ${Math.round(limit.windowMs / 60_000)} min; ` +
        `answering 429 until the window ends in ${hit.retryAfterSec} s`,
    );
  };

  const take = async (res: Response, limit: Limit, key: string, label: string): Promise<Hit> => {
    const hit = await limiter.hit(limit, key, now());
    if (!hit.ok) {
      logBlock(limit, hit, label);
      tooMany(res, limit, hit);
    }
    return hit;
  };

  const perIp =
    (...limits: Limit[]): RequestHandler =>
    async (req, res, next) => {
      const key = ipKey(req);
      if (key === null) return next();
      const t = now();
      // In order (burst before daily); a refused request must not use up the
      // later, longer limits, so stop at the first block and give back the
      // ones this request already counted.
      const counted: { limit: Limit; hit: Hit }[] = [];
      for (const limit of limits) {
        const hit = await limiter.hit(limit, key, t);
        if (hit.ok) {
          counted.push({ limit, hit });
          continue;
        }
        for (const c of counted) await limiter.refund(c.limit, key, c.hit.windowStart);
        logBlock(limit, hit, `ip#${key.slice(0, 8)}`);
        return tooMany(res, limit, hit);
      }
      next();
    };

  return { limiter, ipKey, perIp, take };
}
