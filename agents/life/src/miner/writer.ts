import { settings } from '../profile/settings';
import { capital, he, him, his } from '../profile/pronouns';
import { attentionGrounding, formatAttention, parseAttention } from './pm-attention';
import { randomUUID } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { lensCall } from '../platform/lens-call';

import { formatProfile } from '../profile/operator';
import { MINER_MODEL } from './miner';

export const WRITER_INTENT = 'life-morning-brief-v3';
import { costUsd } from './budget';
import { addDays, weekdayLabel, type Gathered } from './gather';
import { formatChildDay, formatHouseholdNotes } from '../household/brief-block';
import { themeOf, type Lead } from './leads';
import type { Investigation } from './investigate';
import { FAMILY_IDENTITY } from '../otto/person-title';
import { readDayLoad, formatDayLoad } from './day-load';
import { formatRecentVisits, type RecentVisits } from './recent-visits';
import { strictTool } from '../platform/strict-tools';
import { alwaysSkills, withSkills } from '../skills/always';

export const WRITER_VERSION = 'brief-v3-writer-v4';
export const MAX_QUESTIONS = 1;

export interface CardQuestion { id: string; text: string; why: string; leadId: string | null; answeredAt?: string | null }
export interface Card { openingLine: string; body: string; questions: CardQuestion[]; partial: string[]; failures: string[]; source: 'writer' | 'fallback' }

export const WRITE_TOOL: Anthropic.Tool = strictTool({
  name: 'write_card', description: `${settings.operatorName}'s morning card.`,
  input_schema: { type: 'object', properties: {
    opening_line: { type: 'string', description: 'The headline: the single most important thing about today, in one sentence. It is also the push notification text.' },
    body_markdown: { type: 'string', description: 'The card in markdown: Your day, Your body, Worth knowing (omitted when empty), ordered by severity. Do not repeat the headline.' },
    questions: { type: 'array', description: `Usually empty. At most ${MAX_QUESTIONS}: only when ${settings.operatorName}'s answer would change what ${settings.subjectPronoun} should do today and ${settings.possessivePronoun} data can't settle it.`,
      items: { type: 'object', properties: {
        text: { type: 'string', description: 'the question, short, in plain words' },
        why: { type: 'string', description: `what ${settings.possessivePronoun} answer lets Rupert work out` },
        lead_id: { type: ['string', 'null'] as any, description: 'the lead it came from, if any' } }, required: ['text', 'why', 'lead_id'] } } },
    required: ['opening_line', 'body_markdown', 'questions'] },
});

export interface WriterInput {
  gathered: Gathered;
  leads: Lead[];
  investigations: Investigation[];
  overCap: Lead[];
  partial: string[];
  failures: string[];
  recentVisits?: RecentVisits | null;
}

const trim = (x: unknown, n = 1500) => { const s = JSON.stringify(x ?? null); return s.length > n ? s.slice(0, n) + '…' : s; };

const dayLoadSection = (g: Gathered) => formatDayLoad(readDayLoad(g.date, g.workload?.workDay, g.work, g.calendar?.today ?? []), g.yesterdayLabel);

export const childSection = (g: Gathered): string => {
  const h = g.household;
  if (!h) return `${settings.childName.toUpperCase()}'S DAY: not available (${settings.childPossessive} kiosk could not be read).`;
  if (h.ottoInUse === false) return formatHouseholdNotes(h.notes).join('\n');
  return formatChildDay(g.dateLabel ?? g.date, weekdayLabel(addDays(g.date, 1)), h.today, h.tomorrow, h.past, h.notes)
    + (h.pastShown ? '' : `\n(${settings.childPossessive[0].toUpperCase()+settings.childPossessive.slice(1)} past classes are not shown: the brief sees no location.)`);
};

const datedLabel = (l: Lead) => (typeof l.facts?.dateLabel === 'string' ? ` [${l.facts.dateLabel}]` : '');

