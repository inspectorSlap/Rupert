import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn() }));
import { agentAlertPush } from '../src/exchange/subscriber';
import { handleSwarmSignal } from '../src/swarm/signal';

const alert = (o: Record<string, any> = {}) => ({
  sourceAgent: 'swarm_exchange', sequenceNumber: 7, alertCategory: 'unhandled_event', severity: 'high',
  summary: "unknown command type 'DIGEST_PENDING' from rupert-pm", sourceContext: { entityId: 'DIGEST_PENDING', entityType: 'exchange_command' },
  generatedAt: '2026-10-18T12:00:00Z', ...o,
});

describe('agentAlertPush', () => {
  it('pages a high exchange alert as a warning on swarm-alert', () => {
    const p = agentAlertPush(alert())!;
    expect(p.source).toBe('swarm-alert');
    expect(p.severity).toBe('warning');
    expect(p.title).toContain('Swarm exchange');
    expect(p.title).toContain('unhandled event');
    expect(p.body).toContain('DIGEST_PENDING');
    expect(p.dedupKey).toBe('agent-alert:swarm_exchange:7');
    expect(p.grounding).toMatchObject({ entityId: 'DIGEST_PENDING', entityType: 'exchange_command' });
  });

  it('pages critical as critical', () => {
    expect(agentAlertPush(alert({ severity: 'critical', sourceAgent: 'rupert_pm' }))!.severity).toBe('critical');
  });

  it('keeps anything below high feed-only', () => {
    expect(agentAlertPush(alert({ severity: 'info' }))).toBeNull();
    expect(agentAlertPush({})).toBeNull();
  });
});

describe('handleSwarmSignal', () => {
  it('answers not-ok for a type it does not handle (so the exchange dead-letters + alerts)', async () => {
    const r = await handleSwarmSignal({ type: 'VOICE_PROPOSAL', commandId: 'c1', payload: {} }, 's3cret', 's3cret');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('VOICE_PROPOSAL');
  });

  it('still rejects a bad secret as Unauthorized', async () => {
    expect(await handleSwarmSignal({ type: 'AGENT_ALERT', payload: {} }, 's3cret', 'nope')).toEqual({ ok: false, error: 'Unauthorized' });
  });
});
