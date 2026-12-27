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
