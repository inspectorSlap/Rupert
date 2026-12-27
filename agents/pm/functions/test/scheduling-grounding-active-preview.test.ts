import { describe, it, expect } from 'vitest';
import { assembleSchedulingGrounding } from '../src/calendar/scheduling-grounding';

const base: any = {
  email:        { from: 'Maya Lin <maya@example.com>', fromEmail: 'maya@example.com', subject: 'sync' },
  meetingReq:   { dateConstraints: 'next week', notes: 'catch up' },
  events:       [],
  openSlots:    [],
  resolved:     { searchFrom: new Date('2026-09-23T13:00:00Z'), searchDays: 5, parsedBy: 'regex' },
  userPrefs:    { workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'], dayWeights: {}, preferredWindow: {}, absoluteCutoff: 18, hardBlocks: [], softBlocks: [] },
  clientPrefs:  null,
  pendingStack: [],
  now:          new Date('2026-09-22T15:00:00Z'),
  tz:           'America/New_York',
};

describe('assembleSchedulingGrounding — grounding.active_preview', () => {
  const check = (label: string, cond: boolean) => it(label, () => expect(cond).toBe(true));

  const g1 = assembleSchedulingGrounding({ ...base, activePreview: null });
  check('emitted when none active', Object.prototype.hasOwnProperty.call(g1, 'grounding.active_preview'));
  check('is null when none active', g1['grounding.active_preview'] === 'null');

  const g2 = assembleSchedulingGrounding({ ...base, activePreview: { previewId: 'pv_123', expiresAt: '2026-09-22T15:04:00.000Z' } });
  const parsed = JSON.parse(g2['grounding.active_preview']);
  check('carries previewId', parsed?.previewId === 'pv_123');
  check('carries expiresAt', parsed?.expiresAt === '2026-09-22T15:04:00.000Z');

  const g3 = assembleSchedulingGrounding({ ...base });
  check('emitted (null) when field omitted', g3['grounding.active_preview'] === 'null');
});
