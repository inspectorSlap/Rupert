import { settings } from '../../profile/settings';
import * as logger from 'firebase-functions/logger';
import { DataAdapter, NormalizedReading } from './base';
import { HERE } from '../../platform/here';
import { addDays, localIso } from '../../platform/local-time';
import { daysAgo } from '../../utils/date';

/** How far back a poll looks. Work can be pushed this long after it was done. */
export const POLL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const ZERO_SHA = '0000000000000000000000000000000000000000';
const TZ = HERE;
const EVENT_PAGES = 3;
const MAX_PUSHES = 300;
const COMPARE_BATCH = 20;

export const LATE_NIGHT = { fromHour: 23, toHour: 5 } as const;

export const GITHUB_ACCOUNTS = settings.githubAccounts;
const AUTHOR_LOGINS = new Set(settings.githubLogins);
const AUTHOR_NAME = new RegExp(settings.githubNamePattern, 'i');
export function isOperatorCommit(c: { author?: { login?: string } | null; commit?: { author?: { name?: string } } }): boolean {
  return AUTHOR_LOGINS.has(String(c.author?.login ?? '').toLowerCase()) || AUTHOR_NAME.test(c.commit?.author?.name ?? '');
}

export const SEARCH_AUTHORS = settings.githubAuthors;
export const HISTORY_DAYS = 42;
const SEARCH_SPACING_MS = 2100;

export function workspaceOf(repo: string): string {
  const owner = repo.split('/')[0].toLowerCase();
  if (owner === settings.workOwner || owner.includes(settings.workMatch) || owner.includes(settings.otherWorkMatch)) return settings.workspaceTwo;
  if (owner === settings.projectOwner || owner.includes(settings.projectMatch)) return settings.workspaceOne;
  return 'personal';
}

export interface GitHubCommit {
  sha: string | null;
  account: string;
  repo: string;
  message: string;
  at: string;
}

function headersFor(pat: string): Record<string, string> {
  return {
    'User-Agent': 'RupertLife/1.0',
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${pat}`,
  };
}

export function localParts(iso: string): { date: string; hour: number; time: string } {
  const wall = localIso(iso, TZ);
  return { date: wall.slice(0, 10), hour: Number(wall.slice(11, 13)), time: wall.slice(11, 16) };
}

export function isLateNight(hour: number): boolean {
  return hour >= LATE_NIGHT.fromHour || hour < LATE_NIGHT.toHour;
}

export function workDay(iso: string): string {
  const { date, hour } = localParts(iso);
  if (hour >= LATE_NIGHT.toHour) return date;
  return addDays(date, -1);
}

export function summarizeByDay(commits: GitHubCommit[]): Record<string, {
  commits: number; firstCommitLocal: string; lastCommitLocal: string; firstCommitAt: string; lastCommitAt: string;
  lateNightCommits: number; lateNight: boolean;
  byRepo: Record<string, number>; byAccount: Record<string, number>;
}> {
  const days: Record<string, any> = {};
  for (const c of [...commits].sort((a, b) => a.at.localeCompare(b.at))) {
    const { hour, time } = localParts(c.at);
    const d = days[workDay(c.at)] ??= { commits: 0, firstCommitLocal: time, lastCommitLocal: time, firstCommitAt: c.at, lastCommitAt: c.at, lateNightCommits: 0, lateNight: false, byRepo: {}, byAccount: {} };
    d.commits++;
    d.lastCommitLocal = time;
    d.lastCommitAt = c.at;
    if (isLateNight(hour)) { d.lateNightCommits++; d.lateNight = true; }
    d.byRepo[c.repo] = (d.byRepo[c.repo] ?? 0) + 1;
    d.byAccount[c.account] = (d.byAccount[c.account] ?? 0) + 1;
  }
  return days;
}

/** What GitHub answered to each key, by the secret's name. */
type Heard = (secret: string, status: number) => void;

export async function searchCommits(since: string, until?: string, heard?: Heard): Promise<GitHubCommit[]> {
  const end = until ?? daysAgo(-1);
  const windows: [string, string][] = [];
  for (let a = since; a < end;) { const bs = addDays(a, 7); windows.push([a, bs < end ? bs : end]); a = bs; }
  const perToken = await Promise.all(Object.entries(SEARCH_AUTHORS).map(async ([secret, authors]) => {
    const pat = process.env[secret];
    if (!pat) return [] as GitHubCommit[];
    const out: GitHubCommit[] = [];
    for (const author of authors) for (const [a, b] of windows) for (let page = 1; page <= 10; page++) {
      const q = encodeURIComponent(`author:${author} author-date:${a}..${b}`);
      const res = await fetch(`https://api.github.com/search/commits?q=${q}&per_page=100&page=${page}&sort=author-date&order=desc`, { headers: headersFor(pat) });
      heard?.(secret, res.status);
      await new Promise(r => setTimeout(r, SEARCH_SPACING_MS));
      if (!res.ok) { logger.warn('GitHub commit search failed', { secret, author, a, page, status: res.status }); break; }
      const j: any = await res.json();
      for (const it of j.items ?? []) {
        if (!isOperatorCommit(it)) continue;
        const repo = String(it.repository?.full_name ?? 'unknown');
        out.push({ sha: it.sha ?? null, account: workspaceOf(repo), repo, message: String(it.commit?.message ?? '').split('\n')[0].slice(0, 120),
          at: new Date(it.commit?.author?.date ?? Date.now()).toISOString() });
      }
      if ((j.items ?? []).length < 100) break;
    }
    return out;
  }));
  const seen = new Set<string>();
  return perToken.flat().filter(c => !c.sha || (seen.has(c.sha) ? false : (seen.add(c.sha), true)));
}

