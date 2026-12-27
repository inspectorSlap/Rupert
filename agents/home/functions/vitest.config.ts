import { defineConfig } from 'vitest/config';

// Fast, hermetic tests: no emulator, no network. Clocks, stores and fetch are arguments.
export default defineConfig({
  test: { environment: 'node', include: ['test/**/*.test.ts'], exclude: ['test/emulator/**', 'node_modules/**', 'lib/**'], setupFiles: ['test/helpers/no-cloud-trace.ts'],
    env: { HOME_EXCHANGE_URL: 'https://exchange.example.invalid' } },
});
