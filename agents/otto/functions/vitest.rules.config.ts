import { defineConfig } from 'vitest/config';

// Layer 2 — emulator-backed rules + integration tests. Run via
// `npm run test:rules`, which wraps this in `firebase emulators:exec`
// (firestore + auth) so @firebase/rules-unit-testing can connect. Kept separate
// from the fast unit lane (vitest.config.ts) so `npm run verify` stays hermetic;
// scripts/check-agent.sh runs this lane too.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/rules/**/*.test.ts'],
    globals: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