export function busyBaseline(commits: GitHubCommit[], today: string, days = HISTORY_DAYS) {
  const byDay = new Map<string, number>();
  for (const c of commits) byDay.set(workDay(c.at), (byDay.get(workDay(c.at)) ?? 0) + 1);
  const dates: string[] = [];
  for (let i = days; i >= 1; i--) dates.push(addDays(today, -i));
  const counts = dates.map(d => byDay.get(d) ?? 0);
  const sorted = [...counts].sort((a, b) => a - b);
  const q = (p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] : 0;
  const maxIdx = counts.indexOf(Math.max(...counts, 0));
  const weekly: { weekOf: string; commits: number; activeDays: number }[] = [];
  for (let i = 0; i < dates.length; i += 7) {
    const slice = counts.slice(i, i + 7);
    weekly.push({ weekOf: dates[i], commits: slice.reduce((a, b) => a + b, 0), activeDays: slice.filter(x => x > 0).length });
  }
  const peak = weekly.reduce((m, w) => (w.commits > m.commits ? w : m), weekly[0] ?? { weekOf: '', commits: 0, activeDays: 0 });
  return {
    dailyCounts: Object.fromEntries(dates.map((d, i) => [d, counts[i]])),
    busy: { days, median: q(0.5), p75: q(0.75), p90: q(0.9), max: counts[maxIdx] ?? 0, maxDay: dates[maxIdx] ?? null, activeDays: counts.filter(x => x > 0).length },
    weekly, peakWeek: peak,
  };
}

export function busyLevel(commits: number, busy: { median: number; p75: number; p90: number; max: number }): 'one of the busiest days' | 'busy for you' | 'typical' | 'light' | 'none' {
  if (commits === 0) return 'none';
  if (commits >= busy.p90 && busy.p90 > 0) return 'one of the busiest days';
  if (commits >= busy.p75 && busy.p75 > busy.median) return 'busy for you';
  if (commits < busy.median) return 'light';
  return 'typical';
}

export function activityRanges(entries: any[], defaultBranch: string, cutoffMs: number): { base: string; head: string; at: string }[] {
  const out: { base: string; head: string; at: string }[] = [];
  for (const a of entries ?? []) {
    if (!a?.after || a.after === ZERO_SHA || Date.parse(a.timestamp) < cutoffMs) continue;
    if (!['push', 'force_push', 'branch_creation', 'pr_merge', 'merge_queue_merge'].includes(a.activity_type)) continue;
    const base = a.before && a.before !== ZERO_SHA ? a.before : defaultBranch;
    out.push({ base, head: a.after, at: a.timestamp });
  }
  return out;
}

export class GitHubAdapter implements DataAdapter {
  id = 'github';
  readonly signal = 'work-activity' as const;
  name = 'GitHub';
  pollIntervalMinutes = 60;
  refused: string[] = [];

