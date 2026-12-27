import { settings } from '../src/profile/settings';
import { vi } from 'vitest';
vi.mock('../src/profile/settings',async (orig) => {
  const {settings} = await orig<typeof import('../src/profile/settings')>();
  return {settings:{...settings, static:{...settings.static, timezone:'America/New_York'}, githubLogins:['account1'], githubNamePattern:'sample owner'}};
});
import { describe, it, expect } from 'vitest';
import { summarizeByDay, isLateNight, localParts, GitHubAdapter, activityRanges, type GitHubCommit } from '../src/environment/adapters/github';

const c = (at: string, repo = 'sample/RupertLife', account = 'sample'): GitHubCommit =>
  ({ sha: at, account, repo, message: 'm', at });

describe('github work-activity (A6)', () => {
  it('buckets by LOCAL date (America/New_York), not UTC', () => {
    expect(localParts('2026-10-11T02:30:00Z')).toEqual({ date: '2026-10-10', hour: 22, time: '22:30' });
  });

  it('late-night window is 23:00–04:59 local', () => {
    expect([22, 23, 0, 4, 5].map(isLateNight)).toEqual([false, true, true, true, false]);
  });

  it('per-day: count, first/last local time, late-night flag, per-repo + per-account', () => {
    const days = summarizeByDay([
      c('2026-10-10T13:05:00Z'),
      c('2026-10-11T03:40:00Z', 'project/x', 'project'),
      c('2026-10-10T18:00:00Z', 'team/y', 'worker'),
    ]);
    expect(days['2026-10-10']).toEqual({
      commits: 3, firstCommitLocal: '09:05', lastCommitLocal: '23:40', lateNightCommits: 1, lateNight: true,
      firstCommitAt: '2026-10-10T13:05:00Z', lastCommitAt: '2026-10-11T03:40:00Z',
      byRepo: { 'sample/RupertLife': 1, 'project/x': 1, 'team/y': 1 },
      byAccount: { sample: 1, project: 1, 'worker': 1 },
    });
  });

  it('a commit after midnight belongs to the previous WORK day (05:00 rollover)', () => {
    const days = summarizeByDay([c('2026-10-10T20:00:00Z'), c('2026-10-11T05:30:00Z'), c('2026-10-11T13:00:00Z')]);
    expect(days['2026-10-10']).toMatchObject({ commits: 2, lastCommitLocal: '01:30', lateNightCommits: 1 });
    expect(days['2026-10-11']).toMatchObject({ commits: 1, firstCommitLocal: '09:00' });
  });

  it('normalize keeps the legacy fields consumers read and adds byDay', () => {
    const [r] = new GitHubAdapter().normalize([c(new Date().toISOString())]);
    expect(r.value).toBe(1);
    expect(r.metadata).toMatchObject({ commitsByRepo: { 'sample/RupertLife': 1 }, daysSinceLastCommit: 0, activeDays: 1 });
    expect(Object.keys((r.metadata as any).byDay)).toHaveLength(1);
  });
});

describe('github authorship', () => {
  it("counts Operator's commits under any of his author identities, not collaborators'", async () => {
    const { isOperatorCommit } = await import('../src/environment/adapters/github');
    expect(isOperatorCommit({ author: { login: 'Account1' }, commit: { author: { name: 'x' } } })).toBe(true);
    expect(isOperatorCommit({ author: null, commit: { author: { name: 'Sample Owner' } } })).toBe(true);
    expect(isOperatorCommit({ author: { login: 'someone' }, commit: { author: { name: 'Someone Else' } } })).toBe(false);
  });
});

describe('6-week busy baseline', () => {
  it('counts zero days, finds the peak week, and grades a day against the baseline', async () => {
    const { busyBaseline, busyLevel, workspaceOf } = await import('../src/environment/adapters/github');
    const mk = (day: string, n: number) => Array.from({ length: n }, (_, i) => c(`${day}T${String(14 + (i % 8)).padStart(2, '0')}:00:00Z`));
    const commits = [...mk('2026-10-05', 30), ...mk('2026-10-06', 10), ...mk('2026-10-08', 50)];
    const b = busyBaseline(commits, '2026-10-10', 7);
    expect(b.dailyCounts).toEqual({ '2026-10-03': 0, '2026-10-04': 0, '2026-10-05': 30, '2026-10-06': 10, '2026-10-07': 0, '2026-10-08': 50, '2026-10-09': 0 });
    expect(b.busy).toMatchObject({ max: 50, maxDay: '2026-10-08', activeDays: 3 });
    expect(busyLevel(50, { median: 10, p75: 30, p90: 45, max: 50 })).toBe('one of the busiest days');
    expect(busyLevel(0, { median: 10, p75: 30, p90: 45, max: 50 })).toBe('none');
    expect(workspaceOf('example-work/app')).toBe('work');
    expect(workspaceOf('example-project/project')).toBe('project');
    expect(workspaceOf('sample/rupertlife')).toBe('personal');
  });
});

describe('signal body trend (computed, not model-derived)', () => {
  it('the 7-day change is worked out from the readings: 180.4 → 180.0 = −0.4 lb', async () => {
    const { bodyTrend } = await import('../src/signals/processor');
    const h = [['03-09', 180.0, 20.0], ['03-08', 179.0, 19.8], ['03-07', 180.2, 20.0], ['03-05', 180.4, 20.0], ['03-04', 181.4, 20.4], ['03-02', 180.4, 20.0], ['03-01', 181.0, 20.2]]
      .map(([d, w, f]) => ({ date: `2026-${d}`, weight_lb: w as number, body_fat: f as number }));
    expect(bodyTrend(h, 7)).toEqual({ from: { date: '2026-03-02', weight_lb: 180.4, body_fat: 20.0 }, to: { date: '2026-03-09', weight_lb: 180.0, body_fat: 20.0 }, weightChangeLb: -0.4, bodyFatChangePct: 0 });
    expect(bodyTrend(h.slice(0, 1), 7)).toBeNull();
  });
});

describe('activityRanges — repo Activity API (2026-10-28: branch work was invisible)', () => {
  const Z = '0000000000000000000000000000000000000000';
  const now = Date.parse('2026-10-28T12:00:00Z');
  const cutoff = now - 7 * 864e5;
  const at = (h: number) => new Date(now - h * 36e5).toISOString();
  const entries = [
    { activity_type: 'branch_creation', before: Z, after: 'b1', timestamp: at(1) },
    { activity_type: 'push',            before: 'p0', after: 'p1', timestamp: at(2) },
    { activity_type: 'pr_merge',        before: 'm0', after: 'm1', timestamp: at(3) },
    { activity_type: 'branch_deletion', before: 'd0', after: Z,  timestamp: at(4) },
    { activity_type: 'push',            before: 'o0', after: 'o1', timestamp: at(24 * 9) },
  ];
  it('compares a new branch against the default branch', () => {
    expect(activityRanges(entries, 'main', cutoff)[0]).toEqual({ base: 'main', head: 'b1', at: at(1) });
  });
  it('keeps pushes and merges, drops deletions and anything outside the window', () => {
    expect(activityRanges(entries, 'main', cutoff).map(r => r.head)).toEqual(['b1', 'p1', 'm1']);
  });
  it('tolerates junk', () => {
    expect(activityRanges(undefined as any, 'main', cutoff)).toEqual([]);
    expect(activityRanges([{}, null], 'main', cutoff)).toEqual([]);
  });
});
