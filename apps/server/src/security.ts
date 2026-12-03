import type { RequestHandler } from 'express';

// Set by hand (no helmet) so every header is one we chose and can explain.
// Widen CSP only when a feature needs it, with the reason next to it.
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  // Stops the café-approval screen being framed by another site (clickjacking).
  "frame-ancestors 'none'",
].join('; ');

export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=()');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
};
