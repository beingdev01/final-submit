// Integration tests run against a separate database, final_submit_test, on the
// same local Postgres. It is created and migrated here, and emptied each run.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}

const root = path.resolve(import.meta.dirname, '../../..');

export default async function setup(project: TestProject): Promise<void> {
  const envFile = path.join(root, '.env');
  if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const base = process.env.DATABASE_URL;
  if (!base) {
    project.provide('testDatabaseUrl', '');
    return;
  }
  const url = new URL(base);
  url.pathname = '/final_submit_test';
  const testUrl = url.toString();

  const admin = new PrismaClient({ datasourceUrl: base });
  const found = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = 'final_submit_test'`;
  if (found.length === 0) await admin.$executeRawUnsafe('CREATE DATABASE final_submit_test');
  await admin.$disconnect();

  execFileSync(path.join(root, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'pipe',
  });
  const db = new PrismaClient({ datasourceUrl: testUrl });
  await db.$executeRawUnsafe('TRUNCATE "Sandbox" CASCADE');
  await db.$executeRawUnsafe('TRUNCATE "RateLimit"');
  await db.$disconnect();
  project.provide('testDatabaseUrl', testUrl);
}
