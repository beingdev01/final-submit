import express from 'express';
import type { ErrorRequestHandler, Express, Router } from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { HealthResponse } from '../../../shared/types.ts';
import { securityHeaders } from './security.ts';
import { formatIst } from '../../../shared/time.ts';

export interface AppDeps {
  sha: string;
  bootedAt: Date;
  /** Resolves if the database answers SELECT 1; rejects otherwise. */
  checkDb: () => Promise<void>;
  /** Folder with the Vite build (index.html + assets/). */
  webDir: string;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** The JSON API, mounted at /api. */
  api?: Router;
}

const NO_STORE = 'no-store';
const NO_CACHE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';

export function createApp(deps: AppDeps): Express {
  const now = deps.now ?? (() => new Date());
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

  app.get('/healthz', async (_req, res) => {
    let db: HealthResponse['db'] = 'ok';
    try {
      await deps.checkDb();
    } catch {
      db = 'error';
    }
    const body: HealthResponse = {
      ok: db === 'ok',
      sha: deps.sha,
      db,
      serverTime: formatIst(now()),
      bootedAt: formatIst(deps.bootedAt),
    };
    res.status(body.ok ? 200 : 503).set('Cache-Control', NO_STORE).json(body);
  });

  if (deps.api) app.use('/api', deps.api);
  // Unknown /api paths are JSON 404s, never the SPA.
  app.use('/api', (_req, res) => {
    res.status(404).set('Cache-Control', NO_STORE).json({ error: 'not_found' });
  });

  // Hashed build assets: cache for a year. A missing asset is a real 404 so a
  // stale tab gets a clear error instead of index.html served as JavaScript.
  app.use(
    '/assets',
    express.static(path.join(deps.webDir, 'assets'), {
      index: false,
      immutable: true,
      maxAge: '365d',
      setHeaders: (res) => res.setHeader('Cache-Control', IMMUTABLE),
    }),
  );
  app.use('/assets', (_req, res) => {
    res.status(404).set('Cache-Control', NO_STORE).type('text/plain').send('Not found');
  });

  // Other public files (favicon, later sw.js): always revalidate.
  app.use(
    express.static(deps.webDir, {
      index: false,
      setHeaders: (res) => res.setHeader('Cache-Control', NO_CACHE),
    }),
  );

  // SPA catch-all (Express 5 syntax). Paths that look like files and were not
  // found above are 404s; everything else gets index.html.
  const indexHtml = path.join(deps.webDir, 'index.html');
  app.get('/{*splat}', (req, res) => {
    if (path.extname(req.path) !== '') {
      res.status(404).set('Cache-Control', NO_STORE).type('text/plain').send('Not found');
      return;
    }
    if (!existsSync(indexHtml)) {
      res
        .status(503)
        .set('Cache-Control', NO_STORE)
        .type('text/plain')
        .send('Client not built. Run `npm run build`, or use the Vite dev server on :5173.');
      return;
    }
    // root: send() checks only the relative part for dotfiles, so the app also
    // works when deployed under a dot-directory (e.g. a git worktree).
    res.set('Cache-Control', NO_CACHE).sendFile('index.html', { root: deps.webDir });
  });

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    console.error(`[error] ${req.method} ${req.path}:`, err);
    res.status(500).set('Cache-Control', NO_STORE).json({ error: 'internal_error' });
  };
  app.use(onError);

  return app;
}
