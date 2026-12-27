import './fixtures/profile';
import { describe, it, expect, beforeEach } from 'vitest';
import { sendCommand, ExchangeError } from '../src/exchange/se-client';
import { flush } from '../src/platform/flush-context';

const answer = (status: number, body: unknown) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
beforeEach(() => { process.env.RUPERT_LIFE_SWARM_KEY = 'k'; });

describe('sendCommand', () => {
  it("returns the target's reply", async () => {
    const r = await sendCommand<{ unresolvedAlerts: unknown[] }>('WORK_ALERTS_QUERY', { limit: 5 }, { to: 'rupert-pm', fetchFn: answer(200, { commandId: 'c9', status: 'accepted', reply: { unresolvedAlerts: [] } }) as any });
    expect(r).toEqual({ commandId: 'c9', status: 'accepted', reply: { unresolvedAlerts: [] } });
  });

  it('a delivery the target refused throws with its reason (the SE says dead)', async () => {
    await expect(sendCommand('OTTO_ADMIN', { op: 'getSchedule' }, { to: 'rupert-otto', fetchFn: answer(200, { commandId: 'c1', status: 'dead', error: 'HTTP 403: not from rupert-life' }) as any }))
      .rejects.toThrow(/OTTO_ADMIN c1 failed at rupert-otto: HTTP 403/);
  });

  it('an SE refusal, an unreachable SE and a missing key all throw, never return as if delivered', async () => {
    await expect(sendCommand('CLICKUP_QUERY', {}, { to: 'rupert-pm', fetchFn: answer(400, { error: "unknown command type 'CLICKUP_QUERY'" }) as any })).rejects.toBeInstanceOf(ExchangeError);
    await expect(sendCommand('CLICKUP_QUERY', {}, { to: 'rupert-pm', fetchFn: (async () => { throw new TypeError('fetch failed'); }) as any })).rejects.toThrow(/unreachable/);
    delete process.env.RUPERT_LIFE_SWARM_KEY;
    await expect(sendCommand('CLICKUP_QUERY', {}, { to: 'rupert-pm' })).rejects.toThrow(/RUPERT_LIFE_SWARM_KEY/);
  });
  it('sends production by default, and eval inside a flush run, so an audit is never a production hop', async () => {
    const seen: string[] = [];
    const fetchFn = (async (_u: string, init: any) => { seen.push(init.headers['x-rupert-run-mode']); return new Response(JSON.stringify({ commandId: 'c', status: 'accepted' })); }) as any;
    await sendCommand('WORK_ALERTS_QUERY', {}, { to: 'rupert-pm', fetchFn });
    await flush.run('t', async () => { await sendCommand('OTTO_ADMIN', { op: 'getSchedule' }, { to: 'rupert-otto', fetchFn }); });
    expect(seen).toEqual(['production', 'eval']);
  });
});
