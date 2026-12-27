import './fixtures/profile';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getOttoSchedule, OttoScheduleConflict, setOttoSchedule, updateOttoSchedule, SCHEDULE_WRITE_ATTEMPTS,
} from '../src/otto/admin-client';
import { sendCommand } from '../src/exchange/se-client';

vi.mock('../src/exchange/se-client', () => ({ sendCommand: vi.fn() }));
vi.mock('../src/otto/in-use', () => ({ ottoInUse: async () => true }));
const send = vi.mocked(sendCommand);
const reply = (value: Record<string, unknown>) => ({ commandId: 'fixture-command', reply: value }) as Awaited<ReturnType<typeof sendCommand>>;
const calls = (op: string) => send.mock.calls.filter(([, payload]) => (payload as { op: string }).op === op);
const writes = () => calls('setSchedule');
const conflict = () => reply({ ok: false, code: 'aborted', error: 'Schedule changed. Reload it and recompute the update.' });

const baseline = { frames: { school: { wake: '07:30', sleep: '21:30', anchors: [{ id: 'school', tag: 'school', role: 'block', at: '08:30', end: '15:00' }] } } };

beforeEach(() => { send.mockReset(); });

describe("today's Otto (no revisions)", () => {
  it('reads a schedule with no revision, and writes without expectedRevision on the wire', async () => {
    send.mockResolvedValueOnce(reply({ ok: true, oneoffs: [] })).mockResolvedValueOnce(reply({ ok: true, wrote: ['oneoffs'] }));
    const s = await getOttoSchedule();
    expect(s.revision).toBeUndefined();
    await setOttoSchedule({ expectedRevision: s.revision, oneoffs: [] });
    expect(writes()[0][1]).toEqual({ op: 'setSchedule', body: { oneoffs: [] } });
  });

  it('a background update is one plain write: never a conflict, never a retry', async () => {
    send.mockResolvedValueOnce(reply({ ok: true, wrote: ['oneoffs'] }));
    const r = await updateOttoSchedule({ oneoffs: [{ id: 'a' }] }, s => ({ oneoffs: [...(s.oneoffs ?? []), { id: 'b' }] }));
    expect(r).toMatchObject({ attempts: 1, revision: undefined });
    expect(writes().map(([, p]) => p)).toEqual([{ op: 'setSchedule', body: { oneoffs: [{ id: 'a' }, { id: 'b' }] } }]);
  });

  it("keeps Life's follow-up kiosk write after a baseline write (Otto doesn't make it)", async () => {
    send.mockResolvedValueOnce(reply({ ok: true, wrote: ['baseline'] }))
      .mockResolvedValueOnce(reply({ ok: true, schedule: { wake: '07:00', bedtime: '21:00', schoolStart: '09:00', schoolEnd: '15:00', nightStart: '20:30' } }))
      .mockResolvedValueOnce(reply({ ok: true, wrote: ['schedule'] }));
    const r = await setOttoSchedule({ baseline });
    expect(calls('setConfig')[0][1]).toEqual({ op: 'setConfig', body: { schedule: { wake: '07:30', bedtime: '21:30', schoolStart: '08:30', schoolEnd: '15:00', nightStart: '20:30' } } });
    expect(r.kioskWindows).toMatch(/^synced/);
  });
});

