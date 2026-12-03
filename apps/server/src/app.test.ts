import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthResponse } from '../../../shared/types.ts';
import { createApp } from './app.ts';

let webDir: string;
let dbUp = true;
let server: Server;
let base: string;

beforeAll(async () => {
  webDir = mkdtempSync(path.join(tmpdir(), 'fs-web-'));
  mkdirSync(path.join(webDir, 'assets'));
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Final Submit</title><div id="root"></div>');
  writeFileSync(path.join(webDir, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(path.join(webDir, 'favicon.svg'), '<svg/>');

  const app = createApp({
    sha: 'test123',
    bootedAt: new Date('2026-12-03T12:30:00Z'),
    checkDb: async () => {
      if (!dbUp) throw new Error('down');
    },
    webDir,
    now: () => new Date('2026-12-05T18:11:07Z'),
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => {
  server?.close();
  rmSync(webDir, { recursive: true, force: true });
});

describe('GET /healthz', () => {
  it('reports ok, sha, db and IST times, uncached', async () => {
    dbUp = true;
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as HealthResponse;
    expect(body).toEqual({
      ok: true,
      sha: 'test123',
      db: 'ok',
      serverTime: '05 Dec 2026, 23:41:07 IST',
      bootedAt: '03 Dec 2026, 18:00:00 IST',
    });
  });

  it('returns 503 with db "error" when the database is down', async () => {
    dbUp = false;
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(503);
    const body = (await res.json()) as HealthResponse;
    expect(body.ok).toBe(false);
    expect(body.db).toBe('error');
    dbUp = true;
  });
});

describe('security headers', () => {
  it('are on every response', async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toBe('camera=()');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});

describe('static + SPA', () => {
  it('serves index.html at / and deep links, revalidated', async () => {
    for (const p of ['/', '/apply/step/3', '/pair/123456']) {
      const res = await fetch(`${base}${p}`);
      expect(res.status, p).toBe(200);
      expect(res.headers.get('cache-control'), p).toBe('no-cache');
      expect(await res.text(), p).toContain('<title>Final Submit</title>');
    }
  });

  it('caches hashed assets for a year', async () => {
    const res = await fetch(`${base}/assets/index-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it('404s a missing asset instead of serving index.html', async () => {
    const res = await fetch(`${base}/assets/index-old999.js`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('<title>');
  });

  it('404s a missing file-like path', async () => {
    const res = await fetch(`${base}/robots.txt`);
    expect(res.status).toBe(404);
  });

  it('returns JSON 404 for unknown /api routes', async () => {
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('serves public files with no-cache', async () => {
    const res = await fetch(`${base}/favicon.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });
});
