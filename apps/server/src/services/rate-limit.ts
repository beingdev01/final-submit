// Rate limits: block the abuse (a script making many sandboxes, flooding
// café pairing codes, spreading code guesses over many applications,
// hammering Final Submit), never the demo. Several judges on one Wi-Fi
// (one shared IP) doing the whole tour stay far below every limit.
//
// Counters are fixed windows in Postgres (RateLimit), keyed by an HMAC of the
// visitor's IP (never the raw address) or by the application. Each request is
// counted before it is served (one atomic upsert), so parallel requests cannot
// all slip under a limit.

import type { Db } from './db-types.ts';
import { hmac } from './ids.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export interface Limit {
  bucket: string;
  max: number;
  windowMs: number;
  /** Who is limited, for the 429 text: "your network" or "this application". */
  what: string;
}

/** Thresholds. A judge's tour uses 1–3 sandboxes, a few logins, one or two
 * café pairings with maybe a typo, and a handful of Final Submits. */
export const LIMITS = {
  /** POST /api/sandboxes per IP: a burst cap and a daily cap (500 sandboxes may exist at once). */
  sandboxBurst: { bucket: 'sandbox:10m', max: 20, windowMs: 10 * MIN, what: 'new demo applications from your network' },
  sandboxDay: { bucket: 'sandbox:24h', max: 100, windowMs: DAY, what: 'new demo applications from your network today' },
  /** POST /api/auth/otp and /auth/verify per IP (each OTP also allows only 5 tries). */
  otp: { bucket: 'otp:10m', max: 60, windowMs: 10 * MIN, what: 'OTP requests from your network' },
  login: { bucket: 'login:10m', max: 60, windowMs: 10 * MIN, what: 'login attempts from your network' },
  /** POST /api/cafe/handoffs per IP: each is a live 6-digit code for 2 minutes. */
  pairCreate: { bucket: 'pair-create:10m', max: 20, windowMs: 10 * MIN, what: 'café pairing codes from this network' },
  /** Wrong codes typed on /api/handoffs/lookup per IP, across all of that
   * network's applications (each application also locks after 5 wrong). */
  pairWrong: { bucket: 'pair-wrong:10m', max: 20, windowMs: 10 * MIN, what: 'wrong café codes from your network' },
  /** New Final Submit attempts per application (a retry of a known attempt is never limited). */
  submit: { bucket: 'submit:10m', max: 20, windowMs: 10 * MIN, what: 'Final Submit attempts for this application' },
} as const satisfies Record<string, Limit>;

export interface Hit {
  ok: boolean;
  count: number;
  /** Seconds until this window ends. */
  retryAfterSec: number;
  /** The first request over the limit in this window (log it once, not per request). */
  firstBlock: boolean;
  windowStart: Date;
}

export class RateLimiter {
  private readonly db: Db;
  private readonly secret: string;

  constructor(db: Db, secret: string) {
    this.db = db;
    this.secret = secret;
  }

  /** The stored key for a visitor address: an HMAC, so the table holds no IPs. */
  ipKey(addressKey: string): string {
    return hmac(this.secret, `ip:${addressKey}`).slice(0, 32);
  }

  async hit(limit: Limit, key: string, now: Date): Promise<Hit> {
    const start = Math.floor(now.getTime() / limit.windowMs) * limit.windowMs;
    const windowStart = new Date(start);
    const rows = await this.db.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimit" ("bucket", "key", "windowStart", "count")
      VALUES (${limit.bucket}, ${key}, ${windowStart}, 1)
      ON CONFLICT ("bucket", "key", "windowStart") DO UPDATE SET "count" = "RateLimit"."count" + 1
      RETURNING "count"`;
    const count = Number(rows[0]?.count ?? 1);
    return {
      ok: count <= limit.max,
      count,
      retryAfterSec: Math.max(1, Math.ceil((start + limit.windowMs - now.getTime()) / 1000)),
      firstBlock: count === limit.max + 1,
      windowStart,
    };
  }

  /** Give back a counted request that turned out not to be what the limit
   * counts (e.g. a café code that was right after all). */
  async refund(limit: Limit, key: string, windowStart: Date): Promise<void> {
    await this.db.$executeRaw`
      UPDATE "RateLimit" SET "count" = GREATEST("count" - 1, 0)
      WHERE "bucket" = ${limit.bucket} AND "key" = ${key} AND "windowStart" = ${windowStart}`;
  }

  /** Old windows are useless; drop them (called on sandbox creation). */
  async prune(now: Date): Promise<number> {
    return this.db.$executeRaw`DELETE FROM "RateLimit" WHERE "windowStart" < ${new Date(now.getTime() - 2 * DAY)}`;
  }
}

/** "Too many new demo applications from your network. Try again in 4 min." */
export function limitMessage(limit: Limit, retryAfterSec: number): string {
  const wait = retryAfterSec >= 3600 ? `${Math.ceil(retryAfterSec / 3600)} h` : `${Math.max(1, Math.ceil(retryAfterSec / 60))} min`;
  return `Too many ${limit.what}. Try again in ${wait}.`;
}
