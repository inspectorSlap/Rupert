export function extractExchangeToolInvocations(messages: any, rawContent: any[]): string {
  const names: string[] = [];
  const collect = (blocks: any): void => {
    if (!Array.isArray(blocks)) return;
    for (const b of blocks) {
      if (b && b.type === 'tool_use' && typeof b.name === 'string' && !names.includes(b.name)) {
        names.push(b.name);
      }
    }
  };
  if (Array.isArray(messages)) {
    for (const m of messages) {
      if (m?.role === 'assistant') collect(m.content);
    }
  }
  collect(rawContent);
  return names.join(',');
}
