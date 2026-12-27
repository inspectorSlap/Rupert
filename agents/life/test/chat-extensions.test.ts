import { describe, expect, it, vi } from 'vitest';
import { openChatTools, includeChatExtension, type ChatExtension } from '../src/chat/extensions';
import { includeEndpoint, includeMcpTool } from '../src/chat/includes';

const definition = {
  name: 'lookup',
  description: 'Look up a test fixture',
  input_schema: { type: 'object' as const },
};
const turn = (source = 'dashboard') => openChatTools([], { source, history: [] });

describe('chat includes', () => {
  it('passes only tool arguments to the API callback and scopes by source', async () => {
    const call = vi.fn(async (input: Record<string, unknown>) => ({ value: input.key }));
    const remove = includeEndpoint(definition, call);
    try {
      expect(turn('bridge-app').tools).toEqual([]);
      expect(turn('director').tools).toEqual([]);
      expect(await turn().byName.get('lookup')!.invoke({ key: 1 })).toBe('{"value":1}');
      expect(call.mock.calls).toEqual([[{ key: 1 }]]);
      expect(() => openChatTools([definition], { source: 'dashboard', history: [] })).toThrow(
        /duplicate/,
      );
    } finally {
      remove();
    }
  });

  it('binds a named MCP tool without exposing other tools on the server', async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    const remove = includeMcpTool(definition, { callTool }, 'server_lookup');
    try {
      expect(await turn().byName.get('lookup')!.invoke({ id: 2 })).toContain('ok');
      expect(callTool).toHaveBeenCalledWith({ name: 'server_lookup', arguments: { id: 2 } });
    } finally {
      remove();
    }
  });

  it('separates per-turn state and detects duplicate registrations', async () => {
    const ext: ChatExtension = {
      id: 'fixture',
      open: () => {
        let count = 0;
        return { tools: [{ definition, invoke: async () => String(++count) }] };
      },
    };
    const remove = includeChatExtension(ext);
    try {
      expect(() => includeChatExtension(ext)).toThrow();
      const a = turn(),
        b = turn();
      for (const [ctx, n] of [
        [a, 1],
        [b, 1],
        [a, 2],
      ] as const)
        expect(await ctx.byName.get('lookup')!.invoke({})).toBe(String(n));
    } finally {
      remove();
    }
    expect(turn().tools).toEqual([]);
  });
});
