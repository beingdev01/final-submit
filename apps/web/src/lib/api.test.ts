import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, NetworkError, api } from './api.ts';

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/stall-body') {
      // Headers and half a body, then silence: a half-open mobile connection.
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
      res.write('{"outcome":');
      return;
    }
    if (req.url === '/cut-body') {
      res.writeHead(201, { 'content-type': 'application/json', 'content-length': '100' });
      res.write('{"outcome":', () => res.socket?.destroy());
      return;
    }
    if (req.url === '/proxy-502') {
      res.writeHead(502, { 'content-type': 'text/html' });
      res.end('<html>Bad gateway</html>');
      return;
    }
    if (req.url === '/err') {
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'locked', message: 'Locked.' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('api(): one deadline for the whole exchange', () => {
  it('times out a body that stalls after the headers (no endless spinner)', async () => {
    const t0 = Date.now();
    await expect(api('GET', `${base}/stall-body`, undefined, { timeoutMs: 300 })).rejects.toMatchObject({ kind: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('treats a body cut mid-way as unknown, not as an answer', async () => {
    await expect(api('GET', `${base}/cut-body`)).rejects.toBeInstanceOf(NetworkError);
  });
  it('treats a proxy error page as unknown', async () => {
    await expect(api('GET', `${base}/proxy-502`)).rejects.toMatchObject({ kind: 'gateway' });
  });
  it('turns our JSON errors into ApiError and passes JSON through', async () => {
    await expect(api('GET', `${base}/err`)).rejects.toBeInstanceOf(ApiError);
    expect(await api('GET', `${base}/ok`)).toEqual({ ok: true });
  });
});
