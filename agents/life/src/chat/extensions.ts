import type Anthropic from '@anthropic-ai/sdk';
import type { ChatHistoryEntry } from './history';

export interface ChatTurnContext {
  source?: string;
  conversationId?: string;
  history: readonly ChatHistoryEntry[];
  operator?: { text: string; at: string; turnId: string };
  canHandOver?: boolean;
  questionId?: string;
}
export interface ChatOutcome {
  bug?: {
    bugId: string;
    title: string;
    mine?: false;
    questions?: { question: string; suggestion: string }[];
  };
  handedOver?: string;
}
export interface ChatTool {
  definition: Anthropic.Tool;
  progress?: string;
  invoke(input: Record<string, unknown>): Promise<string>;
}
export interface ChatInclude {
  tools: ChatTool[];
  instructions?: string;
  afterSkills?: () => Promise<string>;
  outcome?: () => ChatOutcome;
  before?: string;
  profileGuidance?: { description: string; next: string };
  // Rewords what is already there, when the add-on changes what it does. A tool keeps its name.
  reviseTool?: (tool: Anthropic.Tool) => Anthropic.Tool;
  reviseInstructions?: (text: string) => string;
}
export interface ChatExtension {
  id: string;
  sources?: readonly string[];
  open(context: ChatTurnContext): ChatInclude;
}
const installed = new Map<string, ChatExtension>();

export function includeChatExtension(extension: ChatExtension): () => void {
  if (!extension.id || installed.has(extension.id))
    throw Error('Duplicate or missing chat extension id');
  installed.set(extension.id, extension);
  return () => {
    if (installed.get(extension.id) === extension) installed.delete(extension.id);
  };
}

export function openChatTools(builtins: Anthropic.Tool[], context: ChatTurnContext) {
  const tools = [...builtins];
  const byName = new Map<string, ChatTool>();
  const names = new Set(tools.map((t) => t.name));
  const includes: ChatInclude[] = [];
  for (const ext of installed.values()) {
    if (!(ext.sources ?? ['dashboard']).includes(context.source ?? '')) continue;
    const part = ext.open(context);
    includes.push(part);
    const index = tools.findIndex((t) => t.name === part.before);
    for (const tool of part.tools) {
      const name = tool.definition.name;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || names.has(name))
        throw Error('Invalid or duplicate tool: ' + name);
      names.add(name);
      byName.set(name, tool);
    }
    tools.splice(index < 0 ? tools.length : index, 0, ...part.tools.map((t) => t.definition));
  }
  for (const { reviseTool } of includes) if (reviseTool)
    tools.forEach((tool, i) => { tools[i] = { ...reviseTool(tool), name: tool.name }; });
  const guidance = includes.find((i) => i.profileGuidance)?.profileGuidance;
  const profile = tools.findIndex((t) => t.name === 'update_profile');
  if (guidance && profile !== -1)
    tools[profile] = { ...tools[profile], description: guidance.description };
  return {
    tools,
    byName,
    guidance,
    instructions: includes.map((i) => i.instructions ?? '').join(''),
    revise: (text: string) => includes.reduce((t, i) => i.reviseInstructions?.(t) ?? t, text),
    afterSkills: async () =>
      (await Promise.all(includes.map((i) => i.afterSkills?.()))).filter(Boolean).join('\n\n'),
    outcome: (): ChatOutcome => Object.assign({}, ...includes.map((i) => i.outcome?.())),
  };
}
