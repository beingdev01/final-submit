import { createServer } from 'node:http';
import path from 'node:path';
import { createApp } from './app.ts';
import { readBuildInfo } from './build-info.ts';
import { ConfigError, loadConfig } from './config.ts';
import { checkDb, prisma } from './db.ts';
import { formatIst } from './time.ts';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

/** Prisma errors are multi-line and start with a newline; logs want one line. */
function oneLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function main(): void {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const build = readBuildInfo(process.env, path.join(repoRoot, 'dist/build-info.json'));
  const bootedAt = new Date();
  const app = createApp({
    sha: build.sha,
    bootedAt,
    checkDb,
    webDir: path.join(repoRoot, 'dist/web'),
  });

  // Plain http.Server so Socket.IO can attach to it later.
  const server = createServer(app);
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === 'EADDRINUSE'
        ? `[fatal] port ${config.port} on ${config.host} is already in use. Is another final-submit running?`
        : `[fatal] server error: ${oneLine(err)}`,
    );
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    console.log(
      `final-submit listening on http://${config.host}:${config.port} ` +
        `(sha ${build.sha}, ${config.nodeEnv}, demo ${config.demoMode ? 'on' : 'off'}, ` +
        `started ${formatIst(bootedAt)})`,
    );
  });

  // One row per start: restart history during judging week. Not fatal if the
  // DB is down; /healthz will say so.
  prisma.serverBoot.create({ data: { sha: build.sha } }).catch((err: unknown) => {
    console.error(`[boot] could not record ServerBoot: ${oneLine(err)}`);
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[shutdown] ${signal}, closing`);
    setTimeout(() => process.exit(1), 5000).unref();
    server.close(() => {
      prisma.$disconnect().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
