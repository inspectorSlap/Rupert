import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    globals: false,
    testTimeout: 20_000,   // the first test in a file also loads its modules, which is slow on a busy machine
  },
});
