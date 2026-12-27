/**
 * The skin path with nothing mocked between the model's reply and the wall: the real composeSkin and
 * lensCall over the real client and a fake lens, the real sharp render, the real skin doc.
 * Whatever the lens or the model does, a skin lands only on an explicit, well-formed safe:true.
 */
import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const h = vi.hoisted(() => ({ enqueueFails: false, onRequest: {} as Record<string, any> }));

vi.mock('firebase-functions/v2', async (load) => ({ ...(await load<any>()), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_o: unknown, handler: unknown) => handler }));
vi.mock('firebase-functions/v2/https', async (load) => ({
  ...(await load<any>()),
  onRequest: (opts: any, handler: any) => Object.assign(handler, { opts }),
}));
vi.mock('../src/lib/runtime', async (load) => ({ ...(await load<any>()), getDb: () => (globalThis as any).__fakeDb }));
vi.mock('../src/swarm/safe-image-fetch', async (load) => ({ ...(await load<any>()), fetchImageSafely: vi.fn() }));
vi.mock('../src/swarm/lens-call', async (load) => {
  const real = await load<any>();
  const { lensClient, lensTypes } = await import('./helpers/fake-lens');
  const { enqueueJudgeJob } = await import('../src/judges/queue');
  const deps = {
    ...real.LIVE, loadClient: async () => lensClient, loadTypes: async () => lensTypes,
    enqueueJudge: (job: any, images: any[]) => (h.enqueueFails ? Promise.reject(new Error('firestore down')) : enqueueJudgeJob(job, images, async () => lensTypes)),
  };
  return { ...real, loadLensClient: async () => lensClient, lensCall: (s: string, r: any) => real.lensCall(s, r, deps) };
});

import { db } from './helpers/fake-firestore';
import { fakeLens, httpFailure, notOk, textReply, toolReply, unreachable, type FakeLens } from './helpers/fake-lens';
import contract from '../../../aperture/contract.template.json';
import { LIVE } from '../src/swarm/lens-call';
import { planJudges } from '../src/judges/plan';
import { enqueueJudgeJob } from '../src/judges/queue';
import { composeSkin, type SkinPlan } from '../src/swarm/compose-skin';
import { MAX_INPUT_BYTES, MAX_VISION_B64 } from '../src/swarm/vision-image';
import { composeAndApply } from '../src/swarm/compose-apply';
import { fetchImageSafely } from '../src/swarm/safe-image-fetch';
import { COLLECTIONS } from '../src/lib/types';
import { composeApplySkin } from '../src/admin/composeApplySkin';
import { composeSkinTest } from '../src/admin/composeSkinTest';
import { judgeJobWorker } from '../src/triggers/judgeJob';

(globalThis as any).__fakeDb = db;
const SURFACE = 'otto.skin-compose-v1';
const SKIN = 'appConfig/skin';
const PREVIOUS = { id: 'custom', name: 'The skin on the wall' };

const PLAN: SkinPlan = {
  safe: true, name: 'Meta Knight',
  subject: { label: 'Meta Knight', franchise: 'Kirby', facing: 'left', bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } },
  palette: { bgHex: '#0b0820', primaryHex: '#ecc24d', accentHexes: ['#8a7bff'], mood: 'dark' },
  placement: { slot: 'hero', flip: true, intensity: 0.6 },
  companion: null,
};
const composed = (over: Record<string, unknown> = {}) => toolReply('compose_skin', { ...PLAN, ...over });
const without = (key: keyof SkinPlan) => { const { [key]: _gone, ...rest } = PLAN; return toolReply('compose_skin', rest); };
const noCall = () => textReply('This looks like a knight.');

let IMAGE_B64: string;
let TRUNCATED_JPEG_B64: string;
beforeAll(async () => {
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#335577' } }).png().toBuffer();
  IMAGE_B64 = png.toString('base64');
  const jpeg = await sharp(png).jpeg().toBuffer();
  TRUNCATED_JPEG_B64 = jpeg.subarray(0, -20).toString('base64');
});

