// Stands in for Claude, so a local run is free. It fills in a tool the caller requires and otherwise says it is a
// pretend answer. It proves the plumbing, never the quality of an answer: use --model claude or --model lens for that.
const asText = (content) => (typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));

function fill(schema = {}, name = '') {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum.find((v) => v !== null) ?? null;
  const branch = schema.anyOf ?? schema.oneOf;
  if (branch) return fill(branch.find((s) => s.type !== 'null') ?? branch[0], name);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  if (type === 'object' || schema.properties) return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((key) => [key, fill(schema.properties?.[key], key)]));
  if (type === 'array') return schema.minItems ? [fill(schema.items, name)] : [];
  if (type === 'number' || type === 'integer') return /score/i.test(name) ? 8 : /confidence/i.test(name) ? 0.9 : (schema.minimum ?? 1);
  if (type === 'boolean') return false;
  if (schema.format === 'date-time') return new Date().toISOString();
  if (/date/i.test(name)) return new Date().toISOString().slice(0, 10);
  return `Pretend ${name.replaceAll('_', ' ') || 'text'}`;
}

/** The tool this call must use, if any. Newer models take the requirement as an instruction instead of tool_choice. */
function requiredTool(body) {
  const tools = body.tools ?? [];
  const forced = body.tool_choice?.type === 'tool' ? body.tool_choice.name : body.tool_choice?.type === 'any' ? tools[0]?.name : undefined;
  if (forced) return tools.find((t) => t.name === forced);
  const told = /Respond ONLY by calling (?:the|one of these tools:) ([\w-]+)/.exec(asText(body.system))?.[1];
  return tools.find((t) => t.name === told);
}

/** `scripted(body)` may return a whole answer: { text } or { tool, input }. */
function pretend(body, scripted = () => undefined) {
  const tool = requiredTool(body);
  const asked = asText([...(body.messages ?? [])].reverse().find((m) => m.role === 'user' && asText(m.content))?.content).trim();
  const answer = scripted(body) ?? (tool ? { tool: tool.name, input: fill(tool.input_schema) } : { text: `This is a pretend answer from the local run, so no model was asked. The question was: "${asked.slice(-300)}"` });
  return {
    id: `msg_local_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null,
    stop_reason: answer.tool ? 'tool_use' : 'end_turn',
    content: answer.tool ? [{ type: 'tool_use', id: `toolu_local_${Date.now()}`, name: answer.tool, input: answer.input }] : [{ type: 'text', text: answer.text }],
    usage: { input_tokens: Math.ceil(JSON.stringify(body).length / 4), output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  };
}
module.exports = { asText, fill, pretend };
