/**
 * One clock (agents/local-time.ts): every date a model or a person reads, and every day something belongs to, goes through it.
 * This file reads all five agents and both dashboards, so the pull request checks run it for a change to any of them.
 */
import './fixtures/profile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  addDays, atClock, away, clockOf, daysBetween, dayWritten, follow, HERE, instantOf, isZone, localDay, localIso, modelInputInLocalTime, sayWhen, startOfDay, toLocal, weekdayOf, zoneAt, zoneName,
} from '../src/platform/local-time';
import { bindLifeModel, lensCall } from '../src/platform/lens-call';
import { clockAfter } from '../src/platform/whereabouts';
import { settings } from '../src/profile/settings';
const { datesByHand, makesUnlocatedFunction } = require('../../../scripts/dates-by-hand.cjs') as { datesByHand: (text: string) => string[]; makesUnlocatedFunction: (text: string) => boolean };

const NY = 'America/New_York', BERLIN = 'Europe/Berlin', KATHMANDU = 'Asia/Kathmandu';
const REPO = path.join(__dirname, '../../..');

describe('what a model reads', () => {
  const cases: [what: string, before: string, after: string][] = [
    ['an email header', '{"date":"Tue, 22 Dec 2026 21:38:00 +0000"}', '{"date":"Tue, 22 Dec 2026 16:38:00 -0500"}'],
    ['a header from another zone', 'Tue, 22 Dec 2026 13:38:00 -0800 (PST)', 'Tue, 22 Dec 2026 16:38:00 -0500'],
    ['an ISO time, over a day line', 'at 2026-12-23T02:10:00.000Z.', 'at 2026-12-22T21:10:00-05:00.'],
    ['summer time', '2026-07-01T14:00:00Z', '2026-07-01T10:00:00-04:00'],
    ['words', 'read 2026-12-22 21:38 UTC', 'read 2026-12-22T16:38:00-05:00'],
    ['a counted date', '{"dueDate":"1766440800000","id":"1766440800000"}', '{"dueDate":"2025-12-22T17:00:00-05:00","id":"1766440800000"}'],
    ['a forecast hour in seconds', '{"dt":1766440800,"sunset":1766440800,"elapsedMs":1766440800}', '{"dt":"2025-12-22T17:00:00-05:00","sunset":"2025-12-22T17:00:00-05:00","elapsedMs":1766440800}'],
    ['JSON inside JSON', JSON.stringify({ c: JSON.stringify({ startAt: 1766440800000 }) }), JSON.stringify({ c: JSON.stringify({ startAt: '2025-12-22T17:00:00-05:00' }) })],
    ['a stored timestamp', '{"createdAt":{"_seconds":1766440800,"_nanoseconds":5}}', '{"createdAt":"2025-12-22T17:00:00-05:00"}'],
  ];
  it.each(cases)('%s is on the local clock', (_what, before, after) => {
    expect(toLocal(before, NY)).toBe(after);
    expect(toLocal(after, NY)).toBe(after);
  });

  it.each(['evt-2026-12-22T21:38:00Z', 'https://example.test/a?t=2026-12-22T21:38:00Z&b=1', 'brief/2026-12-22T21:38:00Z/a', '2026-12-22T16:38:00', '2026-12-22', '4:38 PM', '{"chatId":1766440800000}', 'call 1766440800000'])(
    'leaves %s alone', (text) => { expect(toLocal(text, NY)).toBe(text); });

  it('is converted in the instructions, the messages, the tool results and the judge\'s facts, and what the model said is kept', () => {
    const utc = '2026-12-22T21:38:00Z', local = '2026-12-22T16:38:00-05:00';
    const said = { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'x', input: { at: utc } }] };
    expect(modelInputInLocalTime({
      system: `Now ${utc}`, messages: [{ role: 'user', content: utc }, said, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: utc }] }],
      substrate: { 'grounding.sent': utc, 'flush.at': utc },
    }, NY)).toEqual({
      system: `Now ${local}`, messages: [{ role: 'user', content: local }, said, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: local }] }],
      substrate: { 'grounding.sent': local, 'flush.at': utc },
    });
  });

  it('goes through it on the way out of Life', async () => {
    let got: unknown;
    bindLifeModel(async (_surface, request) => { got = request; return {} as never; });
    await lensCall('life.chat-response-v1', { intent: 'chat', model: 'm', system: 's', messages: [{ role: 'user', content: 'sent 2026-12-22T21:38:00Z' }] } as never);
    expect(got).toMatchObject({ messages: [{ content: `sent ${localIso('2026-12-22T21:38:00Z', settings.static.timezone)}` }] });
  });

  it('goes through it on the way out of every agent', () => {
    for (const door of ['agents/life/src/platform', 'agents/pm/functions/src/platform', 'agents/home/functions/src/platform', 'agents/otto/functions/src/swarm']) {
      expect(fs.readFileSync(path.join(REPO, door, 'lens-call.ts'), 'utf8'), door).toMatch(/modelInputInLocalTime\(req(uest)?, /);
    }
  });
});