  private async fetchActivityCommits(user: string, pat: string, heard: (status: number) => void): Promise<GitHubCommit[] | null> {
    const headers = headersFor(pat);
    const cutoff = Date.now() - POLL_WINDOW_MS;
    const repos: { full_name: string; default_branch: string }[] = [];
    for (let page = 1; page <= 5; page++) {
      const res = await fetch(`https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100&page=${page}`, { headers });
      heard(res.status);
      if (!res.ok) { logger.warn('GitHub repo list failed — falling back to the events feed', { user, status: res.status }); return null; }
      const list: any[] = await res.json();
      const recent = list.filter(r => Date.parse(r.pushed_at) >= cutoff);
      repos.push(...recent.map(r => ({ full_name: String(r.full_name), default_branch: String(r.default_branch || 'main') })));
      if (list.length < 100 || recent.length < list.length) break;
    }
    const ranges: { repo: string; base: string; head: string; at: string }[] = [];
    let readable = 0;
    for (const r of repos) {
      const res = await fetch(`https://api.github.com/repos/${r.full_name}/activity?time_period=week&per_page=100`, { headers });
      if (!res.ok) { logger.warn('GitHub repo activity failed', { user, repo: r.full_name, status: res.status }); continue; }
      readable++;
      ranges.push(...activityRanges(await res.json(), r.default_branch, cutoff).map(x => ({ repo: r.full_name, ...x })));
    }
    if (repos.length && !readable) { logger.warn('GitHub activity unreadable for every repo — falling back to the events feed', { user, repos: repos.length }); return null; }
    const resolve = async (x: { repo: string; base: string; head: string; at: string }): Promise<GitHubCommit[]> => {
      try {
        const cmp = await fetch(`https://api.github.com/repos/${x.repo}/compare/${encodeURIComponent(x.base)}...${x.head}`, { headers });
        if (!cmp.ok) return [];
        const body = await cmp.json();
        return (body.commits ?? []).filter(isOperatorCommit).map((c: any) => ({
          sha: c.sha ?? null, account: workspaceOf(x.repo), repo: x.repo,
          message: String(c.commit?.message ?? '').split('\n')[0].slice(0, 120),
          at: c.commit?.author?.date ?? x.at,
        })).filter((c: GitHubCommit) => Date.parse(c.at) >= cutoff);
      } catch { return []; }
    };
    const out: GitHubCommit[] = [];
    const capped = ranges.slice(0, MAX_PUSHES);
    for (let i = 0; i < capped.length; i += COMPARE_BATCH) out.push(...(await Promise.all(capped.slice(i, i + COMPARE_BATCH).map(resolve))).flat());
    logger.info('GitHub activity poll', { user, repos: repos.length, ranges: ranges.length, commits: out.length });
    return out;
  }

  private async fetchAccountCommits(user: string, pat: string, heard: (status: number) => void): Promise<GitHubCommit[]> {
    const viaActivity = await this.fetchActivityCommits(user, pat, heard).catch((err: any) => {
      logger.warn('GitHub activity poll failed — falling back to the events feed', { user, err: err?.message }); return null;
    });
    if (viaActivity) return viaActivity;
    return this.fetchEventCommits(user, pat);
  }

  private async fetchEventCommits(user: string, pat: string): Promise<GitHubCommit[]> {
    const headers = headersFor(pat);
    const cutoff = Date.now() - POLL_WINDOW_MS;
    const pushes: any[] = [];
    for (let page = 1; page <= EVENT_PAGES; page++) {
      const res = await fetch(`https://api.github.com/users/${user}/events?per_page=100&page=${page}`, { headers });
      if (!res.ok) { logger.warn('GitHub events fetch failed', { user, page, status: res.status }); break; }
      const events: any[] = await res.json();
      pushes.push(...events.filter(e => e.type === 'PushEvent' && Date.parse(e.created_at) >= cutoff));
      if (events.length < 100 || Date.parse(events[events.length - 1]?.created_at) < cutoff) break;
    }
    const resolve = async (e: any): Promise<GitHubCommit[]> => {
      const repo: string = e.repo?.name ?? 'unknown';
      const { before, head } = e.payload ?? {};
      if (before && head && before !== ZERO_SHA) {
        try {
          const cmp = await fetch(`https://api.github.com/repos/${repo}/compare/${before}...${head}`, { headers });
          if (cmp.ok) {
            const body = await cmp.json();
            return (body.commits ?? [])
              .filter(isOperatorCommit)
              .map((c: any) => ({
                sha: c.sha ?? null, account: workspaceOf(repo), repo,
                message: String(c.commit?.message ?? '').split('\n')[0].slice(0, 120),
                at: c.commit?.author?.date ?? e.created_at,
              }))
              .filter((c: GitHubCommit) => Date.parse(c.at) >= cutoff);
          }
        } catch { /* fall through — count the push as one commit */ }
      }
      return [{ sha: head ?? null, account: workspaceOf(repo), repo, message: '(push)', at: e.created_at }];
    };
    const resolved: GitHubCommit[][] = [];
    const capped = pushes.slice(0, MAX_PUSHES);
    for (let i = 0; i < capped.length; i += COMPARE_BATCH) resolved.push(...await Promise.all(capped.slice(i, i + COMPARE_BATCH).map(resolve)));
    return resolved.flat();
  }

