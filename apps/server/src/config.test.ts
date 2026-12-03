import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.ts';

const valid = {
  PORT: '5090',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/db',
  PUBLIC_ORIGIN: 'https://final-submit.codescriet.dev/',
  NODE_ENV: 'production',
  SESSION_SECRET: 'a'.repeat(64),
  DEMO_MODE: '1',
};

describe('loadConfig', () => {
  it('accepts a valid environment and normalises the origin', () => {
    const c = loadConfig(valid);
    expect(c.port).toBe(5090);
    expect(c.host).toBe('127.0.0.1');
    expect(c.publicOrigin).toBe('https://final-submit.codescriet.dev');
    expect(c.demoMode).toBe(true);
  });

  it('lists every problem by name and never echoes values', () => {
    let msg = '';
    try {
      loadConfig({ ...valid, DATABASE_URL: '', SESSION_SECRET: 'short-secret-value', PORT: 'x' });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      msg = (err as Error).message;
    }
    expect(msg).toContain('DATABASE_URL is missing');
    expect(msg).toContain('SESSION_SECRET must be at least 32 random bytes');
    expect(msg).toContain('PORT must be');
    expect(msg).not.toContain('short-secret-value');
  });

  it('rejects an origin with a path', () => {
    expect(() => loadConfig({ ...valid, PUBLIC_ORIGIN: 'https://x.dev/app' })).toThrow(/PUBLIC_ORIGIN/);
  });
});
