import tseslint from 'typescript-eslint';

// Minimal, fast lint for the kiosk (syntactic; tsc carries the heavy type work).
// Mirrors the functions' lean-gate philosophy.

// The kiosk makes no model calls. They all live server-side; the kiosk only triggers callables.
const BANNED_LLM_SDKS = [
  '@anthropic-ai/sdk', 'openai', '@azure/openai', '@google/generative-ai',
  '@google-cloud/vertexai', '@google-cloud/aiplatform', 'cohere-ai', 'groq-sdk',
  'replicate', 'together-ai',
];
const LLM_MSG =
  'The kiosk makes no model calls. Trigger a callable instead.';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: BANNED_LLM_SDKS.map((name) => ({ name, message: LLM_MSG })),
        patterns: [{ group: ['@anthropic-ai/*', '@mistralai/*', '@huggingface/*'], message: LLM_MSG }],
      }],
    },
  },
);
