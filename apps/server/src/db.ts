import { PrismaClient } from '@prisma/client';

/**
 * Prisma's default pool is 2 × CPUs + 1 (5 here) and a transaction may wait
 * only 2 s for a connection. Measured on this VM (4 Dec): 600 simultaneous
 * Final Submits (150 applications × 3 duplicates + 1 rival) through the
 * service layer failed 248 times with "Unable to start a transaction in the
 * given time" (each would be a 500). With 20 connections and a 10 s wait:
 * 0 errors, 150 submissions, no duplicates. 20 per process keeps the live
 * app, the QA copy and the tests far below Postgres's 100. A URL that sets
 * its own values keeps them.
 */
export function withPool(url: string | undefined, limit = 20): string | undefined {
  if (!url) return url;
  const u = new URL(url);
  if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', String(limit));
  // Plain queries wait for a connection as long as transactions do (10 s),
  // inside the browser's 15 s request timeout.
  if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '10');
  return u.toString();
}

export const prisma = new PrismaClient({
  datasourceUrl: withPool(process.env.DATABASE_URL),
  // A transaction waits up to 10 s for a connection instead of failing after 2 s:
  // under a burst, a slow answer beats an error (the browser waits 15 s, then asks).
  transactionOptions: { maxWait: 10_000, timeout: 10_000 },
});

const DB_CHECK_TIMEOUT_MS = 2000;

/** SELECT 1 with a hard timeout, so /healthz answers even when Postgres hangs. */
export async function checkDb(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('db check timed out')), DB_CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([prisma.$queryRaw`SELECT 1`, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
