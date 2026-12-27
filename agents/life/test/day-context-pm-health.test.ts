import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { formatDayContext } from '../src/brain/day-context';

const ctx = (components: any): any => ({
  date: '2026-10-15', calendar: null, work: null, claudePlan: null,
  workload: { health: 'red', pendingItems: 0, escalations: 0, qualityFailures: 0, components },
});

describe('formatDayContext — PM per-component health visible to brain ticks', () => {
  it('surfaces a degraded component by id + status + detail (a tick can reason over the specific red)', () => {
    const out = formatDayContext(ctx([
      { id: 'clickup_webhook', category: 'connection', status: 'red', detail: 'NOT registered on ClickUp' },
      { id: 'zoom',            category: 'credential', status: 'green', detail: 'Zoom token OK' },
    ]));
    expect(out).toContain('PM health: 1 NOT green');
    expect(out).toContain('clickup_webhook=red');
    expect(out).toContain('NOT registered on ClickUp');
    expect(out).not.toContain('zoom=');
  });

  it('reports all-green when every component is green', () => {
    const out = formatDayContext(ctx([{ id: 'x', category: 'connection', status: 'green', detail: 'ok' }]));
    expect(out).toContain('all 1 components green');
  });

  it('omits the PM-health line when PM emitted no components (back-compat with older snapshots)', () => {
    expect(formatDayContext(ctx(null))).not.toContain('PM health:');
  });
});
