import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { parseCookies } from './cookies.ts';
import { SESSION_COOKIE, type Notify } from './routes/api.ts';
import type { Db } from './services/db-types.ts';
import { lookupSession } from './services/sandbox.ts';

const room = (sandboxId: string) => `sandbox:${sandboxId}`;

/**
 * Socket.IO is push only (receipts now; edits, presence and revoke later).
 * Anything that must happen exactly once goes over HTTP. Default transports:
 * long-polling first, upgraded to WebSocket when the network allows, so a
 * network that blocks WebSockets still gets pushes.
 */
export function attachSocket(server: HttpServer, db: Db, sessionSecret: string): { notify: Notify; close: () => Promise<void> } {
  const io = new Server(server, { serveClient: false });
  io.use(async (socket, next) => {
    try {
      const token = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE] ?? '';
      const ctx = token ? await lookupSession(db, sessionSecret, token, new Date()) : null;
      if (!ctx) return next(new Error('not_logged_in'));
      socket.data.sandboxId = ctx.sandboxId;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error('auth_failed'));
    }
  });
  io.on('connection', (socket) => {
    void socket.join(room(socket.data.sandboxId as string));
  });
  return {
    notify: (sandboxId, event, payload, exceptSocketId) => {
      const target = io.to(room(sandboxId));
      (exceptSocketId ? target.except(exceptSocketId) : target).emit(event, payload);
    },
    close: () => new Promise<void>((resolve) => void io.close(() => resolve())),
  };
}