const apply = (deps: any = { search: null }) => composeAndApply(db as any, { imageB64: IMAGE_B64, mediaType: 'image/png', runMode: 'production' }, deps);
const wall = () => db.docs.get(SKIN);
const nudges = () => lens.dispatches.length - 1;
const jobs = () => [...db.docs.entries()].filter(([p]) => p.startsWith(`${COLLECTIONS.judgeJobs}/`)).map(([, d]) => d);
const pending = (e: any) => e.surface.cohortTags.filter((t: string) => t.startsWith('judge.pending='));

let lens: FakeLens;
beforeEach(async () => {
  db.reset();
  h.enqueueFails = false;
  process.env.HOLONOGRAPH_AGENT_TOKEN = 'agent-token';
  process.env.OTTO_ADMIN_KEY = 'admin-key';
  delete process.env.SWARM_JUDGE_DISABLED;
  lens = fakeLens({ [SURFACE]: 'anthropic/claude-sonnet/5-5/personal' });
  await db.collection('appConfig').doc('skin').set(PREVIOUS);
  db.writes = [];
  vi.mocked(fetchImageSafely).mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.HOLONOGRAPH_AGENT_TOKEN; delete process.env.OTTO_ADMIN_KEY; });

describe('an explicit, well-formed safe:true', () => {
  it('reaches the wall, with no nudge', async () => {
    lens.reply(composed());
    const r = await apply();
    expect(r.applied).toBe(true);
    expect(nudges()).toBe(0);
    expect(wall()).toMatchObject({ id: 'custom', name: 'Meta Knight', safe: true });
    expect(wall()!.graphics).toHaveLength(1);
    expect(wall()!.graphics[0].src).toMatch(/^data:image\/webp;base64,/);
  });
});

describe('a plan that is not an explicit safe:true never reaches the wall', () => {
  it.each([
    ['safe:false', false], ['the string "false"', 'false'], ['the string "true"', 'true'], ['"no"', 'no'],
    ['1', 1], ['0', 0], ['null', null], ['an object', { value: false }], ['an empty string', ''],
  ])('%s', async (_name, safe) => {
    lens.reply(composed({ safe }));
    const r = await apply();
    expect(r.applied).toBe(false);
    expect(r.reason).toMatch(/unsafe/);
    expect(wall()).toEqual(PREVIOUS);
  });

  // A refusal is final: the nudge's second reply must not be able to overturn it.
  it.each([['safe:false', false], ['the string "false"', 'false'], ['null', null]])('%s with a field missing gets no nudge', async (_name, safe) => {
    const { name: _gone, ...partial } = PLAN;
    lens.reply(toolReply('compose_skin', { ...partial, safe }), composed({ safe: true }));
    const r = await apply();
    expect(nudges()).toBe(0);
    expect(r.applied).toBe(false);
    expect(wall()).toEqual(PREVIOUS);
  });

  it('a plan that leaves safe out', async () => {
    lens.reply(without('safe'));
    const r = await apply();
    expect(r.applied).toBe(false);
    expect(wall()).toEqual(PREVIOUS);
  });

  it('a tool call with an empty input, twice', async () => {
    lens.reply(toolReply('compose_skin', {}), toolReply('compose_skin', {}));
    const r = await apply();
    expect(r.applied).toBe(false);
    expect(wall()).toEqual(PREVIOUS);
  });
});

