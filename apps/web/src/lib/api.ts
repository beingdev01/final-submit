import type { ApiError as ApiErrorBody } from '../../../../shared/api.ts';

/** The server answered with a JSON error ({ error, message }). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** We do not know what happened: no reply, a timeout, a cut-off body, or a proxy error page. */
export class NetworkError extends Error {
  readonly kind: 'offline' | 'timeout' | 'network' | 'gateway';
  constructor(kind: NetworkError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

/**
 * Demo mode, this device only: edits and uploads time out while the small
 * heartbeat still gets through, as on a flaky connection where big requests
 * fail first. Lets the "Laptop reported 3 unsynced changes" banner be shown
 * on camera. Labelled as a simulation in the demo panel; kept for this tab.
 */
export const simulation = {
  get stallUploads(): boolean {
    try {
      return sessionStorage.getItem('fs-stall') === '1';
    } catch {
      return false;
    }
  },
  set stallUploads(on: boolean) {
    try {
      if (on) sessionStorage.setItem('fs-stall', '1');
      else sessionStorage.removeItem('fs-stall');
    } catch {
      // No storage: the switch simply does nothing.
    }
  },
};
const STALLABLE = [/^\/api\/application\/edits$/, /^\/api\/application\/fields$/, /^\/api\/application\/photo\//, /^\/api\/application\/documents\//];

export interface RequestOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Raw body (uploads). Otherwise `body` is sent as JSON. */
  raw?: Blob;
}

export interface Reply {
  status: number;
  /** Parsed JSON body (undefined for 204). */
  data: unknown;
}

/**
 * fetch with ONE hard deadline covering the whole exchange (headers AND
 * body), so no request can spin forever, even when a mobile connection
 * stalls half-open after the headers. Anything that is not a complete JSON
 * answer from our app is a NetworkError: a 502/520 page from Cloudflare or
 * Caddy, or a reply cut off mid-body, says nothing about what our server did.
 */
export async function call(method: string, url: string, body?: unknown, o: RequestOptions = {}): Promise<Reply> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new NetworkError('offline', 'You are offline.');
  }
  if (method !== 'GET' && typeof sessionStorage !== 'undefined' && simulation.stallUploads && STALLABLE.some((r) => r.test(url.split('?')[0]!))) {
    await new Promise((r) => setTimeout(r, 1500));
    throw new NetworkError('timeout', 'The upload did not get through (simulated flaky network).');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 12_000);
  const headers: Record<string, string> = { ...o.headers };
  let payload: BodyInit | undefined;
  if (o.raw) {
    payload = o.raw;
    headers['content-type'] = o.raw.type;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  try {
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, { method, headers, body: payload, signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' });
      text = await res.text(); // still under the same deadline
    } catch {
      throw ctrl.signal.aborted
        ? new NetworkError('timeout', 'The server did not answer in time.')
        : new NetworkError('network', 'The connection failed or the reply was cut off.');
    }
    if (res.status === 204) return { status: 204, data: undefined };
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json');
    if (!isJson) {
      if (res.status >= 500) throw new NetworkError('gateway', `The network returned ${res.status}.`);
      throw new ApiError(res.status, 'unexpected_reply', `Unexpected reply (${res.status}).`);
    }
    try {
      return { status: res.status, data: JSON.parse(text) as unknown };
    } catch {
      throw new NetworkError('gateway', 'The reply was cut off.');
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function api<T>(method: string, url: string, body?: unknown, o?: RequestOptions): Promise<T> {
  const r = await call(method, url, body, o);
  if (r.status >= 200 && r.status < 300) return r.data as T;
  const e = (r.data ?? {}) as Partial<ApiErrorBody>;
  throw new ApiError(r.status, e.error ?? 'error', e.message ?? `Request failed (${r.status}).`);
}
