// Minimal cookie parsing/serialising (no cookie-parser dependency).

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // Ignore malformed values.
    }
  }
  return out;
}

export interface CookieOptions {
  maxAgeSec: number;
  secure: boolean;
}

/** HttpOnly + SameSite=Lax always. Secure is set by hand from PUBLIC_ORIGIN,
 * because Express only sees plain HTTP behind Cloudflare. */
export function serializeCookie(name: string, value: string, o: CookieOptions): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${o.maxAgeSec}`,
  ];
  if (o.secure) parts.push('Secure');
  return parts.join('; ');
}
