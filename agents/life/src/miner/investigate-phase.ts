import * as logger from 'firebase-functions/logger';
import { authoritativeSeries, investigate, type Investigation } from './investigate';
import { Budget, getBriefPipelineSettings, planInvestigations, spentToday } from './budget';
import { saveInvestigation, leadKey } from './record';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { groupLeadsByTheme, type Lead, type Theme } from './leads';
import type { RecentVisits } from './recent-visits';

export interface InvestigatePhase {
  capUsd: number; capIsDefault: boolean; spentBeforeUsd: number; spentUsd: number;

  investigated: string[];

  investigatedLeadIds: Record<string, string[]>;

  overCap: string[]; failed: { lead: string; error: string }[];
  findings: { leadId: string; finding: Record<string, unknown> | null; error: string | null; costUsd: number; stoppedBy: string | null }[];
}

type ThemeGroup = { theme: Theme; leads: Lead[]; strength: number };

function combinedLead(g: ThemeGroup, allLeads: Lead[]): Lead {
  const inGroup = new Set(g.leads.map(l => l.id));
  return {
    id: `theme:${g.theme}`,
    kind: g.leads[0].kind,
    priority: g.strength,
    metric: g.theme,
    signal: g.theme,
    investigate: true,
    summary: g.leads.map(l => l.summary).join(' | '),
    facts: {
      theme: g.theme,
      leads: g.leads.map(l => ({ id: l.id, kind: l.kind, metric: l.metric, signal: l.signal, investigate: l.investigate, summary: l.summary, facts: l.facts })),
      other_leads_this_morning: allLeads.filter(x => !inGroup.has(x.id)).map(x => x.summary),
    },
  };
}

export async function runInvestigations(date: string, leads: Lead[], opts: {
  deadlineMs: number; runMode?: 'eval' | 'production';

  rerun?: string[] | 'all';

  dayLoad?: string;

  recentVisits?: RecentVisits | null;
}): Promise<{ phase: InvestigatePhase; investigations: Investigation[] }> {
  const [settings, spentBefore, allSaved] = await Promise.all([getBriefPipelineSettings(), spentToday(date).catch(() => 0), savedInvestigations(date)]);
  const budget = new Budget(settings.investigatorDailyCapUsd, spentBefore);

  const groups = groupLeadsByTheme(leads).filter(g => g.theme !== 'other' && g.leads.some(l => l.investigate))
    .map(g => ({ ...g, strength: Math.max(...g.leads.filter(l => l.investigate).map(l => l.priority)) }))
    .sort((a, b) => b.strength - a.strength);
  const themeKey = (theme: Theme) => leadKey(`theme:${theme}`);
  const rerunsTheme = (g: ThemeGroup) => opts.rerun === 'all' || (Array.isArray(opts.rerun) && g.leads.some(l => opts.rerun!.includes(l.id)));

  const reusedGroups = groups.filter(g => !rerunsTheme(g) && allSaved[themeKey(g.theme)]?.finding);
  const toPlan = groups.filter(g => !reusedGroups.includes(g));
  const reused = reusedGroups.map(g => allSaved[themeKey(g.theme)] as Investigation);

  const { run, overCap } = planInvestigations(toPlan.map(g => ({ ...g, priority: g.strength })), budget.remainingUsd);
  const rows = run.length ? await authoritativeSeries(date) : [];

  const fresh = await Promise.all(run.map(async g => {
    const lead = combinedLead(g, leads);
    const inv = await investigate(lead, { date, runMode: opts.runMode, budget, deadlineMs: opts.deadlineMs, rows, dayLoad: opts.dayLoad, recentVisits: opts.recentVisits });
    await saveInvestigation(date, lead.id, inv).catch(e => logger.warn('investigation save failed', { theme: g.theme, err: e?.message }));
    return inv;
  }));
  const investigations = [...reused, ...fresh];

  const investigatedGroups = [...reusedGroups, ...run];
  const investigatedLeadIds: Record<string, string[]> = {};
  for (const g of investigatedGroups) investigatedLeadIds[g.theme] = g.leads.map(l => l.id);

  const phase: InvestigatePhase = {
    capUsd: settings.investigatorDailyCapUsd, capIsDefault: settings.isDefault, spentBeforeUsd: spentBefore, spentUsd: budget.spentUsd,
    investigated: investigatedGroups.map(g => g.theme), investigatedLeadIds, overCap: overCap.flatMap(g => g.leads.filter(l => l.investigate).map(l => l.id)),
    failed: investigations.filter(i => i.error || !i.finding).map(i => ({ lead: i.lead.id, error: i.error ?? 'finished without a finding' })),
    findings: investigations.map(i => ({ leadId: i.lead.id, finding: i.finding, error: i.error ?? null, costUsd: Math.round(i.costUsd * 1000) / 1000, stoppedBy: i.stoppedBy ?? null })),
  };
  logger.info('brief v3: investigations', { date, investigated: phase.investigated.length, overCap: phase.overCap.length, failed: phase.failed.length, spentUsd: phase.spentUsd.toFixed(3), capUsd: phase.capUsd });
  return { phase, investigations };
}

async function savedInvestigations(date: string): Promise<Record<string, Investigation>> {
  const snap = await db.collection(COL.morningBrief).doc(date).get().catch(() => null);
  return (snap?.get('v3.investigations.data') ?? {}) as Record<string, Investigation>;
}
