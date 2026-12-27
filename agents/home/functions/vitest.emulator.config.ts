import { defineConfig } from 'vitest/config';

// What only a real Firestore can prove: transactions and security rules. Run by `npm run test:emulator`.
export default defineConfig({
  test: { environment: 'node', include: ['test/emulator/**/*.test.ts'], fileParallelism: false, testTimeout: 20_000, hookTimeout: 30_000, setupFiles: ['test/helpers/no-cloud-trace.ts'] },
});
