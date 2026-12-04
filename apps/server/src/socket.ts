import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { parseCookies } from './cookies.ts';
import { SESSION_COOKIE, type Notify } from './routes/api.ts';
import type { NotifyHandoff } from './routes/handoff.ts';
import type { Db } from './services/db-types.ts';
import { handoffByToken } from './services/handoff.ts';
import { lookupSession } from './services/sandbox.ts';
import { deviceConnected, deviceGone } from './services/sync.ts';

const room = (sandboxId: string) => `sandbox:${sandboxId}`;
const cafeRoom = (handoffId: string) => `handoff:${handoffId}`;

/**
 * Socket.IO is push only: receipts, resets and café-session changes. Anything
 * that must happen exactly once, and every permission check, goes over HTTP.
 * Default transports: long-polling first, upgraded to WebSocket when the
 * network allows, so a network that blocks WebSockets still gets pushes.
 *
 * Two kinds of client:
 *   - a student device: the session cookie puts it in its sandbox's room.
 *     Connecting and disconnecting are written to its Device row (presence
 *     lives in the database, so a server restart loses nothing);
 *   - a café tab: its bearer token (handshake `auth.cafeToken`) puts it in its
 *     handoff's room, and nothing else. It never joins a sandbox room.
 */
export function attachSocket(
  server: HttpServer,
  db: Db,
  sessionSecret: string,
): { notify: Notify; notifyHandoff: NotifyHandoff; close: () => Promise<void> } {
  const io = new Server(server, { serveClient: false });
  io.use(async (socket, next) => {
    try {
      const cafeToken = (socket.handshake.auth as { cafeToken?: unknown } | undefined)?.cafeToken;
      if (typeof cafeToken === 'string' && cafeToken) {
        const h = await handoffByToken(db, sessionSecret, cafeToken, new Date());
        if (!h || (h.status !== 'waiting' && h.status !== 'approved')) return next(new Error('handoff_ended'));
        socket.data.handoffId = h.id;
        return next();
      }
      const token = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE] ?? '';
      const ctx = token ? await lookupSession(db, sessionSecret, token, new Date()) : null;
      if (!ctx) return next(new Error('not_logged_in'));
      socket.data.sandboxId = ctx.sandboxId;
      socket.data.deviceId = ctx.deviceId;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error('auth_failed'));
    }
  });
  const devicesChanged = (sandboxId: string, exceptId?: string) => {
    const target = io.to(room(sandboxId));
    (exceptId ? target.except(exceptId) : target).emit('devices:changed', {});
  };
  io.on('connection', (socket) => {
    if (typeof socket.data.handoffId === 'string') {
      void socket.join(cafeRoom(socket.data.handoffId));
      return;
    }
    const sandboxId = socket.data.sandboxId as string;
    const deviceId = socket.data.deviceId as string;
    void socket.join(room(sandboxId));
    deviceConnected(db, deviceId, new Date()).then(
      (wasAway) => wasAway && devicesChanged(sandboxId, socket.id),
      () => {},
    );
    socket.on('disconnect', (reason) => {
      // A restart drops every socket; that says nothing about the devices.
      if (reason === 'server shutting down') return;
      const at = new Date();
      void (async () => {
        // Another tab of the same device still connected: the device is here.
        const others = await io.in(room(sandboxId)).fetchSockets();
        if (others.some((s) => s.data.deviceId === deviceId)) return;
        // Written only if nothing was heard from the device after `at`, so a
        // quick reconnect that won the race keeps it online.
        await deviceGone(db, deviceId, at);
        devicesChanged(sandboxId);
      })().catch(() => {});
    });
  });
  return {
    notify: (sandboxId, event, payload, exceptSocketId) => {
      const target = io.to(room(sandboxId));
      (exceptSocketId ? target.except(exceptSocketId) : target).emit(event, payload);
    },
    notifyHandoff: (handoffId, event, payload, opts) => {
      io.to(cafeRoom(handoffId)).emit(event, payload);
      // Let the event flush before the server drops the café's sockets.
      if (opts?.disconnect) setTimeout(() => io.in(cafeRoom(handoffId)).disconnectSockets(true), 250).unref();
    },
    close: () => new Promise<void>((resolve) => void io.close(() => resolve())),
  };
}
