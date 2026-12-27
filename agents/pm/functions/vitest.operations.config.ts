import { defineConfig } from 'vitest/config';
export default defineConfig({ test: {
  environment: 'node', include: ['test/operations/**/*.test.ts'],
  testTimeout: 30000, hookTimeout: 30000, fileParallelism: false,
  env: { RUPERT_PM_PROFILE: 'pm-profile.example.json' },
} });
