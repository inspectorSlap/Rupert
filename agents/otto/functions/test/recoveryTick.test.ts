import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }));
vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../src/lib/runtime', () => ({ REGION: 'us-central1', getDb: () => 'fixture-db' }));
vi.mock('../src/services/schedules', () => ({ evaluateSchedulesCore: vi.fn() }));
vi.mock('../src/judges/queue', () => ({ sweepJudgeJobs: vi.fn() }));
vi.mock('../src/services/riddles', () => ({ sweepRiddleOperations: vi.fn() }));

import { evaluateSchedules } from '../src/scheduled/evaluateSchedules';
import { evaluateSchedulesCore } from '../src/services/schedules';
import { sweepJudgeJobs } from '../src/judges/queue';
import { sweepRiddleOperations } from '../src/services/riddles';

const tick = evaluateSchedules as unknown as () => Promise<void>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(evaluateSchedulesCore).mockResolvedValue({ activated: [], deactivated: [], remindersFired: [], gatesRelocked: [] } as never);
  vi.mocked(sweepJudgeJobs).mockResolvedValue({ requeued: 0, gaveUp: 0 });
  vi.mocked(sweepRiddleOperations).mockResolvedValue(undefined as never);
});

it('still recovers both queues when checklist evaluation fails and preserves the original failure', async () => {
  vi.mocked(evaluateSchedulesCore).mockRejectedValue(new Error('checklist unavailable'));
  await expect(tick()).rejects.toThrow('checklist unavailable');
  expect(sweepJudgeJobs).toHaveBeenCalledOnce();
  expect(sweepRiddleOperations).toHaveBeenCalledOnce();
  const instant = vi.mocked(evaluateSchedulesCore).mock.calls[0][1];
  expect(sweepJudgeJobs).toHaveBeenCalledWith(instant.getTime());
  expect(sweepRiddleOperations).toHaveBeenCalledWith('fixture-db', instant);
});

it('does not let a failed judge sweep suppress abandoned riddle recovery', async () => {
  vi.mocked(sweepJudgeJobs).mockRejectedValue(new Error('judge index unavailable'));
  await expect(tick()).resolves.toBeUndefined();
  expect(sweepRiddleOperations).toHaveBeenCalledOnce();
});

it('does not let failed riddle recovery suppress the judge sweep', async () => {
  vi.mocked(sweepRiddleOperations).mockRejectedValue(new Error('riddle transaction unavailable'));
  await expect(tick()).resolves.toBeUndefined();
  expect(sweepJudgeJobs).toHaveBeenCalledOnce();
});
