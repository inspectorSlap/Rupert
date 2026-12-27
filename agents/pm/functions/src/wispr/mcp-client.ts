export const WISPR_MCP_URL = 'https://api.wisprflow.ai/connect/mcp';
const PROTOCOL_VERSION = '2025-06-18';
const REQUEST_TIMEOUT_MS = 30_000;

export class McpError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: number) {
    super(message);
    this.name = 'McpError';
  }
}

export class McpAuthError extends McpError {
  constructor(status: number) {
    super(`Wispr refused the access token (HTTP ${status})`, status);
    this.name = 'McpAuthError';
  }
}

export interface McpToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

type Fetch = typeof fetch;

export function parseRpcBody(body: string, contentType: string, id: number): any {
  const messages: any[] = [];
  if (contentType.includes('text/event-stream')) {
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, '')).join('\n');
      if (!data.trim()) continue;
      try { messages.push(JSON.parse(data)); } catch {  }
    }
  } else if (body.trim()) {
    const parsed = JSON.parse(body);
    messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  const reply = messages.find(m => m && m.id === id);
  if (!reply) throw new McpError(`No JSON-RPC response for request ${id}`);
  if (reply.error) throw new McpError(String(reply.error.message ?? 'JSON-RPC error'), undefined, reply.error.code);
  return reply.result;
}

export class McpClient {
  private sessionId: string | undefined;
  private nextId = 1;
  private initialized = false;

  constructor(
    private readonly accessToken: string,
    private readonly url = WISPR_MCP_URL,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async post(payload: object, expectReply: boolean, id?: number): Promise<any> {
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    const res = await this.fetchImpl(this.url, {
      method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) throw new McpAuthError(res.status);
    const session = res.headers.get('mcp-session-id');
    if (session) this.sessionId = session;
    const body = await res.text();
    if (!res.ok) throw new McpError(`Wispr MCP HTTP ${res.status}: ${body.slice(0, 200)}`, res.status);
    if (!expectReply) return undefined;
    return parseRpcBody(body, res.headers.get('content-type') ?? '', id!);
  }

  private async request(method: string, params: object): Promise<any> {
    const id = this.nextId++;
    return this.post({ jsonrpc: '2.0', id, method, params }, true, id);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'rupert-pm', version: '1' },
    });
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, false);
    this.initialized = true;
  }

  async listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> {
    await this.initialize();
    const result = await this.request('tools/list', {});
    return result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    await this.initialize();
    const result = await this.request('tools/call', { name, arguments: args }) as McpToolResult;
    if (result?.isError) {
      const text = result.content?.map(c => c.text ?? '').join(' ').trim();
      throw new McpError(`Wispr tool ${name} failed: ${text.slice(0, 300) || 'no detail'}`);
    }
    return result;
  }
}

export function resultText(result: McpToolResult): string {
  return (result.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join('\n');
}

export function resultJson<T = unknown>(result: McpToolResult): T | undefined {
  if (result.structuredContent !== undefined) return result.structuredContent as T;
  const text = resultText(result).trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
}
