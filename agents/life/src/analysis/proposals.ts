import { settings } from '../profile/settings';
import { he } from '../profile/pronouns';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { currentRunMode, ulid } from '../swarm/ids';
import { proposalWording } from './wording';

export interface AnalysisProposal { by: 'rupert' | 'weekly-summary' | 'monthly-summary'; question: string; why: string; inputs: string[]; schedule: 'wake' | 'weekly' | 'manual'; sketch?: string }

interface Words { text: string; at: string; turnId: string }

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const titleOf = (title: unknown, question: string): string => {
  const t = str(title, 120);
  if (t) return t;
  const first = question.split(/(?<=[.!?])\s|\n/)[0] ?? question;
  return first.length > 120 ? `${first.slice(0, 119)}…` : first;
};

export function proposalWords(bugId: string, p: AnalysisProposal, at: string): Words {
  const by = p.by === 'rupert' ? 'Rupert' : `Rupert's ${p.by.replace('-', ' ')}`;
  return { text: `An analysis ${by} proposed, which ${settings.operatorName} approved with Get started:\n${p.question}\n\nWhy: ${p.why}\nIt reads: ${p.inputs.join(', ') || '(not named)'}\nIt runs: ${p.schedule === 'wake' ? 'before each morning brief' : p.schedule === 'weekly' ? 'weekly' : `when ${settings.operatorName} runs it`}${p.sketch ? `\n\nRupert's sketch (a starting point, not the code to ship):\n${p.sketch}` : ''}`,
    at, turnId: `analysis-${bugId}` };
}

export const ANALYSIS_TOPIC = 'analysis-library';

export const ANALYSIS_CONSTRAINTS = [
  'It reads only signal outputs, through analysis/inputs.ts; never a raw collection or Firestore directly.',
  'It is a reviewed script in functions/src/analysis/library/, with tests; nothing is registered in the sandbox from chat.',
];
const SCHEDULES = ['wake', 'weekly', 'manual'];
const BY = ['rupert', 'weekly-summary', 'monthly-summary'];

export function proposalFromInput(x: any, by: AnalysisProposal['by']): { proposal: AnalysisProposal; title: string } | { error: string } {
  const question = str(x?.question, 600), why = str(x?.why, 2000);
  if (!question) return { error: `question is required: what the analysis answers about ${settings.operatorName}` };
  if (!why) return { error: `why is required: what it would tell the brief or ${settings.operatorName}, and why the library cannot already` };
  if (!BY.includes(by)) return { error: `unknown proposer ${by}` };
  const inputs = (Array.isArray(x?.inputs) ? x.inputs : String(x?.inputs ?? '').split(',')).map((s: unknown) => str(s, 60)).filter(Boolean).slice(0, 12);
  const schedule = SCHEDULES.includes(x?.schedule) ? x.schedule : 'manual';
  const sketch = str(x?.sketch, 8000) || undefined;
  return { proposal: { by, question, why, inputs, schedule, ...(sketch ? { sketch } : {}) }, title: titleOf(x?.title, question) };
}

export async function queueAnalysis(x: unknown, by: AnalysisProposal['by'], deps: { runMode?: 'production' | 'eval'; now?: () => Date } = {}): Promise<{ ok: boolean; message: string; bugId?: string }> {
  const r = proposalFromInput(x, by);
  if ('error' in r) return { ok: false, message: r.error };
  const { proposal, title } = r;
  const waiting = await readAnalysisProposals();
  const same = waiting.docs.map((d: any) => d.data() as { bugId: string; title: string; state: string }).find(b => b.title.toLowerCase() === title.toLowerCase() && ['queued', 'batch'].includes(b.state));
  if (same) return { ok: true, bugId: same.bugId, message: proposalWording().already(title, same.bugId) };
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const draft = {
    topic: ANALYSIS_TOPIC,
    intent: `The analysis library has a reviewed script that answers: ${proposal.question} It runs ${proposal.schedule === 'wake' ? 'before each morning brief' : proposal.schedule === 'weekly' ? 'weekly' : `when ${settings.operatorName} runs it`}, over ${proposal.inputs.join(', ') || 'the signal outputs it needs'}, and its result reaches ${proposal.schedule === 'manual' ? `${settings.operatorName} when ${he('runs')} it` : 'the brief'}.`,
    why: proposal.why, constraints: ANALYSIS_CONSTRAINTS, occasionSurface: null,
  };
  const bugId = `bug-${ulid()}`;
  const item = { bugId, title, source: 'analysis', words: null, proposal, draft, state: 'queued',
    runMode: deps.runMode ?? currentRunMode(), handoffId: null, recordId: null, lastError: null, createdAt: now, updatedAt: now };
  await db.collection(COL.bugQueue).doc(bugId).set(item);
  logger.info('bug queue: analysis proposed', { bugId, by });
  return { ok: true, bugId, message: proposalWording().saved(title, bugId) };
}

export function readAnalysisProposals() {
  return db.collection(COL.bugQueue).where('source', '==', 'analysis').get();
}
