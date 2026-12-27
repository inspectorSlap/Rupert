// functions/eslint.config.mjs
//
// ESLint DOORS — architectural invariants made STRUCTURAL. A naive integration
// must fail `npm run verify`, not merely be frowned upon in review.
//
//   DOOR 1 — NO model-provider SDK, anywhere. Every model call goes through
//            swarm/lens-call.ts, on the shared policy (agents/model-policy.ts):
//            a lens when there is one, or the provider's own API. Neither needs an SDK.
//   DOOR 2 — raw WRITES to the `gates` collection must go through lib/gates.ts
//            (the gate engine — it enforces linked-checklist completion,
//            autoLock, and audit). Reads are unrestricted. Gating decisions
//            live server-side and centralized.
//
// Both doors are `error`.

import tseslint from 'typescript-eslint';

// DOOR 1 — model-provider SDKs that must never be imported (value OR type).
// Every model call goes through swarm/lens-call.ts.
const BANNED_LLM_SDKS = [
  '@anthropic-ai/sdk',
  'openai',
  '@azure/openai',
  '@google/generative-ai',
  '@google-cloud/vertexai',
  '@google-cloud/aiplatform',
  'cohere-ai',
  'groq-sdk',
  'replicate',
  'together-ai',
];
const BANNED_LLM_SDK_PATTERNS = ['@anthropic-ai/*', '@mistralai/*', '@huggingface/*'];

// DOOR 2 — esquery selectors for a raw `gates` collection WRITE. Reads
// (.get/.where/.orderBy/...) are deliberately NOT matched. Each write shape is
// covered for BOTH the string literal ('gates') and the COLLECTIONS.gates
// member form, so the door catches a write however the collection is named.
const GATES_WRITE_SELECTORS = [
  // X.collection('gates' | <obj>.gates).add(...) / .set(...)
  "CallExpression[callee.property.name=/^(add|set)$/][callee.object.callee.property.name='collection'][callee.object.arguments.0.value='gates']",
  "CallExpression[callee.property.name=/^(add|set)$/][callee.object.callee.property.name='collection'][callee.object.arguments.0.property.name='gates']",
  // X.collection('gates' | <obj>.gates).doc(x).set(...) / .update(...) / .delete()
  "CallExpression[callee.property.name=/^(set|update|delete)$/][callee.object.callee.property.name='doc'][callee.object.callee.object.callee.property.name='collection'][callee.object.callee.object.arguments.0.value='gates']",
  "CallExpression[callee.property.name=/^(set|update|delete)$/][callee.object.callee.property.name='doc'][callee.object.callee.object.callee.property.name='collection'][callee.object.callee.object.arguments.0.property.name='gates']",
];

const DOOR1_MESSAGE =
  'Otto imports NO model-provider SDK. Call lensCall in swarm/lens-call.ts instead.';

const DOOR2_MESSAGE =
  'Raw gates write. Change gate state via lib/gates.ts — it enforces linked-' +
  'checklist completion, autoLock, and the audit trail.';

export default tseslint.config(
  { ignores: ['lib/**', 'node_modules/**'] },

  // Keep the gate about architecture: don't fail on dormant disable directives.
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },

  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      // Syntactic rules only — no type-aware linting, so no `project` coupling.
      parserOptions: { sourceType: 'module' },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      // DOOR 1 — no provider SDK anywhere (incl. the sanctioned client).
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: BANNED_LLM_SDKS.map((name) => ({ name, message: DOOR1_MESSAGE })),
        patterns: [{ group: BANNED_LLM_SDK_PATTERNS, message: DOOR1_MESSAGE }],
      }],
      // DOOR 2
      'no-restricted-syntax': [
        'error',
        ...GATES_WRITE_SELECTORS.map((selector) => ({ selector, message: DOOR2_MESSAGE })),
      ],
    },
  },

  // DOOR 2 override — lib/gates.ts IS the gate engine; its raw writes are
  // sanctioned. Operator seed/admin scripts also write initial gate docs.
  // (DOOR 1 has NO override — not even the swarm client may import a provider SDK.)
  {
    files: ['src/lib/gates.ts', 'src/scripts/**/*.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
