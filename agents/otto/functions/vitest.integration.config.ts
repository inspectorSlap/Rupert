import { defineConfig } from 'vitest/config';

// Layer 2b — emulator-backed INTEGRATION tests for the service cores
// (completeItemCore, evaluateSchedulesCore, …) driven through the Admin SDK
// against the Firestore emulator. Run via `npm run test:integration`, wrapped in
// `firebase emulators:exec`. Separate from the hermetic unit lane so `npm run
// verify` stays fast and offline; scripts/check-agent.sh runs this lane too.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/integration/**/*.test.ts'],
    setupFiles: ['test/integration/closed-transactions.ts'],
    globals: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // One shared emulator Firestore — run test files serially to avoid contention.
    fileParallelism: false,
  },
});
