export function replacing(data: Record<string, unknown>): { mergeFields: string[] } {
  const keys = Object.keys(data);
  const dotted = keys.find(k => k.includes('.'));
  if (dotted) throw new Error(`replacing(): "${dotted}" is a field path; name top-level fields only`);
  return { mergeFields: keys };
}
