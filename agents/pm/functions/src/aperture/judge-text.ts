export function keepEnds(s: string, max: number, head: number): string {
  if (s.length <= max) return s;
  const tail = max - head;
  return `${s.slice(0, head)}\n…[${s.length - max} chars of the middle omitted — the start and the most recent part are kept]…\n${s.slice(-tail)}`;
}
