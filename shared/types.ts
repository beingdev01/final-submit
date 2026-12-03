// Types shared by server and web. Import with `import type` only: this folder
// must never contain runtime code, so neither side bundles the other.

/** GET /healthz. Times are pre-formatted on the server in IST. */
export interface HealthResponse {
  ok: boolean;
  /** Git SHA stamped at build time; "-dirty" if the tree had changes; "dev" if unstamped. */
  sha: string;
  db: 'ok' | 'error';
  /** e.g. "03 Dec 2026, 18:42:07 IST" */
  serverTime: string;
  /** When this server process started, IST. */
  bootedAt: string;
}
