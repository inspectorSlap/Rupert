import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
const delivered: any[] = [];
vi.mock('../src/comms/deliver', async (orig) => ({ ...(await orig<any>()), deliver: vi.fn(async (e: any) => { delivered.push(e); return { feedId: 'f', pushed: false, reason: '' }; }) }));
import { sleepPost, calendarChangePost, lifeEventPost, post, hm, type CalEvent } from '../src/comms/life-posts';
import { DELIVERY_SOURCES, pushDecision } from '../src/comms/deliver';
import { parseLifeEvent } from '../src/ingest/life-events';

describe('sleep', () => {
  it('one post with the hours, the times, the score and the stages', () => {
    const p = sleepPost('2026-11-15', { startTime: '2026-11-15T06:10:00Z', endTime: '2026-11-15T13:40:00Z', totalDurationMinutes: 425, sleepScore: 83, deepMinutes: 67, remMinutes: 80 })!;
    expect(p.title).toBe('Slept 7h 5m');
    expect(p.body).toBe('1:10 AM to 8:40 AM. Score 83. deep 1h 7m, REM 1h 20m.');
    expect(p.category).toBe('sleep');
  });
  it('no post without a duration or times', () => expect(sleepPost('d', { totalDurationMinutes: 300 })).toBeNull());
});

describe('places: a stop is never posted', () => {
  it('the location ingest posts nothing to the feed', () => {
    const src = readFileSync(join(__dirname, '../src/ingest/location.ts'), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/comms\/(life-posts|deliver)'/);
    expect(src).not.toMatch(/\b(post|deliver)\(/);
  });
});

describe('calendar changes: only the ones Rupert made', () => {
  const ev = (id: string, start: string, title = id): CalEvent => ({ id, title, start, end: start });
  it('a Rupert write posts added, moved, renamed and removed, in the same words as before', () => {
    const was = ev('p1', '2026-11-25T20:00:00Z', 'Pickup');
    const now = ev('p1', '2026-11-25T18:00:00Z', 'Pickup');
    expect(calendarChangePost({ change: 'moved', event: now, before: was })).toEqual({
      source: 'calendar', category: 'calendar', title: 'Moved: Pickup',
      body: 'Wed, Nov 25, 3:00 PM → Wed, Nov 25, 1:00 PM', grounding: { eventId: 'p1', change: 'moved' },
    });
    expect(calendarChangePost({ change: 'added', event: { ...now, location: 'School' } })).toMatchObject({ title: 'Added: Pickup', body: 'Wed, Nov 25, 1:00 PM, School' });
    expect(calendarChangePost({ change: 'renamed', event: ev('p1', '2026-11-25T18:00:00Z', 'Pickup Child'), before: now })).toMatchObject({ title: 'Renamed: Pickup Child', body: 'Was "Pickup", Wed, Nov 25, 1:00 PM' });
    expect(calendarChangePost({ change: 'removed', event: ev('p2', '2026-11-26T20:00:00Z', 'Pickup') })).toMatchObject({ title: 'Removed: Pickup', body: 'Was Thu, Nov 26, 3:00 PM', grounding: { change: 'removed' } });
    expect(calendarChangePost({ change: 'added', event: { id: 'h', title: 'Holiday', start: '2026-11-26', isAllDay: true } }).body).toBe('Thu, Nov 26, all day');
  });
  it('posting it puts it in the feed, no push', async () => {
    await post(calendarChangePost({ change: 'removed', event: ev('p2', '2026-11-26T20:00:00Z', 'Pickup') }));
    expect(delivered.at(-1)).toMatchObject({ source: 'calendar', category: 'calendar', title: 'Removed: Pickup', suppressPush: true, madeBy: { kind: 'code' } });
  });
  it('the calendar sync never posts a change (a diff cannot tell who made it)', () => {
    const src = readFileSync(join(__dirname, '../src/ingest/calendar.ts'), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/comms\/(life-posts|deliver)'/);
    expect(src).not.toMatch(/\b(post|deliver)\(/);
  });
});

describe('life events', () => {
  it('logged, ended, retracted', () => {
    expect(lifeEventPost('logged', { id: 'x', label: 'Back pain', start: '2026-11-14', end: null })).toMatchObject({ title: 'Logged: Back pain', body: 'since Sat, Nov 14' });
    expect(lifeEventPost('ended', { id: 'x', label: 'Back pain', start: '2026-11-10', end: '2026-11-14' }).title).toBe('Ended: Back pain');
    expect(lifeEventPost('retracted', { id: 'x', kind: 'illness' }).title).toBe('Retracted: illness');
  });
  it('the card carries the dates, the kind and the whole note, however long', () => {
    const note = `Ate out four nights running. ${'Burger, fries, wine. '.repeat(60)}END`;
    const ev = { id: 'x', label: 'Dining-out run', kind: 'diet', start: '2026-11-19', end: '2026-11-22', note };
    for (const change of ['logged', 'ended', 'retracted'] as const) expect(lifeEventPost(change, ev).body).toBe(`Thu, Nov 19 to Sun, Nov 22 · diet\n\n${note}`);
  });
  it('what he said is saved whole: neither the label nor the note is cut', () => {
    const label = 'L'.repeat(400), note = 'N'.repeat(3000);
    expect(parseLifeEvent({ kind: 'diet', label, start: '2026-11-19', note }, new Date('2026-11-24T12:00:00Z'))).toMatchObject({ label, note });
  });
});

describe('never pushed', () => {
  it('every life-post source is feed-only, and post() asks for no push', async () => {
    for (const s of ['sleep', 'calendar', 'life-events', 'location-signal'] as const) {
      expect(DELIVERY_SOURCES[s].defaultPush).toBe('never');
      expect(pushDecision({ source: s, suppressPush: true }).push).toBe(false);
    }
    await post(lifeEventPost('logged', { id: 'x', label: 'Gym', start: '2026-11-14' }));
    expect(delivered.at(-1)).toMatchObject({ suppressPush: true, source: 'life-events' });
  });
  it('leaving and getting home are never posted', () => {
    const src = readFileSync(join(__dirname, '../src/ingest/location.ts'), 'utf8');
    expect(src).not.toMatch(/post\([^)]*home_(departure|arrival)/);
    expect(src).toContain('drainPlaceQuestionsAtArrival(nowMs)');
  });
  it('hm', () => { expect(hm(45)).toBe('45m'); expect(hm(120)).toBe('2h'); });
});
