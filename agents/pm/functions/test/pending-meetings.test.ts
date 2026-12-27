import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));

import { fakeFirestore } from './helpers/fake-firestore';
import { getPendingMeetings } from '../src/firestore/db';
import { MEETING_TTL_DAYS } from '../src/utils/constants';

const DAY = 86_400_000;
const at = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const meeting = (over: Record<string, unknown>) => ({
  messageId: 'm', threadId: 't', fromEmail: 'a@client.test', fromName: 'A', subject: 'S',
  durationMinutes: 30, dateConstraints: 'next week', proposedSlots: [], status: 'pending', ...over,
});

beforeEach(() => { fs.current = fakeFirestore(); });

describe('getPendingMeetings', () => {
  it('two pending meetings both survive a read, and stay pending', async () => {
    const now = Date.now();
    fs.current.seed('pendingMeetings', 'newer', meeting({ threadId: 't2', fromEmail: 'b@client.test', createdAt: at(now - 60_000) }));
    fs.current.seed('pendingMeetings', 'older', meeting({ threadId: 't1', createdAt: at(now - 3_600_000) }));

    const first = await getPendingMeetings();
    const second = await getPendingMeetings();

    expect(first.map((m) => m.id).sort()).toEqual(['newer', 'older']);
    expect(second.map((m) => m.id).sort()).toEqual(['newer', 'older']);
    expect(fs.current.doc('pendingMeetings', 'older').status).toBe('pending');
    expect(fs.current.doc('pendingMeetings', 'newer').status).toBe('pending');
  });

  it('is a read: it writes nothing', async () => {
    const now = Date.now();
    fs.current.seed('pendingMeetings', 'a', meeting({ createdAt: at(now - 1000) }));
    fs.current.seed('pendingMeetings', 'b', meeting({ status: 'conflict', createdAt: at(now - 2000) }));
    fs.current.seed('pendingMeetings', 'c', meeting({ createdAt: at(now - 3000) }));

    expect(await getPendingMeetings()).toHaveLength(3);
    expect(fs.current.writes).toHaveLength(0);
  });

  it('leaves out closed meetings and ones older than MEETING_TTL_DAYS, without touching them', async () => {
    const now = Date.now();
    fs.current.seed('pendingMeetings', 'open', meeting({ createdAt: at(now - DAY) }));
    fs.current.seed('pendingMeetings', 'expired', meeting({ createdAt: at(now - (MEETING_TTL_DAYS + 1) * DAY) }));
    fs.current.seed('pendingMeetings', 'booked', meeting({ status: 'booked', createdAt: at(now - DAY) }));
    fs.current.seed('pendingMeetings', 'held', meeting({ status: 'held', createdAt: at(now - DAY) }));

    expect((await getPendingMeetings()).map((m) => m.id)).toEqual(['open']);
    expect(fs.current.doc('pendingMeetings', 'expired').status).toBe('pending');
    expect(fs.current.writes).toHaveLength(0);
  });
});
