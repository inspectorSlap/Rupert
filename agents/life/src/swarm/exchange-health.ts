import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import type { HealthComponent } from './health-components';

export const COLD_MS = 5_000;

export const ROUND_TRIP_GRACE_MS = 10 * 60_000;

export interface ExchangeCheck { seq: number; at: string; ok: boolean; attempts: number; status: number | null; latencyMs: number | null; error: string | null; deliveredAt?: string | null; roundTripMs?: number | null }
export interface ExchangeSummary {
  checks24h: number; up24h: number; uptime24h: number | null; uptime7d: number | null;
  coldBoots24h: number; failures24h: number; medianRoundTripMs: number | null;
  lastFailure: { at: string; why: string } | null; lastCheckAt: string | null; recent: ('up' | 'down' | 'pending')[];
}

export function checkState(c: ExchangeCheck, nowMs: number): 'up' | 'down' | 'pending' {
  if (!c.ok) return 'down';
  if (c.deliveredAt) return 'up';
  return nowMs - Date.parse(c.at) < ROUND_TRIP_GRACE_MS ? 'pending' : 'down';
}

export function summarizeExchange(checks: ExchangeCheck[], nowMs: number): ExchangeSummary {
  const sorted = [...checks].sort((a, b) => a.at.localeCompare(b.at));
  const within = (h: number) => sorted.filter(c => nowMs - Date.parse(c.at) <= h * 3600e3);
  const rate = (cs: ExchangeCheck[]) => {
    const settled = cs.map(c => checkState(c, nowMs)).filter(s => s !== 'pending');
    return settled.length ? Math.round((settled.filter(s => s === 'up').length / settled.length) * 1000) / 10 : null;
  };
  const d1 = within(24);
  const down = d1.filter(c => checkState(c, nowMs) === 'down');
  const rts = d1.map(c => c.roundTripMs).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
  const last = [...down].pop();
  return {
    checks24h: d1.length, up24h: d1.filter(c => checkState(c, nowMs) === 'up').length,
    uptime24h: rate(d1), uptime7d: rate(within(24 * 7)),
    coldBoots24h: d1.filter(c => (c.latencyMs ?? 0) > COLD_MS || c.attempts > 1).length,
    failures24h: down.length,
    medianRoundTripMs: rts.length ? rts[Math.floor(rts.length / 2)] : null,
    lastFailure: last ? { at: last.at, why: last.ok ? 'accepted but never came back through the webhook' : (last.error ?? `HTTP ${last.status ?? '?'}`) } : null,
    lastCheckAt: sorted.length ? sorted[sorted.length - 1].at : null,
    recent: sorted.slice(-24).map(c => checkState(c, nowMs)),
  };
}

export function exchangeComponent(s: ExchangeSummary, nowMs: number): HealthComponent {
  const settled = s.recent.filter(x => x !== 'pending');
  const lastTwo = settled.slice(-2);
  const status = lastTwo.length === 2 && lastTwo.every(x => x === 'down') ? 'red' : settled[settled.length - 1] === 'down' ? 'yellow' : s.checks24h ? 'green' : 'yellow';
  const up = s.uptime24h == null ? 'no checks yet' : `${s.uptime24h}% up (24h), ${s.uptime7d ?? '—'}% (7d)`;
  const detail = status === 'green'
    ? `Swarm exchange: ${up}; ${s.coldBoots24h} cold boot(s) today${s.medianRoundTripMs != null ? `; round trip ~${Math.round(s.medianRoundTripMs / 1000)}s` : ''}`
    : `Swarm exchange: ${status === 'red' ? 'DOWN' : 'last check failed'} — ${s.lastFailure?.why ?? 'no checks recorded'}; ${up}`;
  return { id: 'exchange', category: 'connection', status, detail, checkedAt: new Date(nowMs).toISOString() };
}

export async function loadExchangeChecks(nowMs = Date.now()): Promise<ExchangeCheck[]> {
  const since = new Date(nowMs - 7 * 864e5).toISOString();
  const snap = await db.collection(COL.exchangeChecks).where('at', '>=', since).get();
  return snap.docs.map(d => d.data() as ExchangeCheck);
}
