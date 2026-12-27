/**
 * canon-v1/sha256 (Holonograph 2026-10-12): the lens's hash-provenance check fired algo-absent on every
 * surface. lensCall hashes the prompt-defining body with the shared canonical serializer and stamps
 * prompt_hash_algo. Holon's golden vectors prove we don't drift.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { canonPromptHash, promptDefiningBody } from '../src/aperture/canon-hash';

const types = () => import('@holonograph/types-public') as Promise<any>;

describe('canon-v1 golden vectors (Holonograph 2026-10-12)', () => {
  it('a single user message', async () => {
    const r = canonPromptHash({ messages: [{ role: 'user', content: [{ kind: 'text', text: 'hello' }] }] }, await types());
    expect(r).toEqual({ hash: 'fa39eb04dbf1ec9733670978d6b992a9a6c593712be9691111220fbc190bfeac', algo: 'canon-v1/sha256' });
  });
  it('key-order invariance', async () => {
    const t = await types();
    const a = canonPromptHash({ temperature: 0.5, maxOutputTokens: 10, messages: [{ role: 'user', content: [{ kind: 'text', text: 'hello' }] }] }, t);
    const b = canonPromptHash({ messages: [{ role: 'user', content: [{ kind: 'text', text: 'hello' }] }], maxOutputTokens: 10, temperature: 0.5 }, t);
    expect(a.hash).toBe('6e3cd62477bf873e210f4c98c93cdce386b532c235f3bbeb0a43e6f5e5565dd3');
    expect(b.hash).toBe(a.hash);
  });
});

describe('the prompt-defining body', () => {
  it('no envelope: only system, messages, tools, toolChoice, maxOutputTokens', () => {
    expect(Object.keys(promptDefiningBody({ system: 's', user: 'u', tools: [{ name: 't' }], tool_choice: { type: 'auto' }, maxTokens: 100 })).sort())
      .toEqual(['maxOutputTokens', 'messages', 'system', 'toolChoice', 'tools']);
  });
  it('a user string is the one user message Anthropic sees', () => expect(promptDefiningBody({ system: 's', user: 'hi' }).messages).toEqual([{ role: 'user', content: 'hi' }]));
  it('prompts differing only in tools no longer collide', async () => {
    const t = await types();
    expect(canonPromptHash(promptDefiningBody({ system: 's', user: 'u' }), t).hash).not.toBe(canonPromptHash(promptDefiningBody({ system: 's', user: 'u', tools: [{ name: 'x' }] }), t).hash);
  });
});

describe('lensCall wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/platform/providers.ts'), 'utf8');
  it('stamps prompt_hash and its algo together, or neither', () => expect(src).toMatch(/canon \? \{ prompt_hash: canon\.hash, prompt_hash_algo: canon\.algo \}/));
});