describe('a reply the composer can\'t use', () => {
  it('no tool call comes back as it is and fails loud: the lens has already nudged', async () => {
    lens.reply(noCall());
    await expect(apply()).rejects.toThrow('no compose_skin tool call');
    expect(nudges()).toBe(0);
    expect(wall()).toEqual(PREVIOUS);
  });

  it('honours a refusal', async () => {
    lens.reply(composed({ safe: false }));
    expect((await apply()).applied).toBe(false);
    expect(wall()).toEqual(PREVIOUS);
  });

  it.each([
    ['no subject', () => without('subject')],
    ['no placement', () => without('placement')],
    ['no palette', () => without('palette')],
    ['no bbox', () => composed({ subject: { label: 'x', franchise: null, facing: 'left' } })],
    ['a nonsense bbox', () => composed({ subject: { ...PLAN.subject, bbox: { x: 'left', y: 'top', w: 'big', h: 'tall' } } })],
    ['a numeric name', () => composed({ name: 7 })],
  ])('writes nothing from a safe:true plan with %s', async (_name, reply) => {
    lens.reply(reply(), reply());
    await expect(apply()).rejects.toThrow();
    expect(wall()).toEqual(PREVIOUS);
  });
});

describe('when the lens fails there is no fallback, and nothing moves on the wall', () => {
  const failures: Array<[string, () => void]> = [
    ['the lens answers not ok', () => lens.reply(notOk('provider 529'))],
    ['the surface has no routing', () => lens.reply(httpFailure(404, 'NO_ROUTING'))],
    ['the lens is down', () => lens.reply(httpFailure(503, 'server_error'))],
    ['the connection dies', () => lens.reply(unreachable())],
    ['the contract cannot be read', () => lens.failContractRead()],
    ['the agent token is unset', () => { delete process.env.HOLONOGRAPH_AGENT_TOKEN; }],
    ['the nudge itself fails', () => lens.reply(noCall(), notOk('provider 529'))],
  ];
  it.each(failures)('composeAndApply throws when %s', async (_name, arrange) => {
    arrange();
    await expect(apply()).rejects.toThrow();
    expect(wall()).toEqual(PREVIOUS);
    expect(jobs()).toEqual([]);
  });

  it('a failed call leaves its trace on the lens, identified, with no verdict owed and no image bytes', async () => {
    lens.reply(notOk('provider 529'));
    await expect(apply()).rejects.toThrow('lens call not ok');
    expect(lens.events).toHaveLength(1);
    const [trace] = lens.events;
    expect(trace.surface.dimensions).toEqual([{ dimensionId: 'mediation_completed', passed: false, expected: 'completed', actual: 'vendor_error' }]);
    expect(trace.substrate.columns).toMatchObject({ 'swarm.origin': 'otto', 'swarm.intent': 'otto-skin', 'cohort.agent': 'otto', 'grounding.image_count': '1' });
    expect(pending(trace)).toEqual([]);
    expect(JSON.stringify(trace)).not.toContain(IMAGE_B64);
  });

  it('the failure still throws when its trace can\'t land', async () => {
    lens.reply(notOk('provider 529'));
    lens.failEvents(1);
    await expect(apply()).rejects.toThrow('lens call not ok');
  });

  it('keeps a good skin when only the event was lost: the answer stands', async () => {
    lens.reply(composed());
    lens.failEvents(1);
    expect((await apply()).applied).toBe(true);
    expect(jobs()).toEqual([]);
  });
});

