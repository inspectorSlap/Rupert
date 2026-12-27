import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'test/rules/**', 'test/operations/**'],
    globals: false,
    // A test that is given no database must fail at once. Otherwise it looks for Google's machines, or signs in as whoever runs it.
    env: {
      RUPERT_PM_PROFILE: 'pm-profile.example.json',
      METADATA_SERVER_DETECTION: 'none', HOME: '/no-sign-in-in-unit-tests',
    },
  },
});
