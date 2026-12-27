// The Python worker takes one job and ends. What Life does when it reaches one that is ending, and which code of a saved
// script it runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeFirestore } from './helpers/fake-firestore';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fake.current.db; },
  admin: { firestore: { Timestamp: { now: () => 0 }, FieldValue: { serverTimestamp: () => 0 } } },
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

import { digest, runInlinePython, runScript } from '../src/platform/sandbox-client';
import { seedCode } from '../src/analysis/library';

const DONE = { ok: true, result: 2, durationMs: 5, logs: [] };
const answers = (...statuses: number[]) => {
  const sent: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
    sent.push(JSON.parse(init.body));
    const status = statuses[Math.min(sent.length, statuses.length) - 1];
    return new Response(JSON.stringify(status === 200 ? DONE : { detail: 'x' }), { status });
  }));
  return sent;
};

beforeEach(() => {
  fake.current = makeFakeFirestore();
  vi.stubEnv('SANDBOX_URL', 'https://worker.invalid');
  vi.stubEnv('LOCAL_ID_TOKEN', 'test');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('a worker that is ending, or none free', () => {
  it.each([503, 429])('answers %s: the job goes to a new one', async (busy) => {
    const sent = answers(busy, busy, 200);
    expect((await runInlinePython('result=1+1')).result).toBe(2);
    expect(sent).toHaveLength(3);
  });
  it('gives up after four tries', async () => {
    const sent = answers(503);
    await expect(runInlinePython('result=1')).rejects.toThrow('Compute HTTP 503');
    expect(sent).toHaveLength(4);
  });
  it.each([400, 403, 422, 500])('any other failure (%s) is not tried again', async (status) => {
    const sent = answers(status);
    await expect(runInlinePython('result=1')).rejects.toThrow('Compute HTTP ' + status);
    expect(sent).toHaveLength(1);
  });
});

describe('a saved script that ships with the release', () => {
  const id = 'personal-baselines-v1';
  const save = (data: object) => fake.current.db.collection('sandboxScripts').doc(id).set(data);

  it('runs the release\'s code, whatever the saved copy says, so a new release works before the next wake', async () => {
    const sent = answers(200);
    await save({ code: 'result="an older release"', codeHash: digest('result="an older release"'), status: 'active' });
    await runScript(id);
    expect(sent[0].code).toBe(seedCode(id));
  });
  it('doesn\'t run when it is switched off or was never saved', async () => {
    const sent = answers(200);
    await expect(runScript(id)).rejects.toThrow(/approval/);
    await save({ code: seedCode(id), status: 'inactive' });
    await expect(runScript(id)).rejects.toThrow(/approval/);
    expect(sent).toHaveLength(0);
  });
  it('a script that didn\'t ship still can\'t run on the database\'s word', async () => {
    const sent = answers(200);
    await fake.current.db.collection('sandboxScripts').doc('extra').set({ code: 'result=1', codeHash: digest('result=1'), status: 'active' });
    await expect(runScript('extra')).rejects.toThrow(/approval/);
    expect(sent).toHaveLength(0);
  });
});
