// ─── The canonical prompt hash: canon-v1/sha256 (Holonograph, 2026-10-12) ──────────────────────
//
// The lens's hash-provenance check fired `algo-absent` on every swarm surface: swarmLLM stamped a
// prompt_hash it computed itself (SHA-256 of system_hash + user_hash), with no algo. Holon's canonical
// hasher is canon-v1: canonicalSerializeV1 from @holonograph/types-public (object keys sorted, no
// structural whitespace, array order and every scalar byte-preserved), then SHA-256, lowercase hex,
// stamped with prompt_hash_algo = CANON_V1_ALGO ('canon-v1/sha256'). Producer and lens share the one
// serializer, so they can't drift. (@holonograph/client 0.16.0 doesn't export the canonicalPromptHash
// wrapper Holon's note names; the digest is plain SHA-256 of the canonical bytes, proved against their
// golden vectors in test/canon-hash.test.ts.)
//
// The body is the prompt-defining fields ONLY — never the envelope (surfaceId, correlationId, substrate),
// or every hash would be unique and input-constancy silently breaks. It covers tools / tool_choice /
// max tokens too, so two prompts that differ only there no longer collide (they did under the old hash).

import { createHash } from 'crypto';

export interface PromptDefiningInput {
  system: string;
  messages?: unknown[];
  user?: string;
  tools?: unknown[];
  tool_choice?: unknown;
  maxTokens?: number;
}

/** The prompt-defining body, envelope-free; a `user` string becomes the one user message Anthropic sees. Pure. */
export function promptDefiningBody(b: PromptDefiningInput): Record<string, unknown> {
  const out: Record<string, unknown> = { system: b.system, messages: b.messages ?? [{ role: 'user', content: b.user ?? '' }] };
  if (b.tools?.length) out.tools = b.tools;
  if (b.tool_choice != null) out.toolChoice = b.tool_choice;
  if (typeof b.maxTokens === 'number') out.maxOutputTokens = b.maxTokens;
  return out;
}

/** canon-v1: SHA-256 of the shared canonical serialization. `types` = the @holonograph/types-public module. Pure. */
export function canonPromptHash(body: unknown, types: { canonicalSerializeV1: (v: unknown) => string; CANON_V1_ALGO: string }): { hash: string; algo: string } {
  return { hash: createHash('sha256').update(types.canonicalSerializeV1(body), 'utf8').digest('hex'), algo: types.CANON_V1_ALGO };
}
