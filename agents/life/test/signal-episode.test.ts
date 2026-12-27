import { describe, it, expect } from 'vitest';
import { episodeDecision } from '../src/signals/processor';

const fire = (ruleId: string, severity: 'warning' | 'critical') => ({ ruleId, label: ruleId, dataPoint: 'x', value: 1, severity });
const st = (...firing: string[]) => Object.fromEntries(['a', 'b', 'c', 'd'].map(r => [r, { state: firing.includes(r) ? 'firing' : 'armed' }]));

describe('signal episode dedup — the 2026-10-10 storm replayed', () => {
  it('4 fires over 3 evaluations → 2 announcements (new episode, then the escalation); the lesser later fire is absorbed', () => {
    const t = (h: number) => new Date(`2026-10-10T${h}:00:00Z`);
    let d = episodeDecision(null, [fire('wind', 'warning')], st('a'), false, t(17));
    expect(d.announce).toHaveLength(1); let ep = d.episode!;
    d = episodeDecision(ep, [fire('kp-severe', 'critical'), fire('bz', 'warning')], st('a', 'b', 'c'), false, t(18));
    expect(d.announce).toEqual([[fire('kp-severe', 'critical'), fire('bz', 'warning')]]);
    expect(d.escalation).toBe(true); ep = d.episode!;
    d = episodeDecision(ep, [fire('kp-elevated', 'warning')], st('a', 'b', 'c', 'd'), false, t(19));
    expect(d.announce).toEqual([]); expect(d.suppressed).toHaveLength(1);
    d = episodeDecision(ep, [], st(), false, t(23));
    expect(d.episode).toBeNull();
    expect(episodeDecision(null, [fire('wind', 'warning')], st('a'), false, t(23)).announce).toHaveLength(1);
  });
  it('event (wake-triggered) signals keep one item per fire — the brief path is untouched', () => {
    expect(episodeDecision(null, [fire('a', 'warning'), fire('b', 'warning')], st('a', 'b'), true, new Date()).announce).toHaveLength(2);
  });
});
