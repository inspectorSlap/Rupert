#!/usr/bin/env node
// Refuse a deploy whose surfaces the lens doesn't serve yet: an undeclared surface fails every call, and an unrouted one
// is answered by the lens's default model. Compares this agent's checked-in copy (functions/test/fixtures/contract.home.json)
// with the contract the lens serves now. Ported from Otto scripts/check-published-contract.mjs.
//
//   HOLONOGRAPH_AGENT_TOKEN=... node scripts/check-published-contract.mjs      after `npm run build` in functions/
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const COPY = new URL('../functions/test/fixtures/contract.home.json', import.meta.url);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
// What a call depends on. Descriptions may be reworded in the contract without stopping a deploy.
const shape = (s) => ({
  role: s.role ?? null, judgePendingStalenessMs: s.judgePendingStalenessMs ?? null,
  dimensions: s.dimensions.map((d) => ({ id: d.id, judgeSurfaceId: d.judgeSurfaceId ?? null, passThreshold: d.passThreshold ?? null })).sort(byId),
  columns: (s.substrateColumns ?? []).map((c) => c.id).sort(),
});

/** Each way the published contract falls short of the copy; [] when the deploy may go ahead. Pure. */
export function contractProblems(published, copy) {
  const out = [];
  for (const want of copy.surfaces) {
    const found = published.surfaces.filter((s) => s.id === want.id);
    if (found.length !== 1) out.push(`${want.id}: declared ${found.length} times`);
    else if ((found[0].status ?? 'active') !== 'active') out.push(`${want.id}: ${found[0].status}, not active`);
    else if (!isDeepStrictEqual(shape(found[0]), shape(want))) out.push(`${want.id}: its dimensions or columns differ from our copy`);
  }
  for (const want of copy.routings) {
    const found = (published.routings ?? []).filter((r) => r.surfaceId === want.surfaceId).map((r) => r.lightSourceId);
    if (!isDeepStrictEqual(found, [want.lightSourceId])) out.push(`${want.surfaceId}: routed to ${found.join(', ') || 'nothing'}, not ${want.lightSourceId}`);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { default: lens } = await import('../functions/lib/platform/lens-call.js');
  const problems = contractProblems(await lens.readActiveSurfaceContract('production'), JSON.parse(readFileSync(COPY, 'utf8')));
  if (problems.length) { console.error(`the lens is not ready for this deploy:\n  ${problems.join('\n  ')}`); process.exit(1); }
  console.log('the published contract serves every surface this build calls');
}
