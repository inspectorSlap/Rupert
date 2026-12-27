import { describe, it, expect, vi, beforeEach } from 'vitest';

const written: any[] = [];
const prevCache = {
  events: [
    { id: 'p1', title: 'Activity', start: '2025-04-25T20:00:00Z', end: '2025-04-25T20:30:00Z', isAllDay: false },
    { id: 'p2', title: 'Activity', start: '2025-04-26T20:00:00Z', end: '2025-04-26T20:30:00Z', isAllDay: false },
    { id: 'p3', title: 'Activity', start: '2025-04-27T20:00:00Z', end: '2025-04-27T20:30:00Z', isAllDay: false },
  ],
  syncedAt: { toMillis: () => Date.parse('2025-04-23T12:00:00Z') },
};
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: () => ({ get: async () => ({ data: () => prevCache }), set: async (d: any) => { written.push(d); } }) }) },
  admin: { firestore: { FieldValue: { serverTimestamp: () => 'ts' } } },
}));
const operatorEdited = [
  { id: 'p1', title: 'Activity', start: '2025-04-25T18:00:00Z', end: '2025-04-25T18:30:00Z', isAllDay: false },
  { id: 'n1', title: 'Workshop', start: '2025-04-24T01:00:00Z', end: '2025-04-24T02:00:00Z', isAllDay: false },
];
vi.mock('../src/gmail/calendar', () => ({ getPersonalEvents: vi.fn(async () => operatorEdited) }));
const published: any[] = [];
vi.mock('../src/signals/outputs', () => ({ publishSignalOutput: vi.fn(async (...a: any[]) => { published.push(a); }) }));
const delivered: any[] = [];
vi.mock('../src/comms/deliver', async (orig) => ({ ...(await orig<any>()), deliver: vi.fn(async (e: any) => { delivered.push(e); return { feedId: 'f', pushed: false, reason: '' }; }) }));

import { syncCalendarCache } from '../src/ingest/calendar';

describe('calendar sync and the feed', () => {
  beforeEach(() => { written.length = 0; published.length = 0; delivered.length = 0; });
  it('a change Operator made posts nothing to the feed', async () => {
    await syncCalendarCache();
    expect(delivered).toEqual([]);
  });
  it('his edit still reaches the raw archive and the calendar signal, unchanged', async () => {
    await syncCalendarCache();
    expect(written[0].events).toEqual(operatorEdited);
    expect(published[0][0]).toBe('calendar');
    expect(published[0][2].events).toEqual(operatorEdited);
  });
});