  async fetch(): Promise<GitHubCommit[]> {
    const polled = GITHUB_ACCOUNTS.filter(a => {
      if (process.env[a.secret]) return true;
      logger.warn('GitHub account skipped — PAT not bound', { user: a.user, secret: a.secret });
      return false;
    });
    const since = daysAgo(2);
    const answers = new Map<string, number[]>();
    const heard: Heard = (secret, status) => { answers.set(secret, [...(answers.get(secret) ?? []), status]); };
    const [perAccount, searched] = await Promise.all([
      Promise.all(polled.map(a => this.fetchAccountCommits(a.user, process.env[a.secret]!, status => heard(a.secret, status))
        .catch((err: any) => { logger.warn('GitHub account poll failed', { user: a.user, err: err?.message }); return []; }))),
      searchCommits(since, undefined, heard).catch((err: any) => { logger.warn('GitHub commit search failed', { err: err?.message }); return []; }),
    ]);
    // One 401 among good answers is GitHub's own hiccup. A dead key gets nothing else.
    this.refused = polled.filter(a => { const said = answers.get(a.secret) ?? []; return said.length > 0 && said.every(s => s === 401); }).map(a => a.user);
    const seen = new Set<string>();
    return [...searched, ...perAccount.flat()].filter(c => !c.sha || (seen.has(c.sha) ? false : (seen.add(c.sha), true)));
  }

  normalize(history: GitHubCommit[]): NormalizedReading[] {
    const today = localParts(new Date().toISOString()).date;
    const base = busyBaseline(history, today);
    const weekAgo = Date.now() - POLL_WINDOW_MS;
    const raw = history.filter(c => Date.parse(c.at) >= weekAgo);
    const commitsByRepo: Record<string, number> = {};
    const commitsByAccount: Record<string, number> = {};
    for (const c of raw) {
      commitsByRepo[c.repo] = (commitsByRepo[c.repo] ?? 0) + 1;
      commitsByAccount[c.account] = (commitsByAccount[c.account] ?? 0) + 1;
    }
    const newestFirst = [...raw].sort((a, b) => b.at.localeCompare(a.at));
    const fortnight = Date.now() - 14 * 86_400_000;
    const byDay = summarizeByDay(history.filter(c => Date.parse(c.at) >= fortnight));
    const daysSinceLastCommit = newestFirst.length
      ? Math.floor((Date.now() - Date.parse(newestFirst[0].at)) / 86400000)
      : null;

    return [{
      adapterId: this.id,
      timestamp: new Date(),
      value: raw.length,
      unit: 'commits',
      label: 'GitHub commits (7d)',
      metadata: {
        commitsByRepo,
        commitsByAccount,
        recentCommits: newestFirst.slice(0, 15).map(c => ({ repo: c.repo, message: c.message, timestamp: c.at, account: c.account })),
        daysSinceLastCommit,
        activeDays: new Set(raw.map(c => workDay(c.at))).size,
        byDay,
        lateNightDays7d: Object.entries(byDay).filter(([d, v]) => d >= localParts(new Date(weekAgo).toISOString()).date && v.lateNight).length,
        history: { ...base, since: Object.keys(base.dailyCounts)[0] ?? null },
        lateNightWindow: `${LATE_NIGHT.fromHour}:00–0${LATE_NIGHT.toHour - 1}:59, local time`,
        accounts: GITHUB_ACCOUNTS.filter(a => process.env[a.secret]).map(a => a.user),
      },
    }];
  }
}
