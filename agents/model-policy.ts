export function rejectsForcedToolChoice(model?: string): boolean {
  return !!model && /claude-(sonnet|opus)[-/]5-(5|6)(?:$|[-/])/.test(model);
}

export function forcedToolNames(
  model: string | undefined,
  toolChoice: any,
  tools: Array<{ name: string }> | undefined,
): string[] | null {
  if (
    !rejectsForcedToolChoice(model) ||
    !toolChoice ||
    (toolChoice.type !== 'tool' && toolChoice.type !== 'any')
  )
    return null;
  return toolChoice.type === 'tool' ? [String(toolChoice.name)] : (tools ?? []).map((t) => t.name);
}

export function compatInstruction(required: string[]): string {
  return `\n\nRespond ONLY by calling ${required.length === 1 ? `the ${required[0]} tool` : `one of these tools: ${required.join(', ')}`} — no prose outside the tool call.`;
}

export function schemaViolations(value: unknown, schema: any, at = ''): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const label = at || 'input';
  const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const fits =
      types.includes(actual) ||
      (actual === 'number' && types.includes('integer') && Number.isInteger(value));
    if (!fits) return [`${label} (expected ${types.join(' or ')})`];
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return [`${label} (not an allowed value)`];
  if (Array.isArray(value))
    return value.flatMap((v, i) => schemaViolations(v, schema.items, `${label}[${i}]`));
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const missing = ((schema.required ?? []) as string[])
      .filter((k) => obj[k] === undefined)
      .map((k) => (at ? `${at}.${k}` : k));
    const nested = Object.entries(schema.properties ?? {})
      .filter(([k]) => obj[k] !== undefined)
      .flatMap(([k, sub]) => schemaViolations(obj[k], sub, at ? `${at}.${k}` : k));
    return [...missing, ...nested];
  }
  return [];
}

export function missingRequiredFields(
  content: any[],
  required: string[],
  tools: any[] | undefined,
): string[] | null {
  const tu = (content ?? []).find((b) => b?.type === 'tool_use' && required.includes(b?.name));
  if (!tu) return null;
  return schemaViolations(tu.input ?? {}, (tools ?? []).find((t) => t?.name === tu.name)?.input_schema);
}

export function nudgeTurns(
  content: any[],
  required: string[],
  missing: string[] | null,
): Array<{ role: string; content: unknown }> {
  const said = (content ?? [])
    .filter((b) => b?.type === 'text' && b.text)
    .map((b) => ({ type: 'text' as const, text: String(b.text) }));
  return [
    {
      role: 'assistant',
      content: said.length ? said : [{ type: 'text' as const, text: '(no answer)' }],
    },
    {
      role: 'user',
      content: `Call ${required.length === 1 ? `the ${required[0]} tool` : 'one of the tools'} now with your answer${missing?.length ? ` — your call was missing the required field(s): ${missing.join(', ')}` : ''}.`,
    },
  ];
}

export function noThinkingFor(model: string): { thinking?: { type: 'between_tools' | 'disabled' } } {
  if (/claude-sonnet[-/]5-5(?:$|[-/])/.test(model)) return { thinking: { type: 'between_tools' } };
  if (/claude-(?:haiku|sonnet|opus)[-/]5(?:-\d{8})?$|claude-haiku[-/]5-5(?:$|[-/])/.test(model))
    return { thinking: { type: 'disabled' } };
  return {};
}

// A mediated call waits this long for its answer unless the caller sets its own time. A direct call waits the same.
export const DIRECT_TIMEOUT_MS = 300000;

