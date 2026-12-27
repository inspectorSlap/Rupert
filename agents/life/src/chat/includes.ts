import type Anthropic from '@anthropic-ai/sdk';
import { includeChatExtension } from './extensions';

type Input = Record<string, unknown>;

// A host selects the endpoint and validates the input. The model cannot supply a URL or credentials.
export function includeEndpoint(
  definition: Anthropic.Tool,
  call: (input: Input) => Promise<unknown>,
  sources?: readonly string[],
) {
  return includeChatExtension({
    id: definition.name,
    sources,
    open: () => ({
      tools: [
        {
          definition,
          async invoke(input) {
            const output = await call(input);
            return typeof output === 'string' ? output : JSON.stringify(output ?? null);
          },
        },
      ],
    }),
  });
}

export function includeMcpTool(
  definition: Anthropic.Tool,
  client: {
    callTool(request: { name: string; arguments: Input }): Promise<unknown>;
  },
  remoteName = definition.name,
  sources?: readonly string[],
) {
  return includeEndpoint(
    definition,
    (input) => client.callTool({ name: remoteName, arguments: input }),
    sources,
  );
}
