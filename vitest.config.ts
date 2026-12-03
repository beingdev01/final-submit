import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts because that one's root is apps/web.
export default defineConfig({
  test: {
    include: ['apps/**/*.test.ts', 'shared/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
    // Creates and migrates the final_submit_test database for integration tests.
    globalSetup: ['apps/server/test/global-setup.ts'],
    // Integration tests share one Postgres; keep files sequential for clear logs.
    fileParallelism: false,
  },
});