describe('new Otto (revision protocol)', () => {
  it('sends the revision it read, and returns the one Otto committed', async () => {
    send.mockResolvedValueOnce(reply({ ok: true, revision: 12, oneoffs: [] })).mockResolvedValueOnce(reply({ ok: true, wrote: ['oneoffs'], revision: 13 }));
    const s = await getOttoSchedule();
    const r = await setOttoSchedule({ expectedRevision: s.revision, oneoffs: [] });
    expect(writes()[0][1]).toEqual({ op: 'setSchedule', body: { oneoffs: [], expectedRevision: 12 } });
    expect(r.revision).toBe(13);
  });

  it('a revision of 0 (a document that never had one) is sent', async () => {
    send.mockResolvedValueOnce(reply({ ok: true, wrote: ['oneoffs'], revision: 1 }));
    await setOttoSchedule({ expectedRevision: 0, oneoffs: [] });
    expect(writes()[0][1]).toMatchObject({ body: { expectedRevision: 0 } });
  });

  it('never sends a malformed revision', async () => {
    await expect(setOttoSchedule({ expectedRevision: NaN, oneoffs: [] })).rejects.toThrow('expectedRevision');
    await expect(setOttoSchedule({ expectedRevision: -1, oneoffs: [] })).rejects.toThrow('expectedRevision');
    expect(writes()).toHaveLength(0);
  });

  it("a stale revision is OttoScheduleConflict, and a direct (human) write is never retried", async () => {
    send.mockResolvedValue(conflict());
    await expect(setOttoSchedule({ expectedRevision: 4, oneoffs: [] })).rejects.toBeInstanceOf(OttoScheduleConflict);
    expect(writes()).toHaveLength(1);
  });

  it("no follow-up kiosk write: Otto writes appConfig/kiosk with the baseline, in the same transaction", async () => {
    send.mockResolvedValueOnce(reply({ ok: true, wrote: ['baseline'], revision: 9 }));
    const r = await setOttoSchedule({ expectedRevision: 8, baseline });
    expect(calls('getConfig')).toHaveLength(0);
    expect(calls('setConfig')).toHaveLength(0);
    expect(r.kioskWindows).toBe('kept in step by Otto with the schedule');
  });

  it('another failure is not a conflict (it may have committed), so it is never retried', async () => {
    send.mockResolvedValue(reply({ ok: false, error: 'internal' }));
    await expect(updateOttoSchedule({ revision: 4 }, () => ({ oneoffs: [] }))).rejects.not.toBeInstanceOf(OttoScheduleConflict);
    expect(send).toHaveBeenCalledOnce();
    send.mockReset();
    send.mockRejectedValue(new Error('fixture transport disconnected'));
    await expect(updateOttoSchedule({ revision: 4 }, () => ({ oneoffs: [] }))).rejects.toThrow('fixture transport disconnected');
    expect(send).toHaveBeenCalledOnce();
  });
});

describe('background writers: a bounded targeted retry', () => {
  it('on a stale write, re-reads and re-applies only its own change over what landed meanwhile', async () => {
    send.mockResolvedValueOnce(conflict())
      .mockResolvedValueOnce(reply({ ok: true, revision: 5, oneoffs: [{ id: 'original' }, { id: 'concurrent' }] }))
      .mockResolvedValueOnce(reply({ ok: true, wrote: ['oneoffs'], revision: 6 }));
    const { patch, revision, attempts } = await updateOttoSchedule({ revision: 4, oneoffs: [{ id: 'original' }] }, source =>
      ({ oneoffs: [...(source.oneoffs ?? []), { id: 'background-edit' }] }));
    expect({ revision, attempts }).toEqual({ revision: 6, attempts: 2 });
    expect(patch?.oneoffs?.map(row => row.id)).toEqual(['original', 'concurrent', 'background-edit']);
    expect(writes().map(([, payload]) => payload)).toEqual([
      { op: 'setSchedule', body: { oneoffs: [{ id: 'original' }, { id: 'background-edit' }], expectedRevision: 4 } },
      { op: 'setSchedule', body: { oneoffs: [{ id: 'original' }, { id: 'concurrent' }, { id: 'background-edit' }], expectedRevision: 5 } },
    ]);
  });

  it(`stops after ${SCHEDULE_WRITE_ATTEMPTS} writes and throws the conflict for the caller to log and surface`, async () => {
    send.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(reply({ ok: true, revision: 5 }))
      .mockResolvedValueOnce(conflict()).mockResolvedValueOnce(reply({ ok: true, revision: 6 }))
      .mockResolvedValueOnce(conflict());
    await expect(updateOttoSchedule({ revision: 4 }, () => ({ oneoffs: [] }))).rejects.toThrow(/kept changing: 3 tries/);
    expect(writes()).toHaveLength(SCHEDULE_WRITE_ATTEMPTS);
    expect(writes().map(([, p]) => (p as any).body.expectedRevision)).toEqual([4, 5, 6]);
  });

  it('writes nothing more when the fresh snapshot already holds the change', async () => {
    send.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(reply({ ok: true, revision: 5, oneoffs: [{ id: 'mine' }] }));
    const r = await updateOttoSchedule({ revision: 4, oneoffs: [] }, s => (s.oneoffs ?? []).some(o => o.id === 'mine') ? null : { oneoffs: [{ id: 'mine' }] });
    expect(r.patch).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it('refuses, without another write, when the fresh snapshot shows its own target was changed by someone else', async () => {
    send.mockResolvedValueOnce(conflict())
      .mockResolvedValueOnce(reply({ ok: true, revision: 5, oneoffs: [{ id: 'target', label: 'someone else’s change' }] }));
    await expect(updateOttoSchedule({ revision: 4, oneoffs: [{ id: 'target', label: 'original' }] }, source => {
      if (source.oneoffs?.[0]?.label !== 'original') throw new OttoScheduleConflict('Target entry changed.');
      return { oneoffs: [] };
    })).rejects.toThrow('Target entry changed');
    expect(writes()).toHaveLength(1);
  });
});