describe('days and moments', () => {
  it('a day is the local one', () => {
    expect(localDay('2026-12-23T02:10:00Z', NY)).toBe('2026-12-22');
    expect(localDay(new Date('2026-12-22T23:30:00Z'), BERLIN)).toBe('2026-12-23');
    expect(localDay('2026-12-22', NY)).toBe('2026-12-22');
    expect([addDays('2026-12-31', 1), addDays('2027-03-01', -1), weekdayOf('2026-12-22'), daysBetween('2026-10-31', '2026-11-02')]).toEqual(['2027-01-01', '2027-02-28', 2, 2]);
    expect([dayWritten('december 14 2026'), dayWritten('some time')]).toEqual(['2026-12-14', '']);
  });

  it('holds across the clock changes', () => {
    expect(startOfDay('2026-03-08', NY).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDay('2026-03-09', NY).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(atClock('2026-03-08', '02:30', NY).toISOString()).toBe('2026-03-08T07:30:00.000Z');   // skipped: an hour later
    expect(atClock('2026-11-01', '01:30', NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');   // twice: the first
    expect(localIso('2026-12-22T00:00:00Z', KATHMANDU)).toBe('2026-12-22T05:45:00+05:45');
  });

  it('reads every form the services use', () => {
    const at = Date.parse('2025-12-22T22:00:00Z');
    for (const form of [at, at / 1000, String(at), new Date(at), { toMillis: () => at }, { toDate: () => new Date(at) }, { seconds: at / 1000 }, { _seconds: at / 1000 }, '2025-12-22T17:00:00', 'Mon, 22 Dec 2025 22:00:00 +0000'])
      expect(instantOf(form, NY)?.getTime()).toBe(at);
    expect([instantOf('soon', NY), instantOf('', NY), instantOf(null, NY), clockOf(undefined, NY)]).toEqual([null, null, null, null]);
    expect([localDay(null, NY), localIso('soon', NY), sayWhen(null, NY), sayWhen('', NY, 'day', 'none')]).toEqual(['', '', 'unknown', 'none']);
    expect([isZone(BERLIN), isZone('Mars/Olympus'), isZone('')]).toEqual([true, false, false]);
  });

  it('says it for a person', () => {
    const at = '2026-12-22T21:38:00Z';
    expect([sayWhen(at, NY), sayWhen(at, NY, 'time'), sayWhen('2026-12-22', NY, 'day'), sayWhen(at, BERLIN, 'time'), sayWhen(at, NY, 'full')])
      .toEqual(['Tue, Dec 22, 4:38 PM', '4:38 PM', 'Tue, Dec 22', '10:38 PM', 'Tuesday, December 22, 2026 at 4:38 PM EST']);
  });
});

describe('where the operator is', () => {
  const LA = 'America/Los_Angeles', left = Date.parse('2026-12-24T20:00:00Z'), back = Date.parse('2026-12-27T20:00:00Z');
  const NOW = Date.parse('2026-12-26T18:00:00Z');
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); follow(NY, [{ from: left, zone: LA }]); });
  afterEach(() => { vi.useRealTimers(); follow(settings.static.timezone); });

  it('is home until they are somewhere else', () => {
    follow(NY);
    expect([zoneAt(), away(), sayWhen('2026-12-25T21:38:00Z', HERE), zoneName(HERE)]).toEqual([NY, false, 'Fri, Dec 25, 4:38 PM', 'ET']);
    follow(NY, [{ from: left, zone: 'Mars/Olympus' }, { from: NaN, zone: LA }]);
    expect(zoneAt()).toBe(NY);
  });

  it('each time is on the clock where they were then, and on a trip it names the zone', () => {
    expect([sayWhen('2026-12-22T21:38:00Z', HERE), sayWhen('2026-12-25T21:38:00Z', HERE, 'time'), sayWhen('2026-12-25', HERE, 'day')])
      .toEqual(['Tue, Dec 22, 4:38 PM EST', '1:38 PM PST', 'Fri, Dec 25']);
    expect(toLocal('2026-12-22T21:38:00Z and 2026-12-25T21:38:00Z', HERE)).toBe('2026-12-22T16:38:00-05:00 and 2026-12-25T13:38:00-08:00');
    expect([localDay('2026-12-23T04:30:00Z', HERE), localDay('2026-12-26T06:30:00Z', HERE)]).toEqual(['2026-12-22', '2026-12-25']);
    expect([zoneAt('2026-12-22T21:38:00Z'), zoneAt(), zoneAt(new Date(), BERLIN)]).toEqual([NY, LA, BERLIN]);
  });

  it('a time they say is on the clock where they are, and each day starts where it did', () => {
    expect(instantOf('2026-12-26T15:00:00', HERE)?.toISOString()).toBe('2026-12-26T23:00:00.000Z');
    expect(instantOf('2026-12-24T14:30:00', HERE)?.toISOString()).toBe('2026-12-24T22:30:00.000Z');   // the clock showed it twice: the later place
    expect([startOfDay('2026-12-24', HERE).toISOString(), startOfDay('2026-12-25', HERE).toISOString()]).toEqual(['2026-12-24T05:00:00.000Z', '2026-12-25T08:00:00.000Z']);
  });

  it('back home nothing names a zone but what happened on the trip', () => {
    vi.setSystemTime(Date.parse('2026-12-28T18:00:00Z'));
    follow(NY, [{ from: left, zone: LA }, { from: back, zone: NY }]);
    expect([sayWhen('2026-12-28T21:38:00Z', HERE), sayWhen('2026-12-25T21:38:00Z', HERE, 'time')]).toEqual(['Mon, Dec 28, 4:38 PM', '1:38 PM PST']);
    expect(instantOf('2026-12-27T13:30:00', HERE)?.toISOString()).toBe('2026-12-27T18:30:00.000Z');   // the clock skipped it
  });

  it('comes from the location Life works out, once two fixes agree', () => {
    const home = { home: NY, stays: [] };
    expect(clockAfter(home, 40.71, -74.0, 1)).toBeNull();
    const once = clockAfter(home, 34.05, -118.24, 1000)!;
    expect(once).toEqual({ home: NY, stays: [], maybe: { from: 1000, zone: LA } });
    expect(clockAfter(once, 40.71, -74.0, 2000)).toEqual({ home: NY, stays: [], maybe: null });
    const twice = clockAfter(once, 34.1, -118.3, 2000)!;
    expect(twice).toEqual({ home: NY, stays: [{ from: 1000, zone: LA }], maybe: null });
    expect(clockAfter(twice, 34.05, -118.24, 3000)).toBeNull();
    expect(clockAfter(home, 999, 0, 1)).toBeNull();
  });

  it('is looked up before any function of Life or PM runs', () => {
    const roots = ['agents/life/src', 'agents/pm/functions/src'].flatMap((r) => fs.readdirSync(path.join(REPO, r), { recursive: true }).map((f) => `${r}/${f}`)).filter((f) => f.endsWith('.ts'));
    expect(makesUnlocatedFunction("import { HttpsError, onCall } from 'firebase-functions/v2/https';")).toBe(true);
    expect(roots.filter((f) => makesUnlocatedFunction(fs.readFileSync(path.join(REPO, f), 'utf8')))).toEqual(['agents/life/src/platform/scheduled-jobs.ts', 'agents/pm/functions/src/platform/scheduled-jobs.ts']);
  });
});

