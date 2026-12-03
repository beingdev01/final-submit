import { readFileSync } from 'node:fs';

export interface BuildInfo {
  sha: string;
  builtAt: string | null;
}

/** BUILD_SHA env wins (lets systemd pin it); else dist/build-info.json written
 * by `npm run build`; else "dev". */
export function readBuildInfo(env: NodeJS.ProcessEnv, file: string): BuildInfo {
  const fromEnv = env.BUILD_SHA?.trim();
  if (fromEnv) return { sha: fromEnv, builtAt: null };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BuildInfo>;
    if (typeof parsed.sha === 'string' && parsed.sha) {
      return { sha: parsed.sha, builtAt: parsed.builtAt ?? null };
    }
  } catch {
    // No build stamp yet (dev mode). Fall through.
  }
  return { sha: 'dev', builtAt: null };
}
