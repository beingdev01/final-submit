import { describe, expect, it } from 'vitest';
import { clientIp, isCloudflare, limitKeyOf, normalizeIp } from './client-ip.ts';

const CF_EDGE = '162.158.10.20';

describe('clientIp: who a rate limit counts', () => {
  it('through Cloudflare (Caddy hop = a Cloudflare edge): the visitor from CF-Connecting-IP', () => {
    expect(clientIp('127.0.0.1', { xForwardedFor: CF_EDGE, cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '203.0.113.9', via: 'cloudflare' });
    expect(clientIp('::ffff:127.0.0.1', { xForwardedFor: '2400:cb00:2049::1', cfConnectingIp: '2001:db8::7' })).toEqual({ ip: '2001:db8::7', via: 'cloudflare' });
  });

  it('a CF-Connecting-IP sent straight to the VM (not from a Cloudflare edge) is ignored: keyed by the real peer', () => {
    expect(clientIp('127.0.0.1', { xForwardedFor: '198.51.100.4', cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '198.51.100.4', via: 'proxy' });
  });

  it('only the LAST X-Forwarded-For hop is trusted (what Caddy saw), never a value the client wrote before it', () => {
    expect(clientIp('127.0.0.1', { xForwardedFor: `${CF_EDGE}, 198.51.100.4`, cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '198.51.100.4', via: 'proxy' });
    expect(clientIp('127.0.0.1', { xForwardedFor: `10.0.0.1, ${CF_EDGE}`, cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '203.0.113.9', via: 'cloudflare' });
    expect(clientIp('127.0.0.1', { xForwardedFor: ['10.0.0.1', CF_EDGE], cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '203.0.113.9', via: 'cloudflare' });
  });

  it('a Cloudflare hop with a missing or garbage CF-Connecting-IP falls back to the hop', () => {
    expect(clientIp('127.0.0.1', { xForwardedFor: CF_EDGE })).toEqual({ ip: CF_EDGE, via: 'proxy' });
    expect(clientIp('127.0.0.1', { xForwardedFor: CF_EDGE, cfConnectingIp: 'not-an-ip' })).toEqual({ ip: CF_EDGE, via: 'proxy' });
  });

  it('a process on this machine (loopback, no forwarding header) is local: no per-IP key', () => {
    expect(clientIp('127.0.0.1', {})).toEqual({ ip: null, via: 'local' });
    expect(clientIp('::1', { cfConnectingIp: '203.0.113.9' })).toEqual({ ip: null, via: 'local' });
    expect(clientIp('127.0.0.1', { xForwardedFor: 'garbage' })).toEqual({ ip: null, via: 'local' });
  });

  it('through a Cloudflare Tunnel (cloudflared on this machine, so Caddy saw loopback): the visitor, never one shared bucket', () => {
    expect(clientIp('127.0.0.1', { xForwardedFor: '127.0.0.1', cfConnectingIp: '203.0.113.9' })).toEqual({ ip: '203.0.113.9', via: 'cloudflare' });
    expect(clientIp('127.0.0.1', { xForwardedFor: '::1', cfConnectingIp: '2001:db8::7' })).toEqual({ ip: '2001:db8::7', via: 'cloudflare' });
    // A local hop with no visitor address is a local tool.
    expect(clientIp('127.0.0.1', { xForwardedFor: '127.0.0.1' })).toEqual({ ip: null, via: 'local' });
  });

  it('if the app is ever reached directly (not on loopback), the connecting address is the key, whatever the headers say', () => {
    expect(clientIp('203.0.113.50', { xForwardedFor: CF_EDGE, cfConnectingIp: '1.1.1.1' })).toEqual({ ip: '203.0.113.50', via: 'direct' });
  });
});

describe('helpers', () => {
  it('normalizeIp: mapped IPv4, brackets and zone ids; non-IPs are null', () => {
    expect(normalizeIp('::ffff:162.158.1.1')).toBe('162.158.1.1');
    expect(normalizeIp('[2001:DB8::1]')).toBe('2001:db8::1');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeIp(' 10.0.0.1 ')).toBe('10.0.0.1');
    expect(normalizeIp('example.com')).toBeNull();
    expect(normalizeIp('')).toBeNull();
    expect(normalizeIp(undefined)).toBeNull();
  });

  it("isCloudflare: Cloudflare's published ranges only", () => {
    expect(isCloudflare('162.158.10.20')).toBe(true);
    expect(isCloudflare('104.16.0.1')).toBe(true);
    expect(isCloudflare('2606:4700::1111')).toBe(true);
    expect(isCloudflare('8.8.8.8')).toBe(false);
    expect(isCloudflare('80.225.225.170')).toBe(false);
    expect(isCloudflare('2001:db8::1')).toBe(false);
  });

  it('limitKeyOf: IPv4 as is; IPv6 by its /64, so one device cannot rotate through its own block', () => {
    expect(limitKeyOf('203.0.113.9')).toBe('203.0.113.9');
    const a = limitKeyOf('2001:db8:1:2:aaaa::1');
    expect(a).toBe('2001:db8:1:2::/64');
    expect(limitKeyOf('2001:db8:1:2:bbbb:cccc:dddd:2')).toBe(a);
    expect(limitKeyOf('2001:db8:1:3::1')).not.toBe(a);
    expect(limitKeyOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(limitKeyOf('::1')).toBe('0:0:0:0::/64');
  });
});
