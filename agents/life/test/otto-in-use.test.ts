import './fixtures/profile';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ agents: {} as Record<string, unknown> | null, events: [] as unknown[], messages: [] as unknown[] }));
vi.mock('../src/exchange/se-client', () => ({ sendCommand: vi.fn(async () => ({ commandId: 'c', reply: { ok: true, oneoffs: [], fixtures: [] } })) }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: vi.fn(async () => ({ content: [] })) }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async () => {}) }));
vi.mock('../src/signals/reader', () => ({
  SignalReader: {
    current: vi.fn(async (id: string) => id === 'workload' ? (world.agents ? { value: { agents: world.agents } } : null)
      : id === 'calendar' ? { value: { events: world.events } } : { value: { messages: world.messages } }),
    day: vi.fn(async () => null), series: vi.fn(async () => []),
  },
}));
vi.mock('../src/firestore/admin', () => ({
  db: {
    collection: () => ({ get: async () => ({ docs: [] }), where: () => ({ get: async () => ({ docs: [] }) }), doc: (id: string) => ({ id, set: async () => {}, get: async () => ({ exists: false, data: () => undefined, get: () => undefined }) }) }),
    getAll: async (...refs: { id: string }[]) => refs.map(r => ({ id: r.id, exists: false })),
  },
  admin: { firestore: { Timestamp: { now: () => 'now' }, FieldValue: { serverTimestamp: () => 'ts' } } },
}));
vi.mock('../src/otto/school-mail-settings', () => ({ getSchoolMailSettings: vi.fn(async () => ({ enabled: true, senders: ['pta@school.example.test'], grade: '3', rules: '', teacher: '' })) }));

import { ottoInUse, OttoNotInUse } from '../src/otto/in-use';
import { getOttoSchedule, sendOttoNudge } from '../src/otto/admin-client';
import { runOttoCalendarSync } from '../src/otto/calendar-sync';
import { runSchoolMailSync } from '../src/otto/school-mail-sync';
import { readHouseholdForBrief } from '../src/household/read';
import { childSection } from '../src/miner/writer';
import { sendCommand } from '../src/exchange/se-client';
import { lensCall } from '../src/platform/lens-call';
import { deliver } from '../src/comms/deliver';
import { settings } from '../src/profile/settings';

const asked = vi.mocked(sendCommand), model = vi.mocked(lensCall);
const withOtto = { rupert_pm: {}, rupert_otto: { sourceAgent: 'rupert_otto', generatedAt: '2020-01-01T00:00:00Z' } };
beforeEach(() => {
  vi.clearAllMocks();
  world.agents = { rupert_pm: {} };
  world.events = [{ id: 'e1', title: `${settings.calendarTag} dentist`, start: '2030-01-02T15:30:00-05:00', end: '2030-01-02T16:30:00-05:00' }];
  world.messages = [{ id: 'm1', from: 'PTA', fromAddr: 'pta@school.example.test', subject: 'Spirit day', sentAt: '2026-11-20T12:00:00Z', text: 'Wear green Friday.' }];
});

describe('Otto is in use once he has reported in', () => {
  it('no report from anyone, or only from others: not in use', async () => {
    expect(await ottoInUse()).toBe(false);
    world.agents = null;
    expect(await ottoInUse()).toBe(false);
  });
  it('an Otto who went quiet long ago is still in use, so he is still asked', async () => {
    world.agents = withOtto;
    expect(await ottoInUse()).toBe(true);
    await getOttoSchedule();
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

describe('without Otto, nothing is asked of him', () => {
  it('a request of the operator says so, and sends nothing', async () => {
    await expect(getOttoSchedule()).rejects.toThrow(OttoNotInUse);
    await expect(sendOttoNudge({ context: 'free', from: 'dad', text: 'Hi' })).rejects.toThrow("Otto isn't part of this Rupert");
    expect(asked).not.toHaveBeenCalled();
  });
  it('the calendar and school mail jobs ask nobody, spend no model call and announce nothing', async () => {
    expect(await runOttoCalendarSync()).toMatchObject({ applied: 0, failed: 0 });
    expect(await runSchoolMailSync()).toMatchObject({ processed: 0, errors: 0 });
    expect([asked, model, vi.mocked(deliver)].map(f => f.mock.calls.length)).toEqual([0, 0, 0]);
  });
  it('the same jobs do their work with him', async () => {
    world.agents = withOtto;
    await runOttoCalendarSync();
    const calendar = model.mock.calls.length;
    await runSchoolMailSync();
    expect(calendar).toBe(1);
    expect(model.mock.calls.length).toBeGreaterThan(calendar);
    expect(asked).toHaveBeenCalled();
  });
  it("the morning card reports no failed kiosk, and keeps the operator's own household notes", async () => {
    const house = await readHouseholdForBrief('2026-12-23');
    expect(house).toMatchObject({ ottoInUse: false, readErrors: [] });
    expect(asked).not.toHaveBeenCalled();
    const text = childSection({ date: '2026-12-23', household: { ...house, past: [], pastShown: true, notes: [{ id: 'n', text: 'Sam drives on Tuesdays', addedAt: '2026-12-01T00:00:00Z' }] } } as any);
    expect(text).toContain('Sam drives on Tuesdays');
    expect(text).not.toMatch(/kiosk|could not/);
  });
  it('with him, a kiosk that cannot be read is still said', async () => {
    world.agents = withOtto;
    asked.mockRejectedValue(new Error('exchange unreachable'));
    const house = await readHouseholdForBrief('2026-12-23');
    expect(house.readErrors).toHaveLength(2);
    expect(childSection({ date: '2026-12-23', household: { ...house, past: [], pastShown: true } } as any)).toContain('kiosk could not be read');
  });
});
