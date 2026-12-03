// `npm run dev`: API on :5090 (node --watch) + Vite on :5173 with proxy.
// Open http://localhost:5173. Ctrl-C stops both.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {
  ...process.env,
  NODE_ENV: 'development',
  PUBLIC_ORIGIN: 'http://localhost:5173',
};

const children: ChildProcess[] = [
  spawn(
    process.execPath,
    ['--watch', '--env-file-if-exists=.env', 'apps/server/src/index.ts'],
    { cwd: root, env, stdio: 'inherit' },
  ),
  spawn(path.join(root, 'node_modules/.bin/vite'), [], { cwd: root, env, stdio: 'inherit' }),
];

let stopping = false;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
}
for (const c of children) c.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
