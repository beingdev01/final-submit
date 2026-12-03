import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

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
