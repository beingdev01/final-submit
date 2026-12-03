// Writes dist/build-info.json with the git SHA so /healthz (and later the
// footer and service-worker cache name) can say exactly which build is live.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

let sha = 'dev';
try {
  sha = git('rev-parse', '--short=7', 'HEAD');
  if (git('status', '--porcelain') !== '') sha += '-dirty';
} catch {
  // Not a git checkout, or no commits yet.
}

const info = { sha, builtAt: new Date().toISOString() };
mkdirSync(path.join(root, 'dist'), { recursive: true });
writeFileSync(path.join(root, 'dist/build-info.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`build stamped: ${sha}`);
