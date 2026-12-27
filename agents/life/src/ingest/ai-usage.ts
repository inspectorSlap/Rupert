import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput, publishSignalCheckIn } from '../signals/outputs';
import type { SignalOutputs } from '../signals/value';
import { recordPoll } from './environment-poll';

const num = (x: unknown): number | null => { const n = typeof x === 'string' ? Number(x) : x; return typeof n === 'number' && Number.isFinite(n) ? n : null; };

const AI_USAGE_FEED = 'ai-usage';
const AI_USAGE_EVERY_MIN = 120;

type CheckIn = NonNullable<SignalOutputs['ai-usage']['lastCheckIn']>;

export function parseAiUsage(body: any, now = new Date()): SignalOutputs['ai-usage'] {
  const plan = body?.plan ?? body;
  if (!plan || !Array.isArray(plan.windows)) throw new Error('expected { plan: { windows: [...] } }');
  const windows = plan.windows.slice(0, 10).map((w: any) => {
    const pct = num(w?.percentUsed);
    if (!w?.label || pct == null || pct < 0 || pct > 1000) throw new Error('bad window');
    return { label: String(w.label).slice(0, 80), percentUsed: pct, resetsAt: w.resetsAt ? new Date(w.resetsAt).toISOString() : null };
  });
  const x = plan.extraUsage;
  return {
    plan: plan.plan ? String(plan.plan).slice(0, 40) : null,
    windows,
    extraUsage: x ? { enabled: !!x.enabled, percentUsed: num(x.percentUsed), spent: num(x.spent), monthlyLimit: num(x.monthlyLimit), currency: x.currency ? String(x.currency).slice(0, 8) : null } : null,
    capturedAt: now.toISOString(),
  };
}

export async function ingestAiUsage(body: unknown): Promise<SignalOutputs['ai-usage'] | { lastCheckIn: CheckIn }> {
  const now = new Date();
  const checkIn = parseAiUsageCheckIn(body, now);
  if (checkIn) {
    await publishSignalCheckIn('ai-usage', checkIn);
    await recordPoll(AI_USAGE_FEED, 'ok', 1, undefined, AI_USAGE_EVERY_MIN);
    return { lastCheckIn: checkIn };
  }
  const v = parseAiUsage(body, now);
  await db.collection(RAW.aiUsageSnapshots).doc(v.capturedAt).set({ ...v, receivedAt: admin.firestore.Timestamp.now() });
  await publishSignalOutput('ai-usage', 'current', v, { from: [`${RAW.aiUsageSnapshots}/${v.capturedAt}`], sources: ['claude-desktop-usage-card'] });
  await recordPoll(AI_USAGE_FEED, 'ok', 1, undefined, AI_USAGE_EVERY_MIN);
  return v;
}

function parseAiUsageCheckIn(body: any, now: Date): CheckIn | null {
  if (body?.checkIn === undefined) return null;
  if (typeof body.checkIn?.status !== 'string') throw new Error('expected { checkIn: { status: string } }');
  return { status: body.checkIn.status.slice(0, 80), at: now.toISOString() };
}
