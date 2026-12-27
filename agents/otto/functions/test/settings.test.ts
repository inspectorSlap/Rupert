/** One settings file: what it must hold, and that a deployed Otto never runs on the invented example. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import example from '../src/profile/example.json';
import { parseProfile } from '../src/profile/settings';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'otto-profile-')); vi.resetModules(); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const copy = () => structuredClone(example) as any;
const withProfile = (change: (p: any) => void) => {
  const p = copy();
  change(p);
  const file = join(dir, 'otto.json');
  writeFileSync(file, JSON.stringify(p));
  vi.stubEnv('RUPERT_OTTO_PROFILE', file);
};

it('accepts the example', () => { expect(parseProfile(example).childName).toBe('Riley'); });

it('goes straight to the bulbs unless the family says otherwise', () => {
  expect(parseProfile(example).roomLights).toBe('direct');
  expect(parseProfile({ ...copy(), roomLights: 'house' }).roomLights).toBe('house');
  expect(() => parseProfile({ ...copy(), roomLights: 'cloud' })).toThrow('roomLights');
});

it('works alone when the Exchange\'s address is empty: no report, no orders, no key to replace', async () => {
  const load = async (exchangeUrl: string) => {
    vi.resetModules();
    withProfile((p) => { p.exchangeUrl = exchangeUrl; });
    const functions = Object.entries((await import('../src/index')) as unknown as Record<string, any>).filter(([, f]) => f?.__endpoint);
    return { names: functions.map(([n]) => n), secrets: functions.flatMap(([, f]) => (f.__endpoint.secretEnvironmentVariables ?? []).map((s: any) => s.key)) };
  };
  const full = await load('https://exchange.example.invalid'), alone = await load('');
  expect(full.names.filter((n) => !alone.names.includes(n)).sort()).toEqual(['exchangeKeyRotation', 'ottoStatusHeartbeat', 'swarmSignal']);
  expect(full.secrets).toContain('SWARM_API_KEY');
  expect(alone.secrets).toContain('OTTO_ADMIN_KEY');
  expect(alone.secrets.filter((s) => /SWARM/.test(s))).toEqual([]);
  expect(() => parseProfile({ ...copy(), exchangeUrl: 'exchange' })).toThrow('exchangeUrl');
}, 60_000);

it('has Dad and Mom unless the family says otherwise', () => {
  const { parents: _, ...before } = copy();
  expect(parseProfile(before).parents).toEqual([{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }]);
  const three = [{ id: 'papa', name: 'Papa' }, { id: 'nana', name: 'Nana', color: 'amber' }, { id: 'sam', name: 'Sam' }];
  expect(parseProfile({ ...copy(), parents: three }).parents).toEqual(three);
});

it.each([
  ['nobody at all', []],
  ['an id used twice', [{ id: 'sam', name: 'Sam' }, { id: 'sam', name: 'Nana' }]],
  ['a name used twice', [{ id: 'a', name: 'Sam' }, { id: 'b', name: 'sam' }]],
  ['an id that means everyone', [{ id: 'both', name: 'Both' }]],
  ['an id that is a name', [{ id: 'Nana', name: 'Nana' }]],
  ['a colour the kiosk has no shade for', [{ id: 'nana', name: 'Nana', color: 'green' }]],
])('refuses parents with %s', (_name, parents) => {
  expect(() => parseProfile({ ...copy(), parents })).toThrow("Otto's profile: parents");
});

it.each([
  ['an unknown setting', (p: any) => { p.extra = 1; }],
  ['a time that is not one', (p: any) => { p.alarm.schoolTime = '7:00'; }],
  ['a time zone that is not one', (p: any) => { p.timezone = 'Somewhere/Else'; }],
  ['a riddle id used twice', (p: any) => { const r = { id: 'a', text: 't', answers: ['x'], hints: ['1', '2'], explain: 'e' }; p.riddles = [r, r]; }],
  ['a missing name', (p: any) => { delete p.childName; }],
])('refuses %s', (_name, change) => {
  const p = copy();
  change(p);
  expect(() => parseProfile(p)).toThrow("Otto's profile");
});

it('a deployed Otto without a file refuses to start', async () => {
  vi.stubEnv('K_SERVICE', 'heartbeat');
  await expect(import('../src/profile/settings')).rejects.toThrow('RUPERT_OTTO_PROFILE is required');
});

it('the family\'s settings reach the prompts, the riddles, the alarm, the first week and the clock', async () => {
  const riddle = { id: 'mine-1', text: 'What is it?', answers: ['this'], hints: ['one', 'two'], explain: 'because' };
  withProfile((p) => {
    Object.assign(p, { childName: 'Ada', childAge: 8, childSubject: 'she', childPossessive: 'her', childPlural: false, timezone: 'Europe/Paris', riddles: [riddle] });
    p.alarm = { schoolTime: '06:20', latestSchoolTime: '06:45' };
    p.schedule = { baseline: { frames: {}, dayFrame: {} }, fixtures: [] };
  });
  expect((await import('../src/swarm/compose-skin')).COMPOSE_SKIN_SYSTEM).toContain('an 8-year-old');
  expect((await import('../src/swarm/riddle-check')).RIDDLE_CHECK_SYSTEM).toContain('she is 8.\n  She does not need the word');
  expect((await import('../src/judges/rubrics/otto.skin-compose.quality-v1')).RUBRIC).toContain('runs the day for Ada (age 8)');
  expect((await import('../src/services/riddleBank')).RIDDLES).toEqual([riddle]);
  const alarm = await import('../src/lib/alarm');
  expect([alarm.DEFAULT_SCHOOL_TIME, alarm.SCHOOL_CAP]).toEqual(['06:20', '06:45']);
  expect((await import('../src/services/riddles')).RIDDLE_TZ).toBe('Europe/Paris');
  expect((await import('../src/lib/scheduleV2/seedData')).seedBaseline).toEqual({ frames: {}, dayFrame: {} });
});
