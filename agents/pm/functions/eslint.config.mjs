import tseslint from 'typescript-eslint';

const ANTHROPIC_DOOR_MESSAGE =
  'Off-lens LLM call. Every PM surface goes through swarmLLM (platform/lens-call.ts): ' +
  'a direct SDK call is invisible to the lens. Type-only ' +
  '`import type` is allowed.';

const restrictedImports = ['error', {
  paths: [
    { name: '@anthropic-ai/sdk', message: ANTHROPIC_DOOR_MESSAGE, allowTypeImports: true },
  ],
}];

export default tseslint.config(
  { ignores: ['lib/**', 'node_modules/**'] },

  { linterOptions: { reportUnusedDisableDirectives: 'off' } },

  {
    files: ['src/**/*.ts'],
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: { parser: tseslint.parser },
    rules: { '@typescript-eslint/no-restricted-imports': restrictedImports },
  },
);