describe('a companion from the open web', () => {
  const hero = () => composed({ companion: { character: 'Kirby', note: 'puffball' } });
  const candidate = (over: Record<string, unknown> = {}) => composed({ subject: { ...PLAN.subject, label: 'Kirby' }, ...over });
  const search = (n = 1) => vi.fn(async () => Array.from({ length: n }, (_, i) => `https://cdn.example.com/${i}.png`));
  beforeEach(async () => {
    const buffer = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 200, g: 80, b: 120, alpha: 1 } } }).png().toBuffer();
    vi.mocked(fetchImageSafely).mockResolvedValue({ buffer, contentType: 'image/png' });
  });

  it('joins the hero when the vet says safe and it is the right character', async () => {
    lens.reply(hero(), candidate());
    const r = await apply({ search: search() });
    expect(wall()!.graphics).toHaveLength(2);
    expect(r.companionReason).toBe('added Kirby');
  });

  it.each([
    ['flagged unsafe', () => candidate({ safe: false })],
    ['safe as a string', () => candidate({ safe: 'true' })],
    ['the wrong character', () => composed({ subject: { ...PLAN.subject, label: 'Sonic', franchise: 'Sonic' } })],
  ])('stays off the wall when %s, and the hero still ships', async (_name, vet) => {
    lens.reply(hero(), vet());
    const r = await apply({ search: search() });
    expect(r.applied).toBe(true);
    expect(wall()!.graphics).toHaveLength(1);
    expect(r.companionReason).toBe('no candidate passed the vet');
  });

  it.each([
    ['the vet call fails', () => lens.reply(hero(), notOk())],
    ['the vet is unreachable', () => lens.reply(hero(), unreachable())],
    ['the vet never calls its tool', () => lens.reply(hero(), noCall(), noCall())],
    ['the vet returns an empty plan', () => lens.reply(hero(), toolReply('compose_skin', {}), toolReply('compose_skin', {}))],
  ])('stays off the wall when %s, and the hero still ships', async (_name, arrange) => {
    arrange();
    const r = await apply({ search: search() });
    expect(r.applied).toBe(true);
    expect(wall()!.graphics).toHaveLength(1);
  });

  it('moves on to the next candidate after a bad one', async () => {
    lens.reply(hero(), candidate({ safe: false }), candidate());
    await apply({ search: search(2) });
    expect(wall()!.graphics).toHaveLength(2);
  });

  it('skips invalid companion bytes before the vet lens call and still applies the hero', async () => {
    vi.mocked(fetchImageSafely).mockResolvedValue({ buffer: Buffer.from('invalid image'), contentType: 'image/png' });
    lens.reply(hero());
    const result = await apply({ search: search() });
    expect(result.applied).toBe(true);
    expect(result.companionReason).toBe('no candidate passed the vet');
    expect(wall()!.graphics).toHaveLength(1);
    expect(lens.dispatches).toHaveLength(1);
    expect(jobs()).toHaveLength(1);
  });

  it('never searches for a companion for a refused hero', async () => {
    const find = search();
    lens.reply(composed({ safe: false, companion: { character: 'Kirby', note: 'x' } }));
    await apply({ search: find });
    expect(find).not.toHaveBeenCalled();
    expect(fetchImageSafely).not.toHaveBeenCalled();
  });
});

