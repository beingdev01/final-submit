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

/** We do not know what happened: no reply, a timeout, or a proxy error page. */
export class NetworkError extends Error {
  readonly kind: 'offline' | 'timeout' | 'network' | 'gateway';
  constructor(kind: NetworkError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Raw body (uploads). Otherwise `body` is sent as JSON. */
  raw?: Blob;
}

/**
 * fetch with a hard timeout (no request spins forever), JSON in/out, and one
 * rule: anything that is not a JSON answer from our app is a NetworkError,
 * because a 502/520 from Cloudflare or Caddy says nothing about what our server did.
 */
export async function request(method: string, url: string, body?: unknown, o: RequestOptions = {}): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new NetworkError('offline', 'You are offline.');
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
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw ctrl.signal.aborted
      ? new NetworkError('timeout', 'The server did not answer in time.')
      : new NetworkError('network', 'The connection failed.');
  } finally {
    clearTimeout(timer);
  }
  const isJson = (res.headers.get('content-type') ?? '').includes('application/json');
  if (!isJson && res.status >= 500) throw new NetworkError('gateway', `The network returned ${res.status}.`);
  return res;
}

export async function api<T>(method: string, url: string, body?: unknown, o?: RequestOptions): Promise<T> {
  const res = await request(method, url, body, o);
  if (res.status === 204) return undefined as T;
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new NetworkError('gateway', 'The reply was cut off.');
  }
  if (!res.ok) {
    const e = data as Partial<ApiErrorBody>;
    throw new ApiError(res.status, e.error ?? 'error', e.message ?? `Request failed (${res.status}).`);
  }
  return data as T;
}
