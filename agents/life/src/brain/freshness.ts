import { settings } from '../profile/settings';
export type SubjectKind =
  | 'sleep'
  | 'hrv'
  | 'activity'
  | 'body'
  | 'weather'
  | 'space-weather'
  | 'schedule'
  | 'generic';

export interface BriefProvenance {
  subjectKind: SubjectKind;

  subjectDate?: string;

  sourceRef?: string;

  sourceStamp?: string;
}

export interface BriefItemLike {
  id: string;
  category: string;
  message: string;

  createdAt: string;
  provenance?: BriefProvenance;
}

export interface WorldState {
  nowIso: string;

  todayEt: string;

  latestSleepSessionDate?: string | null;
}

export type FreshnessVerdict = 'fresh' | 'stale' | 'superseded';

export interface ItemVerdict {
  id: string;
  verdict: FreshnessVerdict;

  reason: string;
  subjectKind: SubjectKind;
  ageMin: number;
}

export interface FreshnessReport {
  delivered: BriefItemLike[];
  dropped: ItemVerdict[];
  verdicts: ItemVerdict[];
}

const AGE_BUDGET_MIN: Record<SubjectKind, number> = {
  sleep:           18 * 60,
  hrv:             18 * 60,
  activity:        12 * 60,
  body:             7 * 1440,
  weather:          4 * 60,
  'space-weather':  4 * 60,
  schedule:        12 * 60,
  generic:          8 * 60,
};

const LEGACY_MAX_AGE_MIN = 8 * 60;

const CATEGORY_KIND: Record<string, SubjectKind> = {
  sleep:              'sleep',
  hrv:                'hrv',
  activity:           'activity',
  steps:              'activity',
  body:               'body',
  body_composition:   'body',
  weather:            'weather',
  'space weather':    'space-weather',
  space_weather:      'space-weather',
  environment:        'space-weather',
  'air quality':      'weather',
  schedule:           'schedule',
  'day ahead':        'schedule',
};

export function inferSubjectKind(category: string): SubjectKind {
  return CATEGORY_KIND[String(category ?? '').trim().toLowerCase()] ?? 'generic';
}

export function deriveProvenance(
  category: string,
  ctx: { sleep?: any | null; nowIso: string },
  kindOverride?: SubjectKind,
): BriefProvenance {
  const subjectKind = kindOverride ?? inferSubjectKind(category);
  const todayEt     = etDate(ctx.nowIso);

  if (subjectKind === 'sleep') {
    const s = ctx.sleep;
    const subjectDate = s?.sessionDate ?? s?.id ?? (s?.endTime ? etDate(String(s.endTime)) : undefined);
    return {
      subjectKind,
      ...(subjectDate ? { subjectDate: String(subjectDate), sourceRef: `signal:sleep/${subjectDate}` } : {}),
      ...(s?.endTime  ? { sourceStamp: String(s.endTime) } : {}),
    };
  }

  if (subjectKind === 'hrv' || subjectKind === 'activity' || subjectKind === 'schedule') {
    return { subjectKind, subjectDate: todayEt };
  }

  return { subjectKind };
}

export function etDate(iso: string): string {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: settings.static.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => p.find(x => x.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function ageMinutes(iso: string, nowIso: string): number {
  return Math.round((new Date(nowIso).getTime() - new Date(iso).getTime()) / 60000);
}

export function checkItem(item: BriefItemLike, world: WorldState): ItemVerdict {
  const kind   = item.provenance?.subjectKind ?? inferSubjectKind(item.category);
  const age    = ageMinutes(item.createdAt, world.nowIso);
  const has    = item.provenance != null;
  const v = (verdict: FreshnessVerdict, reason: string): ItemVerdict =>
    ({ id: item.id, verdict, reason, subjectKind: kind, ageMin: age });

  if (age < 0) return v('fresh', 'composed after the delivery instant');

  if (kind === 'sleep') {
    const subject = item.provenance?.subjectDate;
    const latest  = world.latestSleepSessionDate ?? null;
    if (subject && latest) {
      return subject === latest
        ? v('fresh', `about the latest sleep session (${latest})`)
        : v('stale', `about sleep session ${subject}; latest ended session is ${latest}`);
    }
    if (subject && !latest) {
      return v('stale', `about sleep session ${subject} but no session is on record`);
    }
  }

  if ((kind === 'hrv' || kind === 'activity' || kind === 'schedule') && item.provenance?.subjectDate) {
    return item.provenance.subjectDate === world.todayEt
      ? v('fresh', `about today (${world.todayEt})`)
      : v('stale', `about ${item.provenance.subjectDate}; today is ${world.todayEt}`);
  }

  if (item.provenance?.sourceStamp) {
    const obsAge = ageMinutes(item.provenance.sourceStamp, world.nowIso);
    const budget = AGE_BUDGET_MIN[kind];
    return obsAge <= budget
      ? v('fresh', `reading is ${obsAge}min old (budget ${budget}min)`)
      : v('stale', `reading is ${obsAge}min old, over the ${budget}min budget for ${kind}`);
  }

  const budget = Math.min(AGE_BUDGET_MIN[kind], LEGACY_MAX_AGE_MIN);
  const why    = has ? ', subject unresolved' : ', legacy no-provenance';
  return age <= budget
    ? v('fresh', `${age}min old (budget ${budget}min${why})`)
    : v('stale', `${age}min old, over the ${budget}min budget for ${kind}${why}`);
}

export function evaluateBriefFreshness(items: BriefItemLike[], world: WorldState): FreshnessReport {
  const verdicts = items.map(i => checkItem(i, world));
  const byId = new Map(verdicts.map(v => [v.id, v]));

  const survivors = items
    .filter(i => byId.get(i.id)!.verdict === 'fresh')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const seen = new Set<string>();
  const delivered: BriefItemLike[] = [];
  for (const item of survivors) {
    const v = byId.get(item.id)!;
    if (v.subjectKind === 'generic') { delivered.push(item); continue; }
    const key = `${v.subjectKind}::${item.provenance?.subjectDate ?? etDate(item.createdAt)}`;
    if (seen.has(key)) {
      v.verdict = 'superseded';
      v.reason  = `a newer ${v.subjectKind} line for the same subject is in this digest`;
      continue;
    }
    seen.add(key);
    delivered.push(item);
  }

  delivered.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  return {
    delivered,
    dropped: verdicts.filter(v => v.verdict !== 'fresh'),
    verdicts,
  };
}
