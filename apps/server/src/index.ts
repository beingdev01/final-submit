import { createServer } from 'node:http';
import path from 'node:path';
import { createApp } from './app.ts';
import { readBuildInfo } from './build-info.ts';
import { ConfigError, loadConfig } from './config.ts';
import { checkDb, prisma } from './db.ts';
import { createApiRouter, type Notify } from './routes/api.ts';
import { RateLimiter } from './services/rate-limit.ts';
import type { NotifyHandoff } from './routes/handoff.ts';
import { attachSocket } from './socket.ts';
import { formatIst } from '../../../shared/time.ts';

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
  // Socket.IO attaches after the app's request handler, and the API needs its
  // notifier, so the notifier is bound late.
  let notify: Notify = () => {};
  let notifyHandoff: NotifyHandoff = () => {};
  const api = createApiRouter({
    db: prisma,
    sessionSecret: config.sessionSecret,
    secureCookies: config.publicOrigin.startsWith('https://'),
    demoMode: config.demoMode,
    notify: (...args) => notify(...args),
    notifyHandoff: (...args) => notifyHandoff(...args),
  });
  const app = createApp({
    sha: build.sha,
    bootedAt,
    checkDb,
    webDir: path.join(repoRoot, 'dist/web'),
    api,
  });

  const server = createServer(app);
  const socket = attachSocket(server, prisma, config.sessionSecret);
  notify = socket.notify;
  notifyHandoff = socket.notifyHandoff;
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

  // Old rate-limit windows are useless: drop them hourly, off the request path.
  const limiter = new RateLimiter(prisma, config.sessionSecret);
  const pruneLimits = () =>
    limiter.prune(new Date()).catch((err: unknown) => console.error(`[rate-limit] prune failed: ${oneLine(err)}`));
  setTimeout(pruneLimits, 60_000).unref();
  setInterval(pruneLimits, 60 * 60_000).unref();

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[shutdown] ${signal}, closing`);
    setTimeout(() => process.exit(1), 5000).unref();
    void socket.close().finally(() => {
      server.close(() => {
        prisma.$disconnect().finally(() => process.exit(0));
      });
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
