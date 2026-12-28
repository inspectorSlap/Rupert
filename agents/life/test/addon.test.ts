import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAddon } from '../src/addon';
import { settings } from '../src/profile/settings';
import { lookUpFeature } from '../src/self/lookup';
import { includeTickStep, runTickSteps } from '../src/brain/tick-steps';
import { DELIVERY_SOURCES, feedCardFor, includeDeliverySource, pushDecision } from '../src/comms/deliver';
import { bindProposalWording, proposalWording } from '../src/analysis/wording';
import { includeChatExtension, openChatTools } from '../src/chat/extensions';
import { summaryTool } from '../src/brain/summaries';
const { packageAddon } = require('../scripts/package-addon.cjs');

let dir: string;
const addon = (code: string) => { mkdirSync(join(dir, 'src'), { recursive: true }); writeFileSync(join(dir, 'src', 'index.js'), code); return join(dir, 'src'); };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'life-addon-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the private add-on', () => {
  it('is optional, and adds its own functions beside the built-in ones', () => {
    expect(loadAddon({}, join(dir, 'none'))).toEqual({});
    const at = addon('exports.install = (host) => ({ functions: { extra: typeof host.load } });');
    expect(loadAddon({ tick: 1 }, at)).toEqual({ extra: 'function' });
  });

  it('stops the start when it is broken, replaces a built-in function or reaches outside Life', () => {
    expect(() => loadAddon({ tick: 1 }, addon('exports.install = () => ({ functions: { tick: 2 } });'))).toThrow(/redefines tick/);
    rmSync(join(dir, 'src'), { recursive: true });
    const other = join(dir, 'other'); mkdirSync(other);
    writeFileSync(join(other, 'index.js'), "exports.install = (host) => host.load('../secrets');");
    expect(() => loadAddon({}, other)).toThrow(/Not a Life module/);
    writeFileSync(join(dir, 'index.js'), 'exports.nothing = 1;');
    expect(() => loadAddon({}, dir)).toThrow(/must export install/);
  });

  it("tells Rupert what it does in its notes.md, and stops the start when he can't read it", async () => {
    const at = addon('exports.install = () => {};'), write = (body: string) => writeFileSync(join(at, 'notes.md'), body);
    const note = (id: string, body = '- **Does:** Waters {{operator}}\'s plants.\n- **Code:** `addon/index.js`\n- **Does not:** weed.') => `<!-- spec id=${id} aliases="garden" -->\n### Plants\n${body}\n<!-- /spec -->\n`;
    write(note('plants', '- **Does:** Waters.'));
    expect(() => loadAddon({}, at)).toThrow(/notes\.md, line 1: spec plants: missing Code, Does not/);
    write('Plants.');
    expect(() => loadAddon({}, at)).toThrow(/has no topic/);
    for (const name of ['hn', 'hacker-news']) { write(note(name)); expect(() => loadAddon({}, at)).toThrow(`already has a topic called "${name}"`); }
    expect((await lookUpFeature('garden')).matches).toEqual([]);
    write(note('plants'));
    loadAddon({}, at);
    const { matches, problems } = await lookUpFeature('garden');
    expect(problems).toEqual([]);
    expect(matches).toMatchObject([{ agent: 'life', id: 'plants' }]);
    expect(matches[0]!.spec).toContain(`Waters ${settings.operatorName}'s plants.`);
    expect((await lookUpFeature('hn')).matches.length).toBeGreaterThan(0);
  });

  it('is copied into the package, and an earlier copy goes when none is set', () => {
    const pkg = join(dir, 'pkg'); mkdirSync(pkg);
    const at = addon('exports.install = () => {};');
    expect(packageAddon(at, pkg)).toBe(join(pkg, 'installation.addon'));
    expect(existsSync(join(pkg, 'installation.addon', 'index.js'))).toBe(true);
    expect(packageAddon(undefined, pkg)).toBeNull();
    expect(existsSync(join(pkg, 'installation.addon'))).toBe(false);
    expect(() => packageAddon('relative', pkg)).toThrow(/absolute/);
    expect(() => packageAddon(pkg, pkg)).toThrow(/no index.js/);
  });
});

