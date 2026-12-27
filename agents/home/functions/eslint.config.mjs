// ESLint DOORS: the architecture made structural, as in RupertLife and Otto. This is not a style guide; a change that
// goes around the architecture fails `npm run verify`.
//
//   DOOR 1  no model-provider SDK, anywhere. Every model call goes through platform/lens-call.ts.
//   DOOR 2  no `.collection('literal')`. Collections are declared in firestore/collections.ts.
//   DOOR 3  only publications/store.ts touches `publications` (it owns each topic's forward-only revision).
//   DOOR 4  contracts/ is pure: it imports zod and nothing of ours.
import tseslint from 'typescript-eslint';

const SDKS = ['@anthropic-ai/sdk', 'openai', '@azure/openai', '@google/generative-ai', '@google/genai', '@google-cloud/vertexai', '@google-cloud/aiplatform', 'cohere-ai', 'groq-sdk', 'replicate', 'together-ai'];
const SDK_PATTERNS = ['@anthropic-ai/*', '@mistralai/*', '@huggingface/*'];
const DOOR1 = 'Off-lens model call. RupertHome imports no model-provider SDK: call lensCall in platform/lens-call.ts.';
const sdkDoor = { paths: SDKS.map((name) => ({ name, message: DOOR1 })), patterns: [{ group: SDK_PATTERNS, message: DOOR1 }] };

const literalCollection = {
  selector: "CallExpression[callee.property.name='collection'] > .arguments:not(MemberExpression)",
  message: 'Name a collection through COL (firestore/collections.ts), never a literal or an alias.',
};
const publicationsDoor = {
  selector: "MemberExpression[object.name='COL'][property.name='publications']",
  message: 'Publish through publications/store.ts: it owns each topic\'s forward-only revision.',
};

export default tseslint.config(
  { ignores: ['lib/**', 'node_modules/**'] },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { sourceType: 'module' } },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', sdkDoor],
      'no-restricted-syntax': ['error', literalCollection, publicationsDoor],
    },
  },
  { files: ['src/publications/store.ts'], rules: { 'no-restricted-syntax': ['error', literalCollection] } },
  {
    files: ['src/contracts/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        ...sdkDoor, patterns: [...sdkDoor.patterns, { group: ['../*', 'firebase-*', 'firebase-*/*'], message: 'A contract is pure: zod only.' }],
      }],
    },
  },
);