describe('the admin endpoints', () => {
  function call(handler: any, body: unknown, key = 'admin-key', method = 'POST') {
    const out: { status: number; body?: any } = { status: 200 };
    const res = { status(c: number) { out.status = c; return res; }, json(b: unknown) { out.body = b; return res; } };
    return handler({ method, body, get: (h: string) => (h === 'x-otto-admin-key' ? key : undefined) }, res).then(() => out);
  }
  const body = () => ({ imageB64: IMAGE_B64, mediaType: 'image/png' });

  it('composeApplySkin answers 502 and leaves the wall alone when the lens fails', async () => {
    lens.reply(httpFailure(404, 'NO_ROUTING'));
    const r = await call(composeApplySkin, body());
    expect(r.status).toBe(502);
    expect(r.body.ok).toBe(false);
    expect(wall()).toEqual(PREVIOUS);
  });

  it('composeApplySkin reports a refusal as not applied, with no skin id', async () => {
    lens.reply(composed({ safe: 'false' }));
    const r = await call(composeApplySkin, body());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, applied: false, skinId: null, graphics: [] });
    expect(wall()).toEqual(PREVIOUS);
  });

  it('composeApplySkin never echoes the image back', async () => {
    lens.reply(composed());
    const r = await call(composeApplySkin, body());
    expect(r.body.applied).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('data:image');
  });

  it('composeSkinTest answers 502 on a failed lens, and applies nothing on a good one', async () => {
    lens.reply(notOk('provider 529'));
    expect((await call(composeSkinTest, body())).status).toBe(502);
    lens.reply(composed());
    const r = await call(composeSkinTest, body());
    expect(r.body).toMatchObject({ ok: true, plan: { name: 'Meta Knight' } });
    expect(wall()).toEqual(PREVIOUS);
    expect(lens.dispatchHeaders.at(-1)!['x-holonograph-run-mode']).toBe('test');
  });

  it.each([composeApplySkin, composeSkinTest])('rejects malformed uploads before dispatch, judging or a skin write', async handler => {
    const attempts = [
      { imageB64: 'A A=', mediaType: 'image/png', status: 400 },
      { imageB64: TRUNCATED_JPEG_B64, mediaType: 'image/jpeg', status: 400 },
      { ...body(), mediaType: 'image/jpeg', status: 415 },
      { imageB64: 'AAAA'.repeat(Math.ceil(MAX_INPUT_BYTES / 3) + 1), mediaType: 'image/webp', status: 413 },
    ];
    for (const { status, ...input } of attempts) {
      expect(await call(handler, input)).toMatchObject({ status, body: { ok: false, error: expect.any(String) } });
    }
    expect(lens.dispatches).toEqual([]);
    expect(lens.events).toEqual([]);
    expect(jobs()).toEqual([]);
    expect(db.writes).toEqual([]);
    expect(wall()).toEqual(PREVIOUS);
  });

  it('calls nothing without the admin key', async () => {
    expect((await call(composeApplySkin, body(), 'wrong')).status).toBe(401);
    expect((await call(composeSkinTest, body(), 'wrong')).status).toBe(401);
    expect(lens.dispatches).toEqual([]);
  });

  it('bind the agent token, and no provider key', () => {
    for (const fn of [composeApplySkin, composeSkinTest] as any[]) {
      expect(fn.opts.secrets).toContain('HOLONOGRAPH_AGENT_TOKEN');
      expect(fn.opts.secrets.join()).not.toMatch(/ANTHROPIC|CLAUDE|OPENAI/);
    }
  });
});

describe('what a compose costs the caller', () => {
  it('makes no contract or emission-audit read on the way to the plan', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    expect(lens.events).toHaveLength(1);
    expect(lens.extraReads).toEqual([]);
  });
});

describe('the columns the contract expects', () => {
  const expected = contract.surfaces.find((s) => s.id === SURFACE)!.substrateColumns.filter((c: any) => c.emissionExpectation !== 'conditional').map((c) => c.id);

  it('are all on a clean compose, from the real lensCall and the real call site', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    expect(expected.length).toBeGreaterThanOrEqual(8);
    const { columns } = lens.events[0].substrate;
    expect(expected.filter((c) => !columns[c])).toEqual([]);
    const { data } = lens.dispatches[0].messages[0].content[0].source;
    expect(columns).toMatchObject({
      'swarm.origin': 'otto', 'swarm.key_choice': 'personal', 'build.commit': expect.any(String),
      'grounding.image_media_type': 'image/webp', 'grounding.image_sha256': createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex'),
    });
  });

  it('tag the event with real values, including the agent cohort', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    const tags: string[] = lens.events[0].surface.cohortTags;
    expect(tags).toEqual(expect.arrayContaining(['swarm.origin=otto', 'agent=otto']));
    expect(tags.filter((t) => t.endsWith('=undefined'))).toEqual([]);
  });

  it('carry no image bytes, on the event or the job', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    const { data } = lens.dispatches[0].messages[0].content[0].source;
    expect(data.length).toBeLessThanOrEqual(MAX_VISION_B64);
    await expect(sharp(Buffer.from(data, 'base64')).metadata()).resolves.toMatchObject({ format: 'webp', width: 64, height: 48 });
    for (const output of [lens.events[0], jobs()]) {
      expect(JSON.stringify(output)).not.toContain(data);
      expect(JSON.stringify(output)).not.toContain(IMAGE_B64);
    }
  });
});

