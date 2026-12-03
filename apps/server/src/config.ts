// Reads and validates environment variables once at startup. Fails fast with
// the names of what is wrong; never prints values (some are secrets).

export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  /** Public https origin, e.g. https://final-submit.codescriet.dev. Cloudflare
   * talks to this box over plain HTTP, so URLs are built from this, never
   * from req.protocol. */
  publicOrigin: string;
  nodeEnv: 'production' | 'development' | 'test';
  sessionSecret: string;
  demoMode: boolean;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];
  const need = (name: string): string => {
    const v = env[name];
    if (v === undefined || v.trim() === '') {
      problems.push(`${name} is missing`);
      return '';
    }
    return v.trim();
  };

  const portRaw = need('PORT');
  const port = Number(portRaw);
  if (portRaw && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    problems.push('PORT must be an integer 1-65535');
  }

  const databaseUrl = need('DATABASE_URL');
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push('DATABASE_URL must be a postgres:// URL');
  }

  let publicOrigin = need('PUBLIC_ORIGIN');
  if (publicOrigin) {
    try {
      const u = new URL(publicOrigin);
      if (u.pathname !== '/' || u.search || u.hash) throw new Error('not an origin');
      publicOrigin = u.origin;
    } catch {
      problems.push('PUBLIC_ORIGIN must be an origin like https://example.com (no path)');
    }
  }

  const nodeEnvRaw = env.NODE_ENV ?? 'development';
  if (!['production', 'development', 'test'].includes(nodeEnvRaw)) {
    problems.push('NODE_ENV must be production, development or test');
  }

  const sessionSecret = need('SESSION_SECRET');
  if (sessionSecret && sessionSecret.length < 64) {
    problems.push('SESSION_SECRET must be at least 32 random bytes (64 hex chars)');
  }

  const demoRaw = env.DEMO_MODE ?? '0';
  if (demoRaw !== '0' && demoRaw !== '1') problems.push('DEMO_MODE must be 0 or 1');

  if (problems.length > 0) {
    throw new ConfigError(`Invalid environment:\n  - ${problems.join('\n  - ')}`);
  }

  return {
    port,
    host: env.HOST?.trim() || '127.0.0.1',
    databaseUrl,
    publicOrigin,
    nodeEnv: nodeEnvRaw as Config['nodeEnv'],
    sessionSecret,
    demoMode: demoRaw === '1',
  };
}
