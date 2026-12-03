// Runs a QA copy of the app on :5091 against final_submit_dev, so dev and e2e
// runs never touch the live server's data. Run `npm run build` first.
//
//   node scripts/qa-server.ts
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { DEV_DB, devDatabaseUrl } from './dev-db.ts';

const root = path.resolve(import.meta.dirname, '..');
const devUrl = await devDatabaseUrl();
execFileSync(path.join(root, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
  cwd: root,
  env: { ...process.env, DATABASE_URL: devUrl },
  stdio: ['ignore', 'ignore', 'inherit'],
});
console.log(`[qa] database ${DEV_DB} migrated`);

const port = process.env.QA_PORT ?? '5091';
const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: devUrl, PORT: port, PUBLIC_ORIGIN: `http://localhost:${port}` },
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