describe('judge.pending is a promise a job keeps', () => {
  it('a compose says pending, and queues exactly that verdict against its own event, image stored apart', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    expect(pending(lens.events[0])).toEqual(['judge.pending=skin_compose_judged']);
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({
      status: 'queued', attempts: 0, imageCount: 1, subjectEventId: lens.events[0].eventId, subjectSurfaceId: SURFACE,
      judgeSurfaceId: 'otto.skin-compose.quality-v1', dimensionIds: ['skin_compose_judged'], correlationId: lens.events[0].correlationId,
    });
    expect(db.docs.get(`${COLLECTIONS.judgeImages}/${lens.events[0].eventId}__otto.skin-compose.quality-v1__${jobs()[0].verdictEventId}__0__0`)?.data).toBe(lens.dispatches[0].messages[0].content[0].source.data);
  });

  it('the verdict links back to that very event, and the judge sees the image', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    const subject = lens.events[0];
    const write = db.writes.find(w => w.path.startsWith(`${COLLECTIONS.judgeJobs}/`) && w.after?.status === 'queued')!;
    lens.reply(toolReply('report_quality', { score: 9, rationale: 'Sharp.' }, { servedModel: 'claude-haiku-5-5' }));
    await (judgeJobWorker as any)({ params: { id: write.path.split('/')[1] }, data: { before: { exists: false }, after: { exists: true, data: () => write.after } } });
    const verdict = lens.events[1];
    expect(verdict.surface.cohortTags).toEqual([`judge.subject-event=${subject.eventId}`, 'judge.verdict-linked=skin_compose_judged']);
    expect(verdict.surface.dimensions[0]).toMatchObject({ dimensionId: 'skin_compose_judged', score: 9, rationale: 'Sharp.' });
    expect(lens.dispatches[1].messages[0].content[0].source.data).toBe(lens.dispatches[0].messages[0].content[0].source.data);
  });

  it('a refused plan is judged too: a false refusal is a miss the judge scores', async () => {
    lens.reply(composed({ safe: false }));
    await apply();
    expect(pending(lens.events[0])).toEqual(['judge.pending=skin_compose_judged']);
    expect(jobs()).toHaveLength(1);
  });

  it('a compose owes one verdict, on its event', async () => {
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    expect(lens.events.map((e) => pending(e).length)).toEqual([1]);
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0].subjectEventId).toBe(lens.events[0].eventId);
  });

  it('a compose with no call at all owes nothing', async () => {
    lens.reply(noCall());
    await expect(composeSkin(IMAGE_B64, 'image/png')).rejects.toThrow();
    expect(lens.events.flatMap(pending)).toEqual([]);
    expect(jobs()).toEqual([]);
  });

  it('the kill switch stops both the promise and the job', async () => {
    process.env.SWARM_JUDGE_DISABLED = 'true';
    lens.reply(composed());
    await composeSkin(IMAGE_B64, 'image/png');
    expect(pending(lens.events[0])).toEqual([]);
    expect(jobs()).toEqual([]);
  });

  it('no event, no job', async () => {
    lens.reply(composed());
    lens.failEvents(1);
    await composeSkin(IMAGE_B64, 'image/png');
    expect(lens.events).toEqual([]);
    expect(jobs()).toEqual([]);
  });

  it('a job that cannot be queued costs the skin nothing, and the event stays visibly pending', async () => {
    h.enqueueFails = true;
    lens.reply(composed());
    expect((await apply()).applied).toBe(true);
    expect(pending(lens.events[0])).toEqual(['judge.pending=skin_compose_judged']);
  });
});

describe('the wiring', () => {
  it('the live lensCall plans and queues for real: these tests inject the rest', () => {
    expect(LIVE).toMatchObject({ plan: planJudges, enqueueJudge: enqueueJudgeJob });
  });

  it('the judge worker binds the agent token', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(new URL('../src/triggers/judgeJob.ts', import.meta.url), 'utf8')).toContain('secrets: [SECRETS.lens]');
  });
});
