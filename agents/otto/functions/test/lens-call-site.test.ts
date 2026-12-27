/** The real client on a fake network: each event's call site names the line that called lensCall. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { lensCall, type LensCallDeps, type LensRequest } from '../src/swarm/lens-call';
import { callRecord } from './helpers/fake-lens';

const TOOL = { name: 'compose_skin', input_schema: { type: 'object', required: ['safe', 'name'], properties: { safe: { type: 'boolean' }, name: { type: 'string' } } } };
const REQ: LensRequest = {
  intent: 'otto-skin', model: 'claude-sonnet-5-5', maxTokens: 1024, system: 'SYS', messages: [{ role: 'user', content: 'hi' }],
  tools: [TOOL], toolChoice: { type: 'tool', name: 'compose_skin' }, correlationId: 'otto-1',
};
const answer = (content: unknown[]) => ({ ok: true, requestId: 'r', lightSourceId: 'anthropic/claude-sonnet/5-5', servedModel: 'claude-sonnet-5-5', content, stopReason: 'tool_use', tokens: { input: 1, output: 1 }, costUsd: 0, latencyMs: 1, keyId: 'personal' });
const VALID = answer([{ kind: 'tool_use', toolUseId: 't', toolName: 'compose_skin', input: { safe: true, name: 'Kirby' } }]);
const NO_TOOL = answer([{ kind: 'text', text: 'no tool' }]);

function fakeLens(replies: unknown[]) {
  const events: any[] = [];
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/holonograph/messages')) {
      const result = replies.shift();
      return reply({ callId: 'c', correlationId: body.correlationId, surfaceId: body.surfaceId, lightSourceId: 'anthropic/claude-sonnet/5-5', result, record: callRecord('c', body, 'anthropic/claude-sonnet/5-5', result) });
    }
    events.push(body);
    return reply({ eventId: body.eventId });
  }));
  return events;
}
const deps: LensCallDeps = {
  loadClient: async () => import('@holonograph/client'),
  activeLensVersion: async () => 'lv-1',
  loadTypes: async () => import('@holonograph/types-public'),
  plan: (() => ({ output: '', judges: [], subjectColumns: {} })) as any,
  enqueueJudge: vi.fn(async () => {}),
};

beforeEach(() => { process.env.HOLONOGRAPH_AGENT_TOKEN = 'token'; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.HOLONOGRAPH_AGENT_TOKEN; });

describe('the call site on the event', () => {
  it.each([
    ['the first answer', [VALID]],
    ['the nudge', [NO_TOOL, VALID]],
  ])('names the caller of lensCall on %s', async (_, replies) => {
    const events = fakeLens([...replies]);
    await lensCall('otto.skin-compose-v1', REQ, deps);
    expect(events.at(-1).callSiteId).toContain('lens-call-site.test.ts');
    expect(events.at(-1).callSiteProvenance).toBe('observed');
  });
});
