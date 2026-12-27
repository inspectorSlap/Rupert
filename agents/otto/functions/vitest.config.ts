import { defineConfig } from 'vitest/config';

// Layer 1 — fast, hermetic unit tests: no emulator, no network.
//
// Every target under test takes its clock as an INJECTED value (a `now: DateTime`
// / `asOf: Timestamp` / ISO string), so RRULE expansion, the gate engine, and
// rate limiting stay deterministic — including the DST-edge cases.
//
// Tests live in test/ (never src/): tsconfig `include` is ["src"], so the build
// (tsc) never ships them to lib/ and the ESLint doors (eslint src) never lint
// them. Emulator-backed rules tests live under test/rules/ and run via the
// separate vitest.rules.config.ts (see `npm run test:rules`).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['test/rules/**', 'test/integration/**', 'node_modules/**', 'lib/**'],
    globals: false,
    // No test reaches Google: the live lens client's Cloud Trace channel gets no credentials here.
    setupFiles: ['test/helpers/no-cloud-trace.ts'],
  },
});