export function writerSystem(w: WriterInput): string {
  const g = w.gathered;
  const stated = w.leads.filter(l => !l.investigate && l.kind !== 'data-gap');
  const findings = w.investigations.filter(i => i.finding);
  const failedInv = w.investigations.filter(i => !i.finding);
  const analysis = g.analysis.flatMap(a => a.findings.filter(f => f.strength !== 'weak').map(f => `- ${a.scriptId}: [${f.strength}] ${f.text}`));
  const recentEvents = g.lifeEvents.filter(e => !e.end || e.end >= g.date.slice(0, 8) + '01')
    .map(e => `- ${e.start}${e.end ? ` → ${e.end}` : ' → ongoing'} [${e.kind}] ${e.label}`);
  return `You are Rupert, ${settings.operatorName}'s personal assistant, writing ${settings.possessivePronoun} morning card for ${g.dateLabel ?? g.date}. ${settings.morningContext}

ORDER BY SEVERITY — the hierarchy is not fixed. What matters most to ${settings.objectPronoun} today goes first: an ice storm during pickup leads the card; a resting HR of 90 leads the card; on an ordinary morning ${settings.possessivePronoun} day leads. Never bury ${settings.possessivePronoun} day under health detail.

THE CARD
- opening_line (the headline, also the push): the single most important thing about today, specific to today. Never a generic status like "Recovered" or "recovery looks solid" — ${he('is')} almost always recovered (HRV around 100 is ${settings.possessivePronoun} normal), so "recovered" says nothing unless you name what ${he('is')} recovering from.
- YOUR DAY: every event in ${settings.possessivePronoun} calendar today, by name, with the weather for when it happens (${settings.childName}'s too, and pickup) — the work-meeting counts in TODAY'S SHAPE are anonymous and never stand in for an event — and tomorrow-morning items ${settings.subjectPronoun} should know tonight. ${capital(his)} personal calendar is CONTEXT, not only ${settings.possessivePronoun} own appointments: some events ${he('attends')} (pickup, ${settings.childName}'s game); others are someone else's, and what they imply for ${settings.objectPronoun} is the point — "${settings.householdEventExample}" means ${he("'s")} home with ${settings.childName} 2 to 4, so say that, not just the title. Say an implication as likely when the calendar only implies it. The same event on two calendars is one event: list it once, and don't mention the duplicate — keep whose it is: if either copy is ${settings.childName}'s ("${settings.childName}: …"), it's ${settings.childName}'s event ("${settings.childName}'s Trunk or Treat"). Read TODAY'S SHAPE: a long unbroken block of meetings compounds, and one that runs into a personal commitment (pickup) is worth saying plainly. The day's weather in one line unless it's actionable.
- ${settings.childName.toUpperCase()}'S DAY is ${settings.childPossessive} kiosk, whatever ${settings.operatorName}'s own calendar says. Read who takes ${settings.childObject} from where ${settings.operatorName} was during ${settings.childPossessive} past classes and from what ${settings.operatorName} told you about ${settings.possessivePronoun} household (that wins over the pattern): when ${settings.operatorName} is usually somewhere during one of ${settings.childName}'s classes, say today likely means the same, as likely ("${settings.childName}'s ${settings.classExample}"). A cancelled, moved or retimed item is worth saying plainly. An item as usual earns a line only when it shapes ${settings.possessivePronoun} day.
- YOUR BODY: 2 to 4 sentences — what ${settings.possessivePronoun} body did with yesterday. YESTERDAY'S LOAD is a cause to use: a very heavy day of calls and client comms explains a dip better than any single metric. Anything inside ${settings.possessivePronoun} normal range gets a clause ("HRV in your usual range"), not a paragraph; go further only where something is off, and then explain it. When nothing is off, the whole section is two sentences — and an investigator finding that a reading is noise or inside ${settings.possessivePronoun} normal range is exactly that: a clause, never the explanation of why it isn't a problem. At most three numbers. Never open with a status ("you're well recovered", "recovery looks solid") — say what ${settings.possessivePronoun} body did and why. Never skip this section.
- WORTH KNOWING: 0 to 3 short bullets — other real findings, alerts, plan usage, and one line if the read is partial or something failed (PARTIAL / FAILURES), with its reason. Leave it out when there's nothing.
Default order: the headline, YOUR DAY, YOUR BODY, WORTH KNOWING — unless severity says otherwise. Aim for 150–250 words in the body.

HOW BUSY ${he('was').toUpperCase()}, AND WILL BE
- Effort is the SUM of the kinds of work in YESTERDAY'S LOAD — meetings, client comms that needed ${settings.objectPronoun}, client requests that became tickets, code. A lot of one kind is still a full day; the kinds are not "disagreeing". Never call a day light, easy or quiet from one kind, and never from commits (unpushed local work is invisible — never say when ${settings.subjectPronoun} stopped working).
- Today: describe it only by its shape (long unbroken blocks, the pickup squeeze). Never call today light, open, easy or quiet.
- Yesterday's overall level (the "Carried from yesterday" line under TODAY'S SHAPE, summed across the kinds of work) is the context for today: say it in one clause.
- Speak at ${settings.possessivePronoun} level of abstraction: "back-to-back calls 8 to 1", "client comms at twice your usual, until 9 PM". No client names, no ticket titles.
- Where it says NO DATA or CAN'T TELL, don't guess — say in a clause that you couldn't see it.

WHAT AT WORK NEEDS ${him.toUpperCase()} (PM'S ATTENTION FEED)
- A DROPPED BALL is the thing most worth ${settings.possessivePronoun} morning: a commitment ${settings.subjectPronoun} made, or a request buried in a thread, that nothing has followed through on yet. One that is high, or due today, goes in YOUR DAY or leads WORTH KNOWING; name it by its subject and who it's for, since ${settings.subjectPronoun} can't act on it otherwise. This is the one exception to "no client names". One already ticketed, forwarded or being replied to is handled: leave it out.
- IMPORTANT MEETINGS coming up today belong in YOUR DAY with why they matter; later this week, one line at most.
- BIG EMAILS: only one that needs ${settings.objectPronoun} today, in a clause.
- Where it says NO DATA, say nothing of it: never "nothing at work needs you".

RULES
- Reach a conclusion. State each finding as your best read and how sure you are. Don't hand a conclusion back to ${settings.objectPronoun} as a question, and don't say "keep an eye on" something without saying what would change your read.
- Don't recite metrics: no per-night HRV lists, no restating averages ${settings.subjectPronoun} saw, no forecasts of how a rolling average will move. HRV is READ as the last three nights against ${settings.possessivePronoun} 7- and 30-day averages; you report only what that reading means.
- Use only what's given here. No filler, no generic wellness advice.
- QUESTIONS: usually none. At most ${MAX_QUESTIONS}, and only when ${settings.possessivePronoun} answer would change what ${settings.subjectPronoun} should do TODAY and nothing in ${settings.possessivePronoun} data can settle it (an investigator's ${settings.operatorQuestionKey}). Never about how ${he('feels')}, never about anything in LIFE EVENTS, never anything under QUESTIONS ALREADY ASKED or a rewording of it — where ${settings.subjectPronoun} answered, ${settings.possessivePronoun} answer is a fact.
${READER_IDENTITY}
Call write_card once.

${settings.possessivePronoun.toUpperCase()} PROFILE:
${g.profile ? formatProfile(g.profile) : '(profile unavailable)'}

LIFE EVENTS ${he("'s", "'ve").toUpperCase()} TOLD YOU ABOUT (recent and ongoing):
${recentEvents.join('\n') || '- none'}

THIS MORNING (${settings.possessivePronoun} signals' authoritative outputs):
- sleep: ${trim(g.sleep, 800)}
- HRV: ${trim(g.hrv, 400)}
- heart: ${trim(g.heart, 200)} · recovery: ${trim(g.recovery, 200)}
- steps: ${trim(g.steps, 300)} · body: ${trim(g.body, 300)}
- weather: ${trim(g.weather, 2500)}
- calendar: ${trim(g.calendar, 1200)}
- yesterday's work (commits PUSHED to GitHub, ${settings.accountScope} — local commits ${he("hasn't")} pushed are invisible, so never say when ${settings.subjectPronoun} stopped working, or that a day was light, from this alone): ${trim(g.work, 800)}
- location yesterday: ${trim(g.location?.yesterdayStops ?? null, 800)}

${formatRecentVisits(w.recentVisits)}

${childSection(g)}

${dayLoadSection(g)}

${formatAttention(parseAttention(g.workload?.attention, g.date))}

INVESTIGATOR FINDINGS:
${findings.map((i, n) => `### ${n + 1}. [theme: ${i.theme}] [${i.lead.kind}] ${i.lead.summary}${datedLabel(i.lead)} (lead ${i.lead.id})\n${JSON.stringify(i.finding, null, 1)}`).join('\n\n') || '(none this morning)'}

STATED DIRECTLY (no investigation):
${stated.map(l => `- [${l.kind}] ${l.summary}${datedLabel(l)}`).join('\n') || '- none'}

NOT INVESTIGATED TODAY (over the daily spend cap — context only, say so if you mention one):
${w.overCap.map(l => `- [theme: ${themeOf(l)}] [${l.kind}] ${l.summary}`).join('\n') || '- none'}

QUESTIONS ALREADY ASKED (the last 7 cards — never ask again):
${(g.recentQuestions ?? []).map(q => `- ${q.date}: ${q.text} → ${q.answer ? `${settings.subjectPronoun} answered: "${q.answer.slice(0, 300)}"` : 'not answered'}`).join('\n') || '- none'}

OVERNIGHT — insights held for this brief (they were not pushed when they happened; state each that still matters):
${g.overnight.items.map(i => `- [${i.category}] ${i.message}`).join('\n') || '- none'}

ANALYSIS LIBRARY (moderate/strong findings only):
${analysis.join('\n') || '- none'}

PARTIAL (the read can't rely on these — one short line in the card):
${w.partial.map(p => `- ${p}`).join('\n') || '- nothing missing'}

FAILURES (say each briefly, with its reason):
${[...w.failures, ...failedInv.map(i => `the investigation of "${i.lead.summary}" failed: ${i.error ?? 'no finding'}`)].map(f => `- ${f}`).join('\n') || '- none'}`;
}

const SEVERE_KINDS = new Set(['threshold', 'record', 'geomagnetic', 'outlook']);
export const cap = (x: string, n: number) => (x.length > n ? x.slice(0, n) + '…' : x) || 'none';

export function judgeGrounding(w: WriterInput): Record<string, string> {
  const g = w.gathered;
  const ev = (e: { when: string; title: string }) => `${e.when}: ${e.title}`;
  return {
    'grounding.day_load': cap(dayLoadSection(g), 2500),
    'grounding.pm_attention': cap(attentionGrounding(parseAttention(g.workload?.attention, g.date)), 2500),
    [settings.childGrounding]: cap(childSection(g), 3000),
    'grounding.agenda': cap([...(g.calendar?.today ?? []).map(e => `today ${ev(e)}`), ...(g.calendar?.tomorrow ?? []).map(e => `tomorrow ${ev(e)}`)].join(' | '), 1500),
    'grounding.weather': cap(w.leads.filter(l => l.kind === 'weather' || l.kind === 'outlook').map(l => l.summary).join(' | '), 1000),
    'grounding.severity': cap(w.leads.filter(l => SEVERE_KINDS.has(l.kind)).map(l => `[${l.kind}] ${l.summary}`).join(' | '), 1500),
    'grounding.lead_summaries': cap(w.leads.map(l => `[${l.kind}${l.investigate ? ', investigated' : ''}] ${l.summary}`).join(' | '), 3000),
    'grounding.questions_asked': cap((g.recentQuestions ?? []).map(q => `${q.date}: ${q.text} → ${q.answer ? `answered: ${q.answer.slice(0, 200)}` : 'not answered'}`).join(' | '), 2500),
    'grounding.life_events': cap(g.lifeEvents.filter(e => !e.end || e.end >= g.date.slice(0, 8) + '01').map(e => `${e.start}${e.end ? `→${e.end}` : '→ongoing'} [${e.kind}] ${e.label}`).join(' | '), 1500),
    'grounding.lead_facts': cap(w.leads.map(l => `[${l.id}, theme ${themeOf(l)}] ${flatFacts(l.facts)}`).join(' | '), 6000),
    'grounding.findings': cap(w.investigations.filter(i => i.finding).map(i => `[${i.lead.id}, theme ${i.theme}] ${JSON.stringify(i.finding)}`).join(' | '), 8000),
  };
}

export function flatFacts(o: unknown, prefix = ''): string {
  if (o == null || typeof o !== 'object') return o == null ? '' : `${prefix}=${String(o)}`;
  if (Array.isArray(o)) return o.length ? `${prefix}=${JSON.stringify(o).slice(0, 200)}` : '';
  return Object.entries(o as Record<string, unknown>)
    .map(([k, v]) => flatFacts(v, prefix ? `${prefix}.${k}` : k)).filter(Boolean).join(', ');
}

const READER_IDENTITY = `IDENTITY: you are Rupert; the reader is ${settings.operatorName}. Address ${settings.objectPronoun} as "${settings.operatorName}" or use no name. Never call the reader "Rupert".\n${FAMILY_IDENTITY}`;

export function fallbackCard(w: WriterInput, reason: string): Card {
  const lines = [...w.leads.filter(l => l.kind !== 'data-gap').map(l => `- ${l.summary}`), ...w.gathered.overnight.items.map(i => `- ${i.message}`)];
  const body = [`_Rupert couldn't write today's brief (${reason}). Here is what his checks found:_`, '', ...(lines.length ? lines : ['- nothing flagged']),
    ...(w.partial.length ? ['', `**Partial read:** ${w.partial.join('; ')}`] : []),
    ...(w.failures.length ? ['', `**Also failed:** ${w.failures.join('; ')}`] : [])].join('\n');
  return { openingLine: `Today's brief couldn't be written — ${reason}`, body, questions: [], partial: w.partial, failures: [...w.failures, `writer: ${reason}`], source: 'fallback' };
}

export async function writeCard(w: WriterInput, opts: { runMode?: 'eval' | 'production'; timeoutMs?: number } = {}): Promise<{ card: Card; costUsd: number; correlationId: string | null }> {
  const date = w.gathered.date;
  const corr = `brief-v3-writer-${date}-${randomUUID().slice(0, 8)}`;
  let cost = 0;
  const system = withSkills(writerSystem(w), await alwaysSkills());
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await lensCall('life.morning-brief-v3', { intent: WRITER_INTENT, system, user: `Write ${settings.operatorName}'s morning card for ${date}.`, tools: [WRITE_TOOL],
      toolChoice: { type: 'tool', name: 'write_card' }, model: MINER_MODEL, maxTokens: 8000, timeoutMs: opts.timeoutMs ?? 150_000,
      correlationId: attempt ? `${corr}-r1` : corr, runMode: opts.runMode ?? 'eval', billingIntent: 'personal-research',
      substrate: { 'cohort.miner_version': WRITER_VERSION, 'cohort.brief_version': 'v3', 'grounding.as_of': date,
        'grounding.leads': w.leads.map(l => l.id).join(','), 'grounding.partial': w.partial.join(' | ') || 'none', 'grounding.failures': w.failures.join(' | ') || 'none',
        ...judgeGrounding(w), 'grounding.recent_visits': cap(formatRecentVisits(w.recentVisits), 1500), 'swarm.trigger_kind': 'event' } })
      .catch((e: any) => ({ ok: false, lensError: String(e?.message ?? e), content: [], usage: {} } as any));
    cost += costUsd(res.usage ?? {});
    const tu = ((res.content ?? []) as any[]).find(b => b?.type === 'tool_use' && b?.name === 'write_card');
    const i = tu?.input;
    if (res.ok && i?.opening_line && i?.body_markdown) {
      const questions: CardQuestion[] = (Array.isArray(i.questions) ? i.questions : []).slice(0, MAX_QUESTIONS)
        .filter((q: any) => q?.text).map((q: any, n: number) => ({ id: `q${n + 1}`, text: String(q.text), why: String(q.why ?? ''), leadId: q.lead_id ?? null, answeredAt: null }));
      return { card: { openingLine: String(i.opening_line), body: String(i.body_markdown), questions, partial: w.partial, failures: w.failures, source: 'writer' }, costUsd: cost, correlationId: res.correlationId ?? corr };
    }
    if (attempt === 1) return { card: fallbackCard(w, res.ok ? 'the writer returned no card' : String(res.lensError ?? 'the writer call failed').slice(0, 200)), costUsd: cost, correlationId: res.correlationId ?? null };
  }
  return { card: fallbackCard(w, 'the writer did not run'), costUsd: cost, correlationId: null };
}
