// Who is asking, for rate limits.
//
// The app listens on 127.0.0.1. On the VM, every request from outside comes
// through Caddy, which sets X-Forwarded-For; trusted or not, the LAST entry is
// the address that connected to Caddy. Through Cloudflare that address is a
// Cloudflare edge, and the visitor's own address is in CF-Connecting-IP.
//
// The VM's port 80 can also be reached directly, bypassing Cloudflare, and
// anyone can send a CF-Connecting-IP header. So that header is believed ONLY
// when the peer is in Cloudflare's published ranges, or is this machine itself
// (a Cloudflare Tunnel's cloudflared connects to Caddy from loopback); anyone
// else is keyed by their own address. A request from this VM with no visitor
// address at all (tests, the load test, health checks) is a local tool, not
// internet traffic: it gets no IP key and so no per-IP limit. That way a
// change of route never lumps every visitor into one shared bucket.

import { BlockList, isIP } from 'node:net';

// https://www.cloudflare.com/ips-v4 and /ips-v6 (checked 4 Dec 2026).
const CLOUDFLARE_V4 = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];
const CLOUDFLARE_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

const cloudflare = new BlockList();
for (const c of CLOUDFLARE_V4) {
  const [net, bits] = c.split('/');
  cloudflare.addSubnet(net!, Number(bits), 'ipv4');
}
for (const c of CLOUDFLARE_V6) {
  const [net, bits] = c.split('/');
  cloudflare.addSubnet(net!, Number(bits), 'ipv6');
}

/** "::ffff:1.2.3.4" -> "1.2.3.4"; anything that is not an IP -> null. */
export function normalizeIp(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let v = raw.trim();
  if (v.startsWith('[') && v.includes(']')) v = v.slice(1, v.indexOf(']'));
  const pct = v.indexOf('%');
  if (pct > 0) v = v.slice(0, pct); // IPv6 zone id
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(v)) v = v.slice(7);
  return isIP(v) ? v.toLowerCase() : null;
}

function family(ip: string): 'ipv4' | 'ipv6' {
  return isIP(ip) === 4 ? 'ipv4' : 'ipv6';
}

export function isCloudflare(ip: string): boolean {
  return cloudflare.check(ip, family(ip));
}

function isLoopback(ip: string): boolean {
  return ip === '::1' || (isIP(ip) === 4 && ip.startsWith('127.'));
}

export type ClientIp =
  /** Visitor through Cloudflare (CF-Connecting-IP from a real Cloudflare edge). */
  | { ip: string; via: 'cloudflare' }
  /** Through Caddy but not from Cloudflare (direct to the VM): keyed by that peer. */
  | { ip: string; via: 'proxy' }
  /** The app itself is reachable directly (not bound to loopback). */
  | { ip: string; via: 'direct' }
  /** A process on this VM: no IP key. */
  | { ip: null; via: 'local' };

export interface ForwardHeaders {
  xForwardedFor?: string | string[];
  cfConnectingIp?: string | string[];
}

const one = (h: string | string[] | undefined) => (Array.isArray(h) ? h.join(',') : h);

export function clientIp(peerRaw: string | undefined, h: ForwardHeaders): ClientIp {
  const peer = normalizeIp(peerRaw);
  if (peer && !isLoopback(peer)) return { ip: peer, via: 'direct' };
  const xff = one(h.xForwardedFor);
  const lastHop = normalizeIp(xff?.split(',').pop());
  const visitor = normalizeIp(one(h.cfConnectingIp)?.split(',')[0]);
  if (!lastHop || isLoopback(lastHop)) {
    // Straight from this machine, or through a local proxy/tunnel.
    return visitor && lastHop ? { ip: visitor, via: 'cloudflare' } : { ip: null, via: 'local' };
  }
  if (isCloudflare(lastHop) && visitor) return { ip: visitor, via: 'cloudflare' };
  return { ip: lastHop, via: 'proxy' };
}

/**
 * The address a limit counts against. IPv6 by its /64: one home or phone
 * gets a whole /64, so keying single addresses would let one device rotate
 * through millions of them.
 */
export function limitKeyOf(ip: string): string {
  if (isIP(ip) === 4) return ip;
  const parts = expandV6(ip);
  return `${parts.slice(0, 4).join(':')}::/64`;
}

function expandV6(ip: string): string[] {
  const [head = '', tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  // An embedded IPv4 tail ("::ffff:1.2.3.4" style) counts as two groups.
  const fix = (xs: string[]) =>
    xs.flatMap((x) => {
      if (!x.includes('.')) return [x];
      const [a, b, c, d] = x.split('.').map(Number);
      return [((a! << 8) | b!).toString(16), ((c! << 8) | d!).toString(16)];
    });
  const hh = fix(h);
  const tt = fix(t);
  const fill = tail === undefined ? [] : Array(Math.max(0, 8 - hh.length - tt.length)).fill('0');
  return [...hh, ...fill, ...tt].map((g) => (parseInt(g, 16) || 0).toString(16));
}
