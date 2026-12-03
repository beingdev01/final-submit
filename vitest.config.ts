import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts because that one's root is apps/web.
export default defineConfig({
  test: {
    include: ['apps/**/*.test.ts', 'shared/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
  },
});
