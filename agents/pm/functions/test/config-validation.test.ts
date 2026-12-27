import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, saveConfig } from '../src/firestore/config';
import { validateConfigPatch } from '../src/firestore/config-validation';
const store = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: { doc: () => ({}), runTransaction: async (fn: any) => fn({ get: async () => ({ data: () => ({}) }), set: (_ref: unknown, ...args: any[]) => store.set(...args) }) } }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
it('accepts every declared default and preserves a partial update', async () => {
  expect(validateConfigPatch(DEFAULT_CONFIG, DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
  await saveConfig({ responseMode: 'draft-only', writingTone: 7 });
  expect(store.set).toHaveBeenCalledExactlyOnceWith({ responseMode: 'draft-only', writingTone: 7 }, { merge: true });
});
it.each([
  null, [], 'automated', { unknownSetting: true }, { responseMode: 'automatic' },
  { responseMode: true }, { receiptAckEnabled: 'false' }, { claudeMaxChatTurns: 10000 },
  { writingTone: -1 }, { fuzzyMatchThreshold: 1.1 }, { calendarDaysContext: Infinity },
  { responseTimingBusinessStart: '25:00' }, { workdayStartHour: 18, workdayEndHour: 9 },
  { responseTimingMinMinutes: 50, responseTimingMaxMinutes: 10 }, { responseTimingMinMinutes: 300 },
  { claudeRetryDelaysMs: ['100'] }, { monitoredEmployees: ['invalid'] },
  { proactiveConflictResolutionRules: [{ id: 'x', matcher: { arbitrary: true } }] },
  { transcriptConfidenceThresholds: { project: 1.2 } },
  { meetingCheckDelaysMinutes: [] }, { meetingCheckDelaysMinutes: [0] }, { meetingCheckDelaysMinutes: [20, 2000] },
  { meetingCheckDelaysMinutes: [1, 2, 3, 4, 5, 6, 7] }, { meetingCheckDelaysMinutes: ['20'] },
  { zoomPersonalRoomUrl: 'http://example.com' },
  { perBrandDraftTriggers: { '../path': ['complete'] } },
])('rejects unsafe or malformed updates without writes: %j', async input => {
  await expect(saveConfig(input as any)).rejects.toThrow();
  expect(store.set).not.toHaveBeenCalled();
});
it('preserves the direct-reply lock', async () => {
  await saveConfig({ allowDirectReply: true } as any);
  expect(store.set).not.toHaveBeenCalled();
});
