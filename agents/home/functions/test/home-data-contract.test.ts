// The house's own validator decides whether our schemas are right: every fixture must get the same verdict from both, and
// what we project must pass it.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeDataResponse } from '../src/house/handler';
import { projectWeather } from '../src/weather/project';
import { CalendarDataSchema, CONDITIONS, TopicEnvelopeSchema, WeatherDataSchema } from '../src/contracts/home-data-v1';

const DIR = join(__dirname, 'fixtures/home-data');
const PY = `
import sys, json
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import validate as v
out = []
for raw in json.load(sys.stdin):
    try:
        v.validate(raw.encode('utf-8', 'surrogatepass')); out.append('ok')
    except v.Invalid as e:
        out.append(e.code)
print(json.dumps(out))
`;
const house = (raws: string[]): string[] => JSON.parse(execFileSync('python3', ['-c', PY, DIR], { input: JSON.stringify(raws), encoding: 'utf8' }));
const ours = (raw: string): boolean => TopicEnvelopeSchema.safeParse(JSON.parse(raw)).success;
const fixture = (name: string) => JSON.parse(readFileSync(join(DIR, name), 'utf8'));

describe('home-data-v1 agrees with the house', () => {
  it('on every fixture', () => {
    const topics = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('bundle'));
    expect(topics.length).toBeGreaterThanOrEqual(10);
    const raws = topics.map((f) => readFileSync(join(DIR, f), 'utf8'));
    const theirs = house(raws);
    expect(topics.map((f, i) => [f, ours(raws[i]!)])).toEqual(topics.map((f, i) => [f, theirs[i] === 'ok']));
  });

  it('on every field dropped, replaced or added, one at a time', () => {
    const wrong = [null, true, -1, 0, 1.5, 999, '', 'x', ' ', 'a\u0007b', 'a‎b', 'a b', '\ud800', '😀'.repeat(90), '2026-02-30', '2026-12-06T24:00:00Z', '2026-12-06T24:00:00-05:00', '2026-12-06T18:00:60-05:00', '2026-12-06T18:00:00+14:30', [], {}];
    const cases: string[] = [];
    for (const name of ['weather-ok.json', 'calendar-ok.json', 'calendar-empty.json', 'weather-unavailable.json']) {
      const walk = (node: any, root: any) => {
        for (const k of Object.keys(node)) {
          const had = node[k];
          for (const w of wrong) { node[k] = w; cases.push(JSON.stringify(root)); }
          if (!Array.isArray(node)) { delete node[k]; cases.push(JSON.stringify(root)); }
          node[k] = had;
          if (had && typeof had === 'object') walk(had, root);
        }
        if (!Array.isArray(node)) { node.extra = 1; cases.push(JSON.stringify(root)); delete node.extra; }
      };
      const root = fixture(name);
      walk(root, root);
    }
    expect(cases.length).toBeGreaterThan(1000);
    const theirs = house(cases);
    // Publishing only what the house takes is the rule with no exception.
    expect(cases.filter((c, i) => ours(c) && theirs[i] !== 'ok').slice(0, 5)).toEqual([]);
    // Nor do we refuse what it takes, but for a local T24:00:00: datetime.fromisoformat's answer depends on the Python.
    const differ = cases.filter((c, i) => ours(c) !== (theirs[i] === 'ok') && !c.includes('T24:'));
    expect(differ.slice(0, 5)).toEqual([]);
  });

  it('keeps the largest topic inside its byte limit', () => {
    const wide = '😀';
    const weather = { ...fixture('weather-ok.json') };
    weather.data = { ...weather.data, location: wide.repeat(40) };
    expect(WeatherDataSchema.safeParse(weather.data).success).toBe(true);
    const start = (h: number) => `2026-12-06T${String(h).padStart(2, '0')}:00:00-05:00`;
    const events = Array.from({ length: 12 }, (_, i) => ({ id: `e${String(i).padStart(2, '0')}`, title: wide.repeat(80), who: wide.repeat(24), start: start(i), end: start(i + 1), allDay: false }));
    const calendar = { ...fixture('calendar-ok.json'), data: { day: '2026-12-06', events } };
    expect(CalendarDataSchema.safeParse(calendar.data).success).toBe(true);
    expect([JSON.stringify(weather), JSON.stringify(calendar)].map(ours)).toEqual([true, true]);
  });

  it('sends a whole fetch the house takes, topic by topic', () => {
    const now = Date.parse('2026-12-10T12:20:00Z');
    const hour = Date.parse('2026-12-10T12:00:00Z');
    const at = (i: number, step: number) => ({ atMs: hour + i * step * 3_600_000, condition: 'snow' as const });
    const data = projectWeather({
      now: { temp: 30.2, condition: 'snow' },
      hourly: Array.from({ length: 48 }, (_, i) => ({ ...at(i, 1), temp: 30 - i / 3 })),
      daily: Array.from({ length: 8 }, (_, i) => ({ ...at(i, 24), high: 34.5, low: 20.5 })),
    }, { timeZone: 'America/New_York', label: 'Home' }, now);
    const weather = TopicEnvelopeSchema.parse({ topic: 'weather', version: 1, publisher: 'rupert-home', revision: 1, fetchedAt: '2026-12-10T12:20:00Z', ttlSeconds: 3600, status: 'ok', data });
    const { body } = homeDataResponse([weather, TopicEnvelopeSchema.parse(fixture('calendar-ok.json'))]);
    const py = "import sys; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); import validate as v; print([(t, c) for t, _, c in v.validate_bundle(sys.stdin.buffer.read())])";
    expect(execFileSync('python3', ['-c', py, DIR], { input: body, encoding: 'utf8' }).trim()).toBe("[('weather', None), ('calendar', None)]");
  });

  it('names the same conditions', () => {
    const py = readFileSync(join(DIR, 'validate.py'), 'utf8');
    const listed = /CONDITIONS = \(([^)]*)\)/.exec(py)![1]!.match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
    expect([...CONDITIONS]).toEqual(listed);
  });
});