describe('no other file does it by hand', () => {
  /** These may, and why. A new one needs a reason as good. */
  const MAY: Record<string, string> = {
    'agents/life/src/platform/scheduled-jobs.ts': 'steps through a cron line, whose days have no zone', 'agents/pm/functions/src/platform/scheduled-jobs.ts': 'the same file',
    'agents/home/functions/src/platform/scheduled-jobs.ts': 'the same file', 'agents/otto/functions/src/lib/scheduled-jobs.ts': 'the same file', 'agents/exchange/functions/src/platform/scheduled-jobs.ts': 'the same file',
    'agents/otto/functions/src/lib/time.ts': 'gives the repeat-rule library the zoneless times it needs',
    'agents/otto/functions/src/lib/scheduleV2/compile.ts': "the kiosk's own file: it is handed a local day and only reads that day back",
    'agents/otto/functions/src/services/adminSchedule.ts': 'hands compile.ts a local day', 'agents/otto/functions/src/services/dayState.ts': 'hands compile.ts a local day',
    'agents/otto/functions/src/scripts/ottoctl.ts': 'a command for the test database, on the clock of whoever runs it', 'agents/otto/functions/src/scripts/device-enrollment.ts': 'a command, on the clock of whoever runs it',
    'agents/exchange/functions/src/sealed/exchange.ts': 'counts messages per UTC day for a limit nobody reads', 'agents/exchange/functions/src/routes.ts': 'counts calls per hour for a limit nobody reads',
    'agents/pm/functions/src/profile/settings.ts': 'home, when a profile names none', 'agents/home/functions/src/platform/home.ts': 'home, when the settings name none', 'agents/exchange/functions/src/zone.ts': 'the zone of its nightly summary',
    'agents/pm/hosting/modules/config.js': 'an example in an empty box',
    'agents/home/functions/src/groceries/feed.ts': 'rounds a UTC time to the second for the tablets, which show their own',
  };
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(ts|js)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [path.join(dir, e.name)] : []);
  const ROOTS = ['agents/life/src', 'agents/pm/functions/src', 'agents/home/functions/src', 'agents/otto/functions/src', 'agents/exchange/functions/src', 'agents/life/hosting', 'agents/pm/hosting'];
  const slips: (text: string) => string[] = datesByHand;

  it('finds each way it was done before', () => {
    for (const line of ["d.toLocaleTimeString('en-US')", "d.toLocaleString('en-US', {\n  timeZone: z })", 'new Date().getHours()', 'new Date().toISOString().slice(0, 10)', 'r.timestamp.slice(0,10)', '(r.occurredAt || a).x; r.occurredAt?.slice(0, 10)', 'new Date(`${d}T12:00:00Z`)', "sayWhen(d, 'America/New_York')"])
      expect(slips(line), line).not.toEqual([]);
    for (const line of ["n.toLocaleString('en-US')", 'sha.slice(0, 12)', '// new Date().getHours()']) expect(slips(line), line).toEqual([]);
  });

  it('in any agent or on either dashboard', () => {
    const files = ROOTS.flatMap((root) => walk(path.join(REPO, root))).map((f) => path.relative(REPO, f)).filter((f) => !/\/local-time\.(ts|js)$/.test(f));
    expect(files.length).toBeGreaterThan(400);
    const found = files.flatMap((f) => slips(fs.readFileSync(path.join(REPO, f), 'utf8')).map((why) => ({ f, why })));
    expect(found.filter(({ f }) => !MAY[f]).map(({ f, why }) => `${f} ${why}`)).toEqual([]);
    expect(Object.keys(MAY).filter((f) => !found.some((x) => x.f === f)), 'no longer needs its exception').toEqual([]);
  });
});