// The gateway's SDK tries twice more when Anthropic is busy or the connection drops. So does a direct call.
const RETRIES = 2;
async function sendWithRetry(send: (body: string) => Promise<Response>, body: string): Promise<Response> {
  for (let tried = 0; ; tried++) {
    let wait = 500 * 2 ** tried;
    try {
      const response = await send(body);
      const busy = [408, 409, 429].includes(response.status) || response.status >= 500;
      if (!busy || tried === RETRIES) return response;
      const asked = Number(response.headers.get('retry-after')) * 1000;
      if (asked > 0 && asked <= 60000) wait = asked;
    } catch (error) {
      if (tried === RETRIES || (error as Error)?.name === 'TimeoutError') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** Anthropic's refusal, with its status and its own words. */
export async function anthropicError(response: Response): Promise<Error & { status: number }> {
  const text = await response.text().catch(() => '');
  let detail = text;
  try {
    const { error } = JSON.parse(text) as { error: { type: string; message: string } };
    detail = `${error.type}: ${error.message}`;
  } catch {
    /* not Anthropic's error shape: keep the text */
  }
  return Object.assign(Error(`Anthropic failed: ${response.status} ${detail}`.trim().slice(0, 300)), {
    status: response.status,
  });
}

/** Does Anthropic answer with our key? It lists models, so it costs nothing. Never throws. */
export async function probeAnthropic(
  timeoutMs = 10000,
  request: typeof fetch = fetch,
): Promise<{ ok: boolean; error: string | null }> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, error: 'ANTHROPIC_API_KEY unset' };
  try {
    const response = await request('https://api.anthropic.com/v1/models?limit=1', {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'anthropic-version': '2023-06-01', 'x-api-key': key },
    });
    return response.ok ? { ok: true, error: null } : { ok: false, error: (await anthropicError(response)).message };
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 200) };
  }
}

// Direct Messages API only. The gateway owns compatibility for mediated calls.
export async function directMessages(
  request: (body: string) => Promise<Response>,
  asked: {
    model: string;
    max_tokens?: number;
    system: string;
    messages: unknown[];
    tools?: Array<{ name: string }>;
    tool_choice?: { type: string; name?: string };
  },
) {
  const send = (text: string) => sendWithRetry(request, text);
  const body = { ...asked, ...noThinkingFor(asked.model) };
  let required = forcedToolNames(body.model, body.tool_choice, body.tools);
  if (!required) {
    const native = await send(JSON.stringify(body));
    if (native.status !== 400 || !['any', 'tool'].includes(body.tool_choice?.type ?? '')) return native;
    const error = await native.clone().text();
    if (
      !/tool.choice|forced tool/i.test(error) ||
      !/unsupported|not supported|does not support|cannot|not allowed/i.test(error)
    )
      return native;
    required =
      body.tool_choice?.type === 'tool'
        ? [body.tool_choice.name!]
        : (body.tools ?? []).map((t) => t.name);
  }
  const compat = {
    ...body,
    system: body.system + compatInstruction(required),
    tool_choice: { type: 'auto' },
  };
  const first = await send(JSON.stringify(compat));
  if (!first.ok) return first;
  const { content } = (await first.clone().json()) as { content: any[] };
  const missing = missingRequiredFields(content, required, body.tools);
  if (missing && !missing.length) return first;
  return send(
    JSON.stringify({
      ...compat,
      messages: [...body.messages, ...nudgeTurns(content, required, missing)],
    }),
  );
}

// Same Messages path as Life. A direct installation has no lens event or judge job.
export async function directProducer(
  surfaceId: string,
  req: {
    intent: string;
    model: string;
    maxTokens?: number;
    system: string;
    messages?: unknown[];
    user?: string;
    tools?: Array<{ name: string }>;
    toolChoice?: { type: string; name?: string };
    timeoutMs?: number;
  },
  correlationId: string,
) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw Error('ANTHROPIC_API_KEY unset');
  const started = Date.now();
  const response = await directMessages(
    (body) =>
      fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(req.timeoutMs ?? DIRECT_TIMEOUT_MS),
        headers: {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          'x-api-key': key,
        },
        body,
      }),
    {
      model: req.model,
      max_tokens: req.maxTokens,
      system: req.system,
      messages: req.messages ?? [{ role: 'user', content: req.user ?? '' }],
      tools: req.tools,
      tool_choice: req.toolChoice,
    },
  );
  if (!response.ok) throw await anthropicError(response);
  const message = (await response.json()) as {
    content: any[];
    model: string;
    stop_reason: string | null;
    usage: { input_tokens: number; output_tokens: number };
  };
  if (!Array.isArray(message.content)) throw Error('Missing Anthropic content');
  return {
    content: message.content.filter((b) => b.type === 'text' || b.type === 'tool_use'),
    model: message.model,
    stop_reason: message.stop_reason,
    usage: message.usage,
    surfaceId,
    correlationId,
    keyUsed: 'direct',
    durationMs: Date.now() - started,
  };
}
