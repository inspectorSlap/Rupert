import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export const SETTINGS_DOC = 'briefPipeline';
export const DEFAULT_CAP_USD = 1;
export const MAX_CAP_USD = 20;

export const EST_COST_PER_INVESTIGATION_USD = 0.15;

export const PRICES = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

export function costUsd(u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }): number {
  return ((u.input_tokens ?? 0) * PRICES.input + (u.output_tokens ?? 0) * PRICES.output
    + (u.cache_read_input_tokens ?? 0) * PRICES.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICES.cacheWrite) / 1e6;
}

export interface BriefPipelineSettings { investigatorDailyCapUsd: number; isDefault: boolean; updatedAt: string | null; updatedBy: string | null }

export async function getBriefPipelineSettings(): Promise<BriefPipelineSettings> {
  const d = (await db.collection(COL.settings).doc(SETTINGS_DOC).get().catch(() => null))?.data() ?? {};
  const cap = Number(d.investigatorDailyCapUsd);
  const ok = Number.isFinite(cap) && cap >= 0 && cap <= MAX_CAP_USD;
  return { investigatorDailyCapUsd: ok ? cap : DEFAULT_CAP_USD, isDefault: !ok,
    updatedAt: d.updatedAt?.toDate?.()?.toISOString?.() ?? null, updatedBy: d.updatedBy ?? null };
}

export function parseCap(v: unknown): number {
  const n = typeof v === 'string' ? Number(v.replace(/^\$/, '')) : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX_CAP_USD) throw new Error(`the cap must be between $0 and $${MAX_CAP_USD} a day`);
  return Math.round(n * 100) / 100;
}

export async function setInvestigatorCap(v: unknown, updatedBy: 'chat' | 'pwa'): Promise<number> {
  const cap = parseCap(v);
  await db.collection(COL.settings).doc(SETTINGS_DOC).set({ investigatorDailyCapUsd: cap, updatedAt: admin.firestore.Timestamp.now(), updatedBy }, { merge: true });
  return cap;
}

export async function spentToday(date: string): Promise<number> {
  const snap = await db.collection(COL.morningBrief).doc(date).get();
  const inv = (snap.get('v3.investigations.data') ?? {}) as Record<string, { costUsd?: number }>;
  const follow = (snap.get('v3.followUps') ?? {}) as Record<string, { costUsd?: number }>;
  return [...Object.values(inv), ...Object.values(follow)].reduce((s, x) => s + (Number(x?.costUsd) || 0), 0);
}

export class Budget {
  constructor(public readonly capUsd: number, public spentUsd = 0) {}
  add(usd: number): void { this.spentUsd += usd; }
  get remainingUsd(): number { return Math.max(0, this.capUsd - this.spentUsd); }
  get exhausted(): boolean { return this.spentUsd >= this.capUsd; }
}

export function planInvestigations<T extends { priority: number }>(leads: T[], remainingUsd: number, estUsd = EST_COST_PER_INVESTIGATION_USD): { run: T[]; overCap: T[] } {
  const sorted = [...leads].sort((a, b) => b.priority - a.priority);
  const n = Math.max(0, Math.floor(remainingUsd / estUsd + 1e-9));
  return { run: sorted.slice(0, n), overCap: sorted.slice(n) };
}