it('a tick step that fails stops no other', async () => {
  const ran = vi.fn(async () => {});
  const off = [includeTickStep('bad', async () => { throw new Error('x'); }), includeTickStep('good', ran)];
  expect(() => includeTickStep('good', ran)).toThrow(/Duplicate/);
  await runTickSteps();
  off.forEach((f) => f());
  await runTickSteps();
  expect(ran).toHaveBeenCalledTimes(1);
});

it('a delivery source follows the ordinary push and feed rules', () => {
  includeDeliverySource('builder', { category: 'system', defaultPush: 'always', feedOnlyIfPushed: true });
  const e = { source: 'builder' as any, severity: 'info' as any };
  expect(pushDecision(e).push).toBe(true);
  expect(feedCardFor({ ...e, suppressPush: true })).toBe(false);
  expect(() => includeDeliverySource('reminders', { category: 'system', defaultPush: 'never' })).toThrow(/Duplicate/);
  delete (DELIVERY_SOURCES as any).builder;
});

it('an add-on that builds proposals says so everywhere, and its wording leaves with it', () => {
  const said = () => JSON.stringify(summaryTool()) + proposalWording().saved('T', 'b1');
  const before = said();
  const undo = bindProposalWording({ saved: (t, id) => `Queued ${t} (${id})`, summaryField: 'It goes to the queue.' });
  expect(said()).toContain('It goes to the queue.');
  expect(said()).toContain('Queued T (b1)');
  expect(proposalWording().already('T', 'b1')).toContain('already proposed');
  undo();
  expect(said()).toBe(before);
});

it('an add-on can reword a built-in tool and the instructions, only where it applies', () => {
  const tool = { name: 'propose', description: 'saves it', input_schema: { type: 'object' as const } };
  const off = includeChatExtension({ id: 'words', open: () => ({ tools: [],
    reviseTool: (t) => t.name === 'propose' ? { ...t, name: 'renamed', description: 'queues it' } : t,
    reviseInstructions: (s) => s.replace('saved', 'queued') }) });
  const open = (source: string) => openChatTools([tool], { source, history: [] });
  expect(open('dashboard').tools).toEqual([{ ...tool, description: 'queues it' }]);
  expect(open('dashboard').revise('It is saved.')).toBe('It is queued.');
  expect(open('bridge-app').tools).toEqual([tool]);
  expect(open('bridge-app').revise('It is saved.')).toBe('It is saved.');
  expect(tool.description).toBe('saves it');
  off();
});

describe('scoring', () => {
  it("an installation's own worker scores the jobs its model calls queue", async () => {
    vi.stubEnv('RUPERT_LIFE_MODEL', 'lens');
    vi.resetModules();
    const settled = vi.fn();
    vi.doMock('../src/platform/whereabouts', () => ({ findOperator: async () => {} }));
    vi.doMock('../src/judges/queue', () => ({ JUDGE_TIMEOUT_S: 120, claimJudgeJob: async () => ({ attemptId: 'a', attempts: 1, kind: 'own' }), settleJudgeJob: settled }));
    const { bindJudgeWorker, judgeJobWorker } = await import('../src/judges/trigger');
    bindJudgeWorker(async (job) => { expect(job).toMatchObject({ kind: 'own' }); return { score: 9 }; });
    const doc = (status: string) => ({ get: (k: string) => (k === 'status' ? status : undefined) });
    await judgeJobWorker!.run({ params: { id: 'j' }, data: { before: undefined, after: doc('queued') } } as any);
    expect(settled).toHaveBeenCalledWith('j', 'a', { ok: true, score: 9 });
    vi.doUnmock('../src/judges/queue');
    vi.doUnmock('../src/platform/whereabouts');
    vi.unstubAllEnvs();
  });
});
