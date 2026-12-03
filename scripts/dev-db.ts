// The QA/dev database, final_submit_dev, on the same local Postgres as the
// live app but never shared with it. Values from .env stay in this process.
//
//   node scripts/dev-db.ts <command...>   runs a command with DATABASE_URL
//                                         pointed at final_submit_dev
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

export const DEV_DB = 'final_submit_dev';
const root = path.resolve(import.meta.dirname, '..');

/** Creates final_submit_dev if missing and returns its URL (never printed). */
export async function devDatabaseUrl(): Promise<string> {
  const envFile = path.join(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is missing (.env)');
  const url = new URL(base);
  url.pathname = `/${DEV_DB}`;
  const admin = new PrismaClient({ datasourceUrl: base });
  const found = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${DEV_DB}`;
  if (found.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE ${DEV_DB}`);
  await admin.$disconnect();
  return url.toString();
}

if (import.meta.main) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) {
    console.error('usage: node scripts/dev-db.ts <command...>');
    process.exit(2);
  }
  const DATABASE_URL = await devDatabaseUrl();
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, DATABASE_URL } });
  process.exit(r.status ?? 1);
}
