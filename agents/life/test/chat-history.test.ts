import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { datedHistory, sentStamp } from '../src/chat/history';
const NOW = new Date('2026-11-07T22:13:33Z');

describe('sentStamp', () => {
  it('names the day, time and age of an older message', () => {
    expect(sentStamp('2026-10-10T12:55:40Z', NOW)).toBe('[Sent Sat, Oct 10, 8:55 AM ET, 28 days ago]');
  });
  it('says today for a message sent earlier the same ET day', () => {
    expect(sentStamp('2026-11-07T19:55:32Z', NOW)).toBe('[Sent today, 2:55 PM ET]');
  });
  it('uses the ET day, not the UTC one', () => {
    expect(sentStamp('2026-11-07T04:30:00Z', NOW)).toBe('[Sent Fri, Nov 6, 11:30 PM ET, yesterday]');
  });
  it('flags a message with no send time instead of passing it as current', () => {
    expect(sentStamp(undefined, NOW)).toBe('[Sent: time not recorded]');
    expect(sentStamp('garbage', NOW)).toBe('[Sent: time not recorded]');
  });
});

describe('datedHistory', () => {
  it('stamps the Oct 10 farm request so "today" is anchored to Oct 10', () => {
    const out = datedHistory([
      { role: 'user', content: "Put the farm on Child's kiosk for today, 1 to 4", sentAt: '2026-10-10T12:55:40Z' },
      { role: 'assistant', content: 'Done.', sentAt: '2026-10-10T12:56:20Z' } as any,
      { role: 'user', content: 'how long has this solar storm been going on?', sentAt: '2026-11-07T19:55:32Z' },
      { role: 'assistant', content: 'Not much of a storm right now.' },
    ], NOW);
    expect(out[0]).toEqual({ role: 'user', content: "[Sent Sat, Oct 10, 8:55 AM ET, 28 days ago]\nPut the farm on Child's kiosk for today, 1 to 4" });
    expect(out[1]).toEqual({ role: 'assistant', content: 'Done.' });
    expect(out[2].content.startsWith('[Sent today, 2:55 PM ET]\n')).toBe(true);
    expect(out[3]).toEqual({ role: 'assistant', content: 'Not much of a storm right now.' });
    expect(out.every(m => !('sentAt' in m))).toBe(true);
  });
  it('tolerates a missing history', () => {
    expect(datedHistory(undefined as any, NOW)).toEqual([]);
  });
});
