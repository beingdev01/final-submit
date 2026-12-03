import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const api = 'http://127.0.0.1:5090';
const root = import.meta.dirname;

/**
 * Emits /sw.js from apps/web/sw/sw.js with this build's version and the exact
 * list of files to precache. The version is the git SHA stamped by
 * scripts/stamp-build.ts; a dirty tree also gets a hash of the asset list, so
 * two different dirty builds never share a cache name.
 */
function serviceWorker(): Plugin {
  return {
    name: 'final-submit-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const info = path.join(root, 'dist/build-info.json');
      let sha = 'dev';
      if (existsSync(info)) sha = (JSON.parse(readFileSync(info, 'utf8')) as { sha?: string }).sha ?? 'dev';
      const assets = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/'))
        .sort()
        .map((f) => `/${f}`);
      const shell = ['/index.html', '/favicon.svg', ...assets];
      const version = sha.endsWith('-dirty') || sha === 'dev'
        ? `${sha}.${createHash('sha256').update(shell.join('\n')).digest('hex').slice(0, 8)}`
        : sha;
      const source = readFileSync(path.join(root, 'apps/web/sw/sw.js'), 'utf8')
        .replace('__FS_VERSION__', JSON.stringify(version))
        .replace('__FS_SHELL__', JSON.stringify(shell));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// Vite's root is apps/web; the build lands in dist/web, which Express serves.
export default defineConfig({
  root: 'apps/web',
  plugins: [react(), serviceWorker()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': api,
      '/healthz': api,
      '/socket.io': { target: api, ws: true },
    },
  },
});
