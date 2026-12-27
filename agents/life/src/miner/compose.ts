import { settings } from '../profile/settings';
import { capital, he, him, his } from '../profile/pronouns';
import { randomUUID } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { lensCall } from '../platform/lens-call';
import { SignalReader } from '../signals/reader';
import { getOperatorProfile, formatProfile } from '../profile/operator';
import { findLeads, loadSeries, type Lead } from './leads';
import { gather } from './gather';
import { investigate, type Investigation } from './investigate';
import { MINER_INTENT, MINER_MODEL, MINER_SURFACE } from './miner';
import { localDate } from '../utils/date';
import { strictTool } from '../platform/strict-tools';

export const WRITER_VERSION = 'miner-writer-v1';

const SELF_EVIDENT = (l: Lead) => !l.investigate;

export const WRITE_TOOL: Anthropic.Tool = strictTool({
  name: 'write_read', description: `${settings.operatorName}'s morning read.`,
  input_schema: { type: 'object', properties: {
    headline: { type: 'string', description: `one sentence: the most useful thing about ${his} day` },
    sections: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'] },
      description: 'short sections, most important first: what is going on and why it matters, then what it means for today' },
    [settings.readQuestionKey]: { type: ['object', 'null'] as any, description: `ONE question only if an investigation genuinely needs something only ${settings.operatorName} knows; null otherwise`,
      properties: { question: { type: 'string' }, why: { type: 'string', description: `what ${his} answer will let Rupert work out` }, lead_id: { type: 'string' } } } },
    required: ['headline', 'sections', settings.readQuestionKey] },
});

export function writerSystem(ctx: { date: string; profile: string; selfEvident: Lead[]; findings: { lead: Lead; finding: Record<string, unknown> | null }[]; calendar: unknown; weather: unknown }): string {
  return `You are Rupert, ${settings.operatorName}'s personal assistant, writing ${his} morning read for ${ctx.date}. ${capital(he('reads'))} it around ${settings.readTime}, right after checking ${his} ring app.

What ${he('wants')}: to understand ${his} day — what is going on with ${him}, why, and what it means for today — including things ${he()} could never see by looking at one app. Your investigators have already dug into each lead; build the read from their FINDINGS. Lead with what matters most to ${him.toUpperCase()} (${his} profile below decides that), connect findings that share a story, and keep each point grounded in the evidence they found. Every number ${he()} saw this morning is fair game as evidence.

If a finding has an open question only ${settings.operatorName} can answer and ${his} answer would change the analysis, end with exactly ONE question for ${him} (the most valuable one). ${capital(he())} will answer it in chat, and that answer goes back to the investigator. Otherwise ${settings.readQuestionKey} is null.

Plain language, short sections, no filler. Call write_read once.

${his.toUpperCase()} PROFILE:
${ctx.profile}

STATED DIRECTLY (no investigation needed):
${ctx.selfEvident.map(l => `- ${l.summary} ${JSON.stringify(l.facts.values ?? {}).slice(0, 600)}`).join('\n') || '- none'}

TODAY'S CALENDAR: ${JSON.stringify(ctx.calendar ?? 'no data')}
YESTERDAY'S WEATHER: ${JSON.stringify(ctx.weather ?? 'no data')}

INVESTIGATOR FINDINGS:
${ctx.findings.map((f, i) => `### ${i + 1}. LEAD [${f.lead.kind}] ${f.lead.summary} (id ${f.lead.id})\n${f.finding ? JSON.stringify(f.finding, null, 1) : '(investigation failed — mention only if essential)'}`).join('\n\n') || '(no leads this morning — a normal day is a valid read)'}`;
}

export interface MorningRun {
  date: string; leads: Lead[]; investigations: Investigation[]; read: Record<string, unknown> | null;
  usage: { input_tokens: number; output_tokens: number; calls: number }; durationMs: number; error?: string;
}

export async function runMorning(opts: { date: string; maxInvestigations?: number; runMode?: 'eval' | 'production' }): Promise<MorningRun> {
  const started = Date.now();
  const [g, m] = await Promise.all([gather(opts.date), loadSeries(opts.date)]);
  const leads = findLeads(g, m, { rulesCurrent: opts.date === localDate(Date.now()) });
  const selfEvident = leads.filter(SELF_EVIDENT);
  const toInvestigate = leads.filter(l => !SELF_EVIDENT(l)).slice(0, opts.maxInvestigations ?? 3);
  const others = (l: Lead) => leads.filter(x => x.id !== l.id).map(x => x.summary);
  const investigations = await Promise.all(toInvestigate.map(l => investigate({ ...l, facts: { ...l.facts, other_leads_this_morning: others(l) } }, { date: opts.date, runMode: opts.runMode })));

  const yday = new Date(`${opts.date}T12:00:00Z`); yday.setUTCDate(yday.getUTCDate() - 1); const y = yday.toISOString().slice(0, 10);
  const [profile, cal, weather] = await Promise.all([getOperatorProfile(), SignalReader.daily('calendar', { from: opts.date, to: opts.date }), SignalReader.daily('weather', { from: y, to: y })]);
  const system = writerSystem({ date: opts.date, profile: formatProfile(profile), selfEvident,
    findings: investigations.map(i => ({ lead: i.lead, finding: i.finding })), calendar: cal[0]?.value ?? null, weather: weather[0]?.value ?? null });
  const run: MorningRun = { date: opts.date, leads, investigations, read: null, usage: { input_tokens: 0, output_tokens: 0, calls: 0 }, durationMs: 0 };
  for (const i of investigations) { run.usage.input_tokens += i.usage.input_tokens; run.usage.output_tokens += i.usage.output_tokens; run.usage.calls += i.usage.calls; }
  try {
    const res = await lensCall(MINER_SURFACE, { intent: MINER_INTENT, system, user: `Write ${settings.operatorName}'s morning read for ${opts.date}.`, tools: [WRITE_TOOL],
      toolChoice: { type: 'tool', name: 'write_read' }, model: MINER_MODEL, maxTokens: 8000, timeoutMs: 180_000,
      correlationId: `writer-${opts.date}-${randomUUID().slice(0, 8)}`, runMode: opts.runMode ?? 'eval', billingIntent: 'personal-research',
      substrate: { 'cohort.miner_version': WRITER_VERSION, 'grounding.as_of': opts.date, 'grounding.leads': leads.map(l => l.id).join(','), 'swarm.trigger_kind': 'event' } });
    run.usage.calls++; run.usage.input_tokens += res.usage?.input_tokens ?? 0; run.usage.output_tokens += res.usage?.output_tokens ?? 0;
    const tu = (res.content as any[]).find(b => b?.type === 'tool_use' && b?.name === 'write_read');
    run.read = tu?.input ?? null;
    if (!run.read) run.error = 'writer returned no write_read';
  } catch (e: any) { run.error = String(e?.message ?? e).slice(0, 400); }
  run.durationMs = Date.now() - started;
  return run;
}
