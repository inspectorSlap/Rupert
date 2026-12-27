import { settings } from '../profile/settings';
export type Severity = 'low' | 'medium' | 'high';
export interface AttentionItem {
  findingId: string;
  needleType: string;
  severity: Severity;
  confidence: number;
  subject?: string;
  senderEmail?: string;
  when?: string | null;
  evidence: string;
  category?: string;
  resolutionState: string;
  links?: { thread?: string; ticket?: string; event?: string };
  detectedAt: string;
}
export interface AttentionReport {
  computedAt: string;
  windowDate: string;
  lookaheadDays: number;
  upcomingMeetings: AttentionItem[];
  bigEmails: AttentionItem[];
  droppedBalls: AttentionItem[];
  error: string | null;
}

export const MAX_PER_KIND = 8;
const SEV: readonly string[] = ['low', 'medium', 'high'];
const str = (v: unknown, n: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
const RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

function item(x: any): AttentionItem | null {
  if (!x || typeof x !== 'object') return null;
  const findingId = str(x.findingId, 120), needleType = str(x.needleType, 40), evidence = str(x.evidence, 600), detectedAt = str(x.detectedAt, 40);
  if (!findingId || !needleType || !evidence || !detectedAt || !SEV.includes(x.severity) || typeof x.confidence !== 'number') return null;
  const links = x.links && typeof x.links === 'object'
    ? Object.fromEntries((['thread', 'ticket', 'event'] as const).map(k => [k, str(x.links[k], 500)]).filter(([, v]) => v)) : undefined;
  return {
    findingId, needleType, severity: x.severity, confidence: x.confidence, evidence, detectedAt,
    resolutionState: str(x.resolutionState, 30) ?? 'n/a',
    ...(str(x.subject, 200) ? { subject: str(x.subject, 200) } : {}),
    ...(str(x.senderEmail, 200) ? { senderEmail: str(x.senderEmail, 200) } : {}),
    ...(str(x.when, 40) ? { when: str(x.when, 40) } : {}),
    ...(str(x.category, 40) ? { category: str(x.category, 40) } : {}),
    ...(links && Object.keys(links).length ? { links } : {}),
  };
}
const items = (v: unknown): AttentionItem[] => (Array.isArray(v) ? v.map(item).filter((x): x is AttentionItem => !!x) : [])
  .sort((a, b) => (RANK[a.severity] ?? 3) - (RANK[b.severity] ?? 3) || b.confidence - a.confidence).slice(0, MAX_PER_KIND);

export function readAttention(raw: unknown): AttentionReport | null {
  const r = raw as any;
  if (!r || typeof r !== 'object') return null;
  const computedAt = str(r.computedAt, 40), windowDate = str(r.windowDate, 10);
  if (!computedAt || !windowDate || !/^\d{4}-\d{2}-\d{2}$/.test(windowDate)) return null;
  return {
    computedAt, windowDate, lookaheadDays: typeof r.lookaheadDays === 'number' ? r.lookaheadDays : 0,
    droppedBalls: items(r.droppedBalls), upcomingMeetings: items(r.upcomingMeetings), bigEmails: items(r.bigEmails),
    error: str(r.error, 300) ?? null,
  };
}

export function parseAttention(raw: unknown, date: string): AttentionReport | null {
  const r = readAttention(raw);
  return r && r.windowDate === date ? r : null;
}

export function etWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: allDay ? 'UTC' : settings.static.timezone });
  return allDay ? day : `${day} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: settings.static.timezone })}`;
}

const line = (i: AttentionItem): string => {
  const what = i.subject ? `"${i.subject}"` : '(no subject)';
  const from = i.senderEmail ? ` from ${i.senderEmail}` : '';
  const when = i.when ? ` (${etWhen(i.when)})` : '';
  const cat = i.category ? ` [${i.category}]` : '';
  const state = i.resolutionState && i.resolutionState !== 'n/a' ? ` · ${i.resolutionState}` : '';
  return `- [${i.severity}]${cat} ${what}${from}${when}: ${i.evidence}${state}`;
};

export function formatAttention(a: AttentionReport | null): string {
  const head = `PM'S ATTENTION FEED (PM's read of ${settings.possessivePronoun} work inbox and calendar)`;
  if (!a) return `${head}: NO DATA for today (PM sent none computed for today). Don't say nothing needs ${settings.objectPronoun}; say nothing of it.`;
  const asOf = `computed ${etWhen(a.computedAt)}, looking ${a.lookaheadDays} day(s) ahead`;
  const err = a.error ? `\nPM's sweep reported an error: ${a.error}. What follows may be partial.` : '';
  const sect = (title: string, xs: AttentionItem[]) => `${title}:\n${xs.map(line).join('\n') || '- none'}`;
  return `${head}, ${asOf}:${err}
${sect(`DROPPED BALLS (a commitment ${settings.subjectPronoun} made, or a request buried in a thread, with no follow-through yet)`, a.droppedBalls)}
${sect('IMPORTANT MEETINGS COMING UP', a.upcomingMeetings)}
${sect('BIG EMAILS', a.bigEmails)}`;
}

export function attentionGrounding(a: AttentionReport | null): string {
  if (!a) return 'no data for today';
  const one = (k: string, xs: AttentionItem[]) => `${k}: ${xs.map(i => `[${i.severity}] ${i.subject ?? '(no subject)'}${i.when ? ` @${i.when}` : ''}`).join('; ') || 'none'}`;
  return [`computed ${a.computedAt} for ${a.windowDate}`, one('dropped', a.droppedBalls), one('meetings', a.upcomingMeetings), one('emails', a.bigEmails), a.error ? `error: ${a.error}` : ''].filter(Boolean).join(' | ');
}
