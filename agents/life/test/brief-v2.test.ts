import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { formatDayContext, type DayContext } from '../src/brain/day-context';
import { formatProfile, PROFILE_SEED } from '../src/profile/operator';
import { formatNotability, type MetricFlag } from '../src/brain/notability';

const flag = (o: Partial<MetricFlag>): MetricFlag => ({ metric: 'hrv', label: 'nightly HRV', unit: 'ms', value: 97, date: '2026-10-10',
  baseline: { n: 25, median: 105, mad: 9, from: '2026-09-15', to: '2026-10-09' }, z: -0.6, percentile: 26, level: 'normal', notable: false, known: true, ...o });

describe('brief v2 inputs', () => {
  it('notability block: verdicts are explicit, known metrics are marked ALREADY SEEN', () => {
    const txt = formatNotability([flag({}), flag({ metric: 'remMin', label: 'REM', value: 20, level: 'exceptionally low', notable: true, percentile: 2 })]);
    expect(txt).toContain('nightly HRV (2026-10-10): 97 ms → normal for you, p26');
    expect(txt).toContain('ALREADY SEEN');
    expect(txt).toMatch(/REM .* EXCEPTIONALLY LOW for you, p2.*NOTABLE/);
  });

  it('day context: missing signals read as NO DATA, a commit-free day as a datapoint', () => {
    const none: DayContext = { date: '2026-10-10', calendar: null, work: null, workload: null, claudePlan: null };
    const t = formatDayContext(none);
    expect(t).toContain('calendar: NO DATA (background, not an alert)');
    expect(t).toContain('work activity: NO DATA');
    const quiet: DayContext = { ...none, calendar: [], work: { yesterday: '2026-10-09', commits: 0, firstCommitLocal: null, lastCommitLocal: null,
      lateNightCommits: 0, repos: 0, lateNightDays7d: 0, lastCommitToSleepMin: null, accounts: ['sample-user'], busy: null, byWorkspace: {} } };
    expect(formatDayContext(quiet)).toContain('2026-10-09: no commits');
    expect(formatDayContext(quiet)).toContain('nothing on the calendar today');
  });

  it('day context: late-night work and the commit→sleep gap are stated', () => {
    const c: DayContext = { date: '2026-10-10', calendar: [{ title: 'Standup', when: '9:00 AM–9:15 AM', allDay: false }], workload: null, claudePlan: null,
      work: { yesterday: '2026-10-09', commits: 17, firstCommitLocal: '07:23', lastCommitLocal: '23:37', lateNightCommits: 2, repos: 3,
        lateNightDays7d: 2, lastCommitToSleepMin: 25, accounts: [], busy: { level: 'typical', median: 37, p90: 62, max: 143, maxDay: '2026-10-04', days: 42 }, byWorkspace: { personal: 10, work: 7 } } };
    const t = formatDayContext(c);
    expect(t).toContain('17 commits across 3 repo(s) (personal 10, work 7), 07:23–23:37 local — TYPICAL vs his 42-day baseline (median 37/day, top-10% ≥62, peak 143 on 2026-10-04); 2 LATE-NIGHT commit(s)');
    expect(t).toContain('last commit → sleep onset: 25 min');
    expect(t).toContain('- 9:00 AM–9:15 AM: Standup');
  });

  it('profile v1 seed carries only stated decisions, and formats as a labeled block', () => {
    const t = formatProfile(PROFILE_SEED);
    expect(t).toContain("[OPERATOR'S PROFILE]");
    expect(t).toContain('Already seen before this brief');
    expect(PROFILE_SEED.knownPatterns.join(' ')).toContain('(D8)');
  });
});

describe('B7 push bodies are plain text', () => {
  it('strips markdown emphasis, code, headings; keeps bullets readable', async () => {
    const { plainText } = await import('../src/comms/push');
    expect(plainText('**HRV 67** is *exceptionally* low — see `p3`')).toBe('HRV 67 is exceptionally low — see p3');
    expect(plainText('## Today\n- rest\n* hydrate')).toBe('Today\n• rest\n• hydrate');
    expect(plainText('5 * 3 = 15')).toBe('5 * 3 = 15');
  });
});

describe('chat tools', () => {
  it('every chat tool name is unique (Anthropic rejects the whole request otherwise — caught by rupert-flush-test)', async () => {
    const { TOOLS } = await import('../src/chat/rupert');
    const names = TOOLS.map(t => t.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  }, 60_000);
});

describe('composer notability view', () => {
  it('known + normal metrics appear by NAME only — no value to restate', async () => {
    const { formatNotabilityForComposer } = await import('../src/brain/notability');
    const t = formatNotabilityForComposer([flag({}), flag({ metric: 'remMin', label: 'REM', value: 42, level: 'low end of range', percentile: 8 }),
      flag({ metric: 'stepsYday', label: "yesterday's steps", unit: 'steps', value: 2828, known: false })]);
    expect(t).toContain('do not mention): nightly HRV, REM');
    expect(t).not.toContain('97 ms');
    expect(t).not.toContain('42');
    expect(t).toContain("yesterday's steps 2828 steps");
    expect(t).toContain('NOTABLE (news — say why it matters today):\n- none');
  });
});

describe('Claude plan usage (ai-usage)', () => {
  it('parses the app usage card; rejects garbage', async () => {
    const { parseAiUsage } = await import('../src/ingest/ai-usage');
    const v = parseAiUsage({ plan: { plan: 'Max', windows: [{ label: 'Weekly · all models', percentUsed: 17, resetsAt: '2026-10-16T12:00:00.401Z' }],
      extraUsage: { enabled: true, percentUsed: 6, spent: '1.37', monthlyLimit: '20.00', currency: 'USD' } } }, new Date('2026-10-10T23:00:00Z'));
    expect(v).toMatchObject({ plan: 'Max', windows: [{ label: 'Weekly · all models', percentUsed: 17 }], extraUsage: { spent: 1.37, monthlyLimit: 20 } });
    expect(() => parseAiUsage({ plan: { windows: [{ label: 'x' }] } })).toThrow();
    expect(() => parseAiUsage({})).toThrow();
  });
  it('projects the percent at reset from the pace so far', async () => {
    const { projectAtReset } = await import('../src/brain/day-context');
    const now = Date.parse('2026-10-12T12:00:00Z');
    expect(projectAtReset('Weekly · all models', 30, '2026-10-16T12:00:00Z', now)).toBe(70);
    expect(projectAtReset('Weekly · all models', 5, '2026-10-16T11:00:00Z', Date.parse('2026-10-09T12:00:00Z'))).toBeNull();
  });
});
